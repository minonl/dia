import { describe, expect, test, beforeEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 验证位对 PR #291 的两个 P：
//   P1 急消息（question/handoff）忙几轮就把 attempts 刷到 3 → retryDue 永久跳过 → 30 分钟后升级焚正文；
//   P2 dia job 的 retryDue 与 short-retry 各投一次 → 2 次 inject.verified、烧两份 token。
// 修法口径：wake 消息的上限按时间（TTL）而非次数；放弃要写 inject.exhausted 并回执发送方；
// 从未送达的消息升级时不焚正文；真正投递前拿 deliver-<id>.lock（job 与 short-retry 共用）。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fixtures = join(import.meta.dir, "fixtures");
const fakeApi = join(fixtures, "fake-opencode-api.sh");

let root: string;
let apiLog: string;

const baseEnv = (extra: Record<string, string> = {}): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  DIA_ROOT: root,
  DIA_HOME: root,
  DIA_DATA_DIR: root,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  FAKE_API_TRANSCRIPT: apiLog,
  DIA_MSG_WEBHOOK_URL: "",
  DIA_MSG_OPENCODE_API: "auto",
  DIA_MSG_API_BIN: fakeApi,
  // 默认把 short-retry 的 sleep 拉长：用例自己决定何时让它进场（不然它会和断言抢时序）
  DIA_MSG_RETRY_SOON_SCHEDULE: "60000",
  ...extra,
});

const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("bun", [cli, ...args], { encoding: "utf8", env: baseEnv(env) });

/** 并发跑两个 CLI（P2 的竞争窗口需要真并行）。 */
async function runConcurrent(calls: { args: string[]; env?: Record<string, string> }[]) {
  const procs = calls.map((c) => Bun.spawn(["bun", cli, ...c.args], { env: baseEnv(c.env), stdout: "pipe", stderr: "pipe" }));
  const outs = await Promise.all(procs.map(async (p) => {
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    return { stdout, stderr, code };
  }));
  return outs;
}

function session(id: string) {
  const dir = join(root, "collab", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
  }));
}

const inboxDir = (sid: string) => join(root, "collab", "inbox", sid);
const readMsg = (sid: string, id: string) => JSON.parse(readFileSync(join(inboxDir(sid), `${id}.json`), "utf8"));
const rewrite = (sid: string, id: string, fn: (m: any) => void) => {
  const p = join(inboxDir(sid), `${id}.json`);
  const m = JSON.parse(readFileSync(p, "utf8"));
  fn(m);
  writeFileSync(p, JSON.stringify(m, null, 1) + "\n");
};
const inboxIds = (sid: string): string[] =>
  existsSync(inboxDir(sid)) ? readdirSync(inboxDir(sid)).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")) : [];
const idOf = (stdout: string) => stdout.split("\t")[0];
const eventsFor = (id: string): any[] => {
  const dir = join(root, "collab", "events");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((e: any) => e.msg_id === id);
};
const apiCalls = (): string[] => (existsSync(apiLog) ? readFileSync(apiLog, "utf8").split("\n").filter(Boolean) : []);

/** 直接种一条「忙过一轮、到期可重投」的 pending 消息：不经过 send，避免 send 自己顺带拉起 short-retry 干扰并发用例。 */
function seedBusy(id: string, kind = "question") {
  const dir = inboxDir("ses_b");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    schema: 2, id, thread_id: "th-drain", seq: 1,
    from: { session_id: "ses_s" }, to: { session_id: "ses_b" },
    kind, subject: "并发", body: "正文", body_bytes: 6,
    requires_reply: kind === "question", hops: 0, idempotency_key: `th-drain#${id}`,
    created_at: new Date().toISOString(), state: "pending", transport: "file",
    attempts: 1, last_error: "E_API_BUSY",
    next_retry_at: new Date(0).toISOString(),
  }, null, 1) + "\n");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-drain-"));
  mkdirSync(join(root, "bin"), { recursive: true });
  const tmux = join(root, "bin", "tmux");
  writeFileSync(tmux, readFileSync(join(fixtures, "fake-tmux.sh")));
  chmodSync(tmux, 0o755);
  apiLog = join(root, "api.log");
  session("ses_b");
  session("ses_s");
});

describe("P1：急消息不再因 attempts 上限永久躺死", () => {
  test("question 连续 409 ≥3 次 → 接收方转空闲 → dia msg retry 必须投递成功", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "急", "--kind", "question"],
      { FAKE_API_SCENARIO: "409" });
    expect(sent.status).toBe(0);
    const id = idOf(sent.stdout);
    expect(readMsg("ses_b", id).attempts).toBe(1);

    // 再失败两轮，把 attempts 刷到 3（原来的「永久跳过」阈值）
    for (const want of [2, 3]) {
      rewrite("ses_b", id, (m) => { m.next_retry_at = new Date(0).toISOString(); });
      const r = run(["msg", "retry"], { FAKE_API_SCENARIO: "409" });
      expect(r.stdout).toContain(id);
      expect(readMsg("ses_b", id).attempts).toBe(want);
    }

    // 接收方转空闲：这条消息**必须**还能被投出去（修复前这里是 (nothing to retry)）
    rewrite("ses_b", id, (m) => { m.next_retry_at = new Date(0).toISOString(); });
    const ok = run(["msg", "retry"], { FAKE_API_SCENARIO: "ok" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain(id);
    expect(ok.stdout).not.toContain("nothing to retry");
    const m = readMsg("ses_b", id);
    expect(m.injected_at).toBeTruthy();
    expect(m.exhausted_at).toBeUndefined();
    expect(eventsFor(id).some((e) => e.event === "inject.verified")).toBe(true);
    expect(eventsFor(id).some((e) => e.event === "inject.exhausted")).toBe(false);
  }, 20000);

  test("一直 409 到 TTL → inject.exhausted + status exhausted + 回执发送方，且正文仍在（未焚）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "送不到的急事",
      "--kind", "question", "--body", "正文必须留着"], { FAKE_API_SCENARIO: "409", DIA_MSG_TTL_MS: "1000" });
    expect(sent.status).toBe(0);
    const id = idOf(sent.stdout);
    // 把 created_at 拨到 TTL 之外（4h/1s 口径由 DIA_MSG_TTL_MS 决定）
    rewrite("ses_b", id, (m) => {
      m.created_at = new Date(Date.now() - 10_000).toISOString();
      m.next_retry_at = new Date(0).toISOString();
    });

    const r = run(["msg", "retry"], { FAKE_API_SCENARIO: "409", DIA_MSG_TTL_MS: "1000" });
    expect(r.status).toBe(0);

    const m = readMsg("ses_b", id);
    expect(m.exhausted_at).toBeTruthy();
    expect(m.exhausted_reason).toBe("ttl");
    expect(m.body).toBe("正文必须留着");        // 未送达 → 不焚正文（P1 守卫）
    expect(m.burned_at).toBeUndefined();

    const ex = eventsFor(id).find((e) => e.event === "inject.exhausted");
    expect(ex).toBeTruthy();
    expect(ex.exhaust_reason).toBe("ttl");
    expect(typeof ex.attempt).toBe("number");
    expect(ex.ttl_ms).toBe(1000);

    // status 能看出 exhausted（机器可判 + 人读带抢救指引）
    const st = JSON.parse(run(["msg", "status", id, "--json"]).stdout);
    expect(st.exhausted).toBe(true);
    expect(st.exhausted_reason).toBe("ttl");
    const human = run(["msg", "status", id]);
    expect(human.stdout).toContain("exhausted=1(ttl");
    expect(human.stdout).toContain(`dia msg deliver ses_b ${id}`);

    // 发送方收到回执（kind=notify + refs 指回原消息）
    const notice = inboxIds("ses_s")
      .map((nid) => readMsg("ses_s", nid))
      .find((x) => x.refs?.exhausted_notice === id);
    expect(notice).toBeTruthy();
    expect(notice.subject).toContain("[未送达]");
    expect(notice.kind).toBe("notify");

    // 再跑一次也不会重复放弃/重复回执
    const again = run(["msg", "retry"], { FAKE_API_SCENARIO: "409", DIA_MSG_TTL_MS: "1000" });
    expect(again.stdout).not.toContain(id);
    expect(readMsg("ses_b", id).body).toBe("正文必须留着");
  }, 20000);

  test("已送达（injected_at 有值）+ 升级 → 仍焚正文（旧行为不回归）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "已送达", "--kind", "question", "--body", "旧的正文"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => {
      m.injected_at = new Date().toISOString();
      m.transport = "tmux";
      m.created_at = new Date(Date.now() - 5 * 3600_000).toISOString();
    });
    const r = run(["msg", "escalate", "--due"]);
    expect(r.status).toBe(0);
    const m = readMsg("ses_b", id);
    expect(m.state).toBe("escalated");
    expect(m.burned_at).toBeTruthy();
    expect(m.burn_reason).toBe("timeout");
  }, 20000);
});

describe("P2：job 与短重试互斥（同一条消息只投一次）", () => {
  test("并发跑 dia msg retry 与 dia msg retry-soon → 恰好 1 次 inject.verified", async () => {
    const id = "m-drain-race";
    seedBusy(id);

    // 两条投递路径同时开火：api 侧用 slow-ok 拖 0.5s，保证真的重叠
    const [job, soon] = await runConcurrent([
      { args: ["msg", "retry"], env: { FAKE_API_SCENARIO: "slow-ok", FAKE_API_SLEEP: "0.5" } },
      { args: ["msg", "retry-soon", id], env: { FAKE_API_SCENARIO: "slow-ok", FAKE_API_SLEEP: "0.5", DIA_MSG_RETRY_SOON_SCHEDULE: "5" } },
    ]);
    expect(job.code).toBe(0);
    // 恰好一次成功：两条投递路径加起来只允许 1 次 inject.verified / 1 次 api 成功调用
    const verified = eventsFor(id).filter((e) => e.event === "inject.verified");
    expect(verified.length).toBe(1);
    expect(apiCalls().length).toBe(1);
    expect(readMsg("ses_b", id).injected_at).toBeTruthy();
    // 至少有一侧是被 claim / injected_at 挡住的（不是两边都投了）
    const logPath = join(root, "collab", "deliver", `api-retry-${id}.log`);
    const lines = [
      existsSync(logPath) ? readFileSync(logPath, "utf8") : "",
      soon.stdout,
    ].join("\n");
    expect(/delivery-claim|already-injected|E_LOCKED/.test(lines)).toBe(true);
  }, 30000);

  test("两个 retry-soon 并发 → 第二个 E_LOCKED（同一把 retry-<id>.lock）", async () => {
    const id = "m-drain-lock";
    seedBusy(id);

    const outs = await runConcurrent([
      { args: ["msg", "retry-soon", id], env: { FAKE_API_SCENARIO: "409", DIA_MSG_RETRY_SOON_SCHEDULE: "800" } },
      { args: ["msg", "retry-soon", id], env: { FAKE_API_SCENARIO: "409", DIA_MSG_RETRY_SOON_SCHEDULE: "800" } },
    ]);
    const locked = outs.filter((o) => o.stdout.includes("E_LOCKED"));
    expect(locked.length).toBe(1);
    // 拿到锁的那份正常跑完（没拿到的不投）
    const log = readFileSync(join(root, "collab", "deliver", `api-retry-${id}.log`), "utf8");
    expect(log).toContain("lock-held");
    expect(existsSync(join(root, "collab", "deliver", `retry-${id}.lock`))).toBe(false);
  }, 30000);
});
