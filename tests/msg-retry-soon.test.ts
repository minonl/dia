import { describe, expect, test, beforeEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 短重试（`dia msg retry-soon`）：E_API_BUSY 之后不再只等 `dia job`（300s 粒度），
// 对**需要唤醒**的消息起一个 detached 短重试：15s→30s→60s（±20% jitter，最多 3 轮，总 TTL 120s）。
// 这里把 schedule 压到 80ms 以便用例确定性地观察；全部假 bin，零联网。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fixtures = join(import.meta.dir, "fixtures");
const fakeApi = join(fixtures, "fake-opencode-api.sh");

let root: string;
let apiLog: string;
let apiState: string;

const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...(process.env as Record<string, string>),
    DIA_ROOT: root,
    DIA_HOME: root,
    DIA_DATA_DIR: root,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    FAKE_API_TRANSCRIPT: apiLog,
    FAKE_API_STATE: apiState,
    DIA_MSG_WEBHOOK_URL: "",
    DIA_MSG_OPENCODE_API: "auto",
    DIA_MSG_API_BIN: fakeApi,
    DIA_MSG_RETRY_SOON_SCHEDULE: "80,80,80",
    ...env,
  },
});

function session(id: string) {
  const dir = join(root, "collab", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
  }));
}

const inboxPath = (id: string) => join(root, "collab", "inbox", "ses_b", `${id}.json`);
const inboxMsg = (id: string) => JSON.parse(readFileSync(inboxPath(id), "utf8"));
const idOf = (stdout: string) => stdout.split("\t")[0];
const calls = (): string[] => (existsSync(apiLog) ? readFileSync(apiLog, "utf8").split("\n").filter(Boolean) : []);
const retryLog = (id: string) => join(root, "collab", "deliver", `api-retry-${id}.log`);
const retryLock = (id: string) => join(root, "collab", "deliver", `retry-${id}.lock`);
const eventsFor = (id: string): any[] => {
  const dir = join(root, "collab", "events");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((e: any) => e.msg_id === id);
};

/** 忙/等后台：轮询到 pred 为真（不 sleep 死等）。 */
function waitFor(pred: () => boolean, timeoutMs = 8000): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return pred();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-retrysoon-"));
  mkdirSync(join(root, "bin"), { recursive: true });
  const tmux = join(root, "bin", "tmux");
  writeFileSync(tmux, readFileSync(join(fixtures, "fake-tmux.sh")));
  chmodSync(tmux, 0o755);
  apiLog = join(root, "api.log");
  apiState = join(root, "api.state");
  session("ses_b");
  session("ses_s");
});

describe("短重试：question 忙时拉起 retry-soon（15s→30s→60s，最多 3 轮）", () => {
  test("fake bin 先 409 后 ok → 短重试成功：injected_at/api_delivery 落地，attempts 递增，事件顺序正确", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question"],
      { FAKE_API_SCENARIO: "busy-then-ok" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=mailbox-only(E_API_BUSY)");
    const id = idOf(r.stdout);
    expect(inboxMsg(id).attempts).toBe(1);

    // 短重试是 detached 的：轮询到「真的投进去了」
    const ok = waitFor(() => {
      try { return !!inboxMsg(id).injected_at; } catch { return false; }
    });
    expect(ok).toBe(true);

    const m = inboxMsg(id);
    expect(m.attempts).toBe(2);                        // send(1) + 短重试第一轮成功
    expect(m.transport).toBe("opencode-api");
    expect(m.api_delivery.resume).toBe(true);          // 唤醒语义不被短重试降级
    expect(m.next_retry_at).toBeUndefined();

    // 事件顺序：先失败（忙）→ 短重试调度 → 再 verified
    const evs = eventsFor(id).map((e) => e.event);
    expect(evs).toContain("inject.failed");
    expect(evs).toContain("inject.retry_soon");
    expect(evs).toContain("inject.verified");
    expect(evs.indexOf("inject.failed")).toBeLessThan(evs.indexOf("inject.retry_soon"));
    expect(evs.indexOf("inject.retry_soon")).toBeLessThan(evs.lastIndexOf("inject.verified"));
    // 第一次失败必须是忙（不是别的错误码）
    expect(eventsFor(id).find((e) => e.event === "inject.failed").error_code).toBe("E_API_BUSY");

    // 人读日志：逐轮一行，含 round/attempts，且锁已释放
    const log = readFileSync(retryLog(id), "utf8");
    expect(log).toContain("retry-soon start");
    expect(log).toContain("round=1");
    expect(log).toContain("ok=true");
    expect(existsSync(retryLock(id))).toBe(false);
  }, 20000);

  test("一直忙（409）→ 用尽 3 轮上限：attempts 不超限、不写 injected_at、交回 dia job（next_retry_at 仍在）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "handoff"],
      { FAKE_API_SCENARIO: "409" });
    const id = idOf(r.stdout);
    expect(inboxMsg(id).attempts).toBe(1);

    // 等到短重试自己停下（attempts 到顶 / 日志出现停止原因）
    const stopped = waitFor(() => {
      try {
        const m = inboxMsg(id);
        return m.attempts >= 3 || (existsSync(retryLog(id)) && /retry-soon (stop|exhausted)/.test(readFileSync(retryLog(id), "utf8")));
      } catch { return false; }
    });
    expect(stopped).toBe(true);
    const m = inboxMsg(id);
    expect(m.attempts).toBeLessThanOrEqual(3);         // 与 dia job 的 retryDue(max=3) 同一上限
    expect(m.injected_at).toBeUndefined();
    expect(m.next_retry_at).toBeTruthy();              // 常规重投仍有兜底信息
    expect(readFileSync(retryLog(id), "utf8")).toContain("attempt-cap");
    expect(existsSync(retryLock(id))).toBe(false);
  }, 20000);

  test("notify 忙 → 不拉任何进程（0 次 spawn），保持安静", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "notify"],
      { FAKE_API_SCENARIO: "409" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=mailbox-only(E_API_BUSY)");
    const id = idOf(r.stdout);
    // 给可能的后台进程一点时间现身：没有 retry 日志/锁 = 没 spawn
    waitFor(() => existsSync(retryLog(id)), 400);
    expect(existsSync(retryLog(id))).toBe(false);
    expect(existsSync(retryLock(id))).toBe(false);
    expect(calls().length).toBe(1);                    // 只有 send 那一次 api 调用
    expect(inboxMsg(id).attempts).toBe(1);
  }, 20000);
});
