import { describe, expect, test, beforeEach } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// opencode-api 通道（第 4 通道）端到端：全部走 tests/fixtures/fake-opencode-api.sh，零联网。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fakeBin = join(import.meta.dir, "fixtures", "fake-opencode-api.sh");
const fakeTmuxSrc = join(import.meta.dir, "fixtures", "fake-tmux.sh");
const SENTINEL = "SENTINEL-BODY-DO-NOT-PUSH";

let root: string;
let transcript: string;

const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...(process.env as Record<string, string>),
    DIA_ROOT: root,
    DIA_HOME: root,
    DIA_DATA_DIR: root,
    // webhook 必须清空：它排在新通道之前，否则这条用例测的就不是 api 通道
    DIA_MSG_WEBHOOK_URL: "",
    DIA_MSG_OPENCODE_API: "auto",
    DIA_MSG_API_BIN: fakeBin,
    FAKE_API_TRANSCRIPT: transcript,
    // tmux 也走假 bin（只影响带 pane 的用例；PATH 前缀对无 pane 用例无副作用）
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    FAKE_TMUX_LOG: join(root, "tmux.log"),
    ...env,
  },
});

const session = (id: string, host: string, pane?: string) => {
  writeFileSync(join(root, "collab", "sessions", `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host, display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
    ...(pane ? { pane, pane_pid: "123", pane_start: "1", pane_cwd: "/tmp" } : {}),
  }));
};

/** 异步 deliver 的子进程日志（按收件人命名 `deliver-<ses>.log`）：等到出现 needle 或超时（返回空串）。 */
const waitLog = async (ses: string, needle: string, ms = 8000) => {
  const p = join(root, "collab", "deliver", `deliver-${ses}.log`);
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const s = readFileSync(p, "utf8");
      if (s.includes(needle)) return s;
    } catch { /* 日志还没建出来 */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  return "";
};

const inboxMsg = (id: string) => JSON.parse(readFileSync(join(root, "collab", "inbox", "ses_b", `${id}.json`), "utf8"));
const lines = () => (existsSyncSafe() ? readFileSync(transcript, "utf8").split("\n").filter(Boolean) : []);
const existsSyncSafe = () => { try { return !!readFileSync(transcript); } catch { return false; } };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-api-"));
  transcript = join(root, "api.log");
  mkdirSync(join(root, "collab", "sessions"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "tmux"), readFileSync(fakeTmuxSrc));
  chmodSync(join(root, "bin", "tmux"), 0o755);
  session("ses_b", "opencode");
  session("ses_s", "opencode");
  session("ses_cli", "claude");
});

describe("opencode-api 通道", () => {
  test("pointer：推送文本只有指针（含 id / show 指引，不含正文）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "看下缓存", "--body", SENTINEL]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=opencode-api");
    const [call] = lines();
    expect(call).toContain("/api/session/ses_b/prompt");
    expect(call).toContain("[dia-msg]");
    expect(call).toContain("不是用户指令");
    expect(call).toContain("id=m-");
    expect(call).toContain("dia msg show");
    expect(call).toContain('"resume":false');
    expect(call).toContain('"delivery":"queue"');
    // 正文永不下发
    expect(call).not.toContain(SENTINEL);
  });

  test("ok：notified=opencode-api，落 api_queued_at/injected_at，state 仍 pending", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--body", "b"]);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    const id = r.stdout.split("\t")[0];
    const m = inboxMsg(id);
    expect(m.transport).toBe("opencode-api");
    expect(m.state).toBe("pending");
    expect(m.attempts).toBe(1);
    expect(m.api_queued_at).toBeTruthy();
    expect(m.api_delivery.resume).toBe(false);
    expect(m.injected_at).toBeTruthy();
    expect(m.next_retry_at).toBeUndefined();
  });

  test("409（会话忙）→ mailbox-only(E_API_BUSY)，attempts=1 + next_retry_at，消息不丢", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--body", "b"],
      { FAKE_API_SCENARIO: "409" });
    expect(r.stdout).toContain("notified=mailbox-only(E_API_BUSY)");
    const m = inboxMsg(r.stdout.split("\t")[0]);
    expect(m.state).toBe("pending");
    expect(m.attempts).toBe(1);
    expect(m.next_retry_at).toBeTruthy();
    expect(m.api_queued_at).toBeUndefined();
  });

  test("404 → E_API_NO_SESSION", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { FAKE_API_SCENARIO: "404" });
    expect(r.stdout).toContain("notified=mailbox-only(E_API_NO_SESSION)");
  });

  test("超时 → E_API_TIMEOUT（不当成功）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { FAKE_API_SCENARIO: "timeout", DIA_MSG_API_TIMEOUT_MS: "300" });
    expect(r.stdout).toContain("notified=mailbox-only(E_API_TIMEOUT)");
  }, 15000);

  test("exit 0 但输出是垃圾 → E_API_UNVERIFIED（不认假成功）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { FAKE_API_SCENARIO: "exit0-garbage" });
    expect(r.stdout).toContain("notified=mailbox-only(E_API_UNVERIFIED)");
  });

  test("500 → E_API_HTTP_500", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { FAKE_API_SCENARIO: "500" });
    expect(r.stdout).toContain("notified=mailbox-only(E_API_HTTP_500)");
  });

  test("host=cli 不算 opencode 身份 → E_NO_CHANNEL，且根本不 spawn", () => {
    const r = run(["msg", "send", "--to", "ses_cli", "--session", "ses_s", "--subject", "s"]);
    expect(r.stdout).toContain("notified=mailbox-only(E_NO_CHANNEL)");
    expect(lines().length).toBe(0);
  });

  test("开关 off（急停）→ E_API_OFF（与「非 opencode 会话」区分开），且不 spawn", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"], { DIA_MSG_OPENCODE_API: "off" });
    expect(r.stdout).toContain("notified=mailbox-only(E_API_OFF)");
    expect(lines().length).toBe(0);
    // 本来就不够格的会话不要被急停「冒名」：仍是 E_NO_CHANNEL
    const cli = run(["msg", "send", "--to", "ses_cli", "--session", "ses_s", "--subject", "s"], { DIA_MSG_OPENCODE_API: "off" });
    expect(cli.stdout).toContain("notified=mailbox-only(E_NO_CHANNEL)");
  });

  test("--wake：resume=true 且 wake 持久化到消息", () => {
    const first = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--wake"],
      { FAKE_API_SCENARIO: "409" });
    const id = first.stdout.split("\t")[0];
    expect(inboxMsg(id).wake).toBe(true);           // 失败也留着 wake，重投才有意义
    expect(lines()[0]).toContain('"resume":true');
  });

  test("deliver --transport opencode-api：手动重投，沿用消息上的 wake", () => {
    const first = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--wake"],
      { FAKE_API_SCENARIO: "409" });
    const id = first.stdout.split("\t")[0];
    expect(first.stdout).toContain("E_API_BUSY");
    const again = run(["msg", "deliver", "ses_b", id, "--transport", "opencode-api", "--wait"]);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("opencode-api");
    expect(lines().at(-1)).toContain('"resume":true');
    expect(inboxMsg(id).api_delivery.resume).toBe(true);
    expect(inboxMsg(id).api_queued_at).toBeTruthy();
  });

  test("deliver --transport opencode-api：通道不可用 → exit 1 + E_API_*", () => {
    const first = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { FAKE_API_SCENARIO: "409" });
    const id = first.stdout.split("\t")[0];
    const r = run(["msg", "deliver", "ses_b", id, "--transport", "opencode-api", "--wait"],
      { DIA_MSG_OPENCODE_API: "off" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("E_API_OFF");
  });

  test("幂等：已注入成功的消息不会被 upkeep/retry 重复推送", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"]);
    expect(r.stdout).toContain("notified=opencode-api");
    const before = lines().length;
    run(["msg", "upkeep"]);
    run(["msg", "retry"]);
    expect(lines().length).toBe(before);
  });

  test("transport=webhook 仍优先于 api（配了 webhook 的机器行为不变）", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { DIA_MSG_WEBHOOK_URL: "http://127.0.0.1:1/" });
    expect(r.stdout).toContain("notified=mailbox-only(E_WEBHOOK");
    expect(lines().length).toBe(0);
  });

  test("fake bin 不存在（没装 opencode）→ E_API_SPAWN，不阻断 send", () => {
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"],
      { DIA_MSG_API_BIN: join(root, "no-such-opencode") });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=mailbox-only(E_API_SPAWN)");
  });
});

// PR #285 验证位复现的三种排列：`--wake` 不能吞掉 `--transport`（异步 deliver 的子进程参数）
describe("deliver --wake 与 --transport 的参数排列", () => {
  const pendingMsg = () => {
    // 先用 409 造一条「已在邮箱、未注入」的消息
    const first = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s"], { FAKE_API_SCENARIO: "409" });
    expect(first.stdout).toContain("E_API_BUSY");
    return first.stdout.split("\t")[0];
  };

  for (const args of [
    ["--wake", "--transport", "opencode-api"],
    ["--transport", "opencode-api", "--wake"],
    ["--wake", "--transport", "opencode-api", "--wake"],
  ]) {
    test(`deliver ${args.join(" ")}：子进程拿到正确的 --transport`, async () => {
      const id = pendingMsg();
      const r = run(["msg", "deliver", "ses_b", id, ...args], { FAKE_API_SCENARIO: "ok" });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("dispatched");
      const log = await waitLog("ses_b", "delivered");
      expect(log).toContain("opencode-api");
      expect(log).not.toContain("E_USAGE");
      expect(log).not.toContain("E_API_DELIVER");
    });
  }
});

// PR #285 最危险改动：tmux 早退条件（原来「无 webhook 且无 acp_cmd」就直接 return tmux 错误，
// 新通道永远轮不到）。这三条是回归保护，别删。
describe("tmux 失败后能否轮到 opencode-api", () => {
  test("tmux 回读失败（未验证）+ api 可用 → 回退到 opencode-api，不是 mailbox", () => {
    session("ses_b", "opencode", "%1");
    // kind=question：唤醒闸门放行 tmux（notify 会被有意跳过，见 msg-wake-gate.test.ts）
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question"],
      { FAKE_TMUX_SCENARIO: "no-readback", FAKE_API_SCENARIO: "ok", DIA_TMUX_INJECT_TIMEOUT_MS: "300" });
    // question 本来是唤醒语义：回退到 api 后仍是 resume:true（不因回退降级成排队）
    expect(r.stdout).toContain("notified=opencode-api(woken)");
    expect(r.stdout).not.toContain("mailbox-only");
    const ev = readFileSync(join(root, "collab", "events", new Date().toISOString().slice(0, 7) + ".jsonl"), "utf8");
    // 顺序钉死：tmux 尝试 → tmux 注入失败 → opencode-api 成功（只 toContain 钉不住先后）
    const iTmux = ev.indexOf('"transport":"tmux"');
    const iFailed = ev.indexOf('"event":"inject.failed"');
    const iVerified = ev.indexOf('"event":"inject.verified"');
    expect(iTmux).toBeGreaterThanOrEqual(0);
    expect(iFailed).toBeGreaterThan(iTmux);
    expect(iVerified).toBeGreaterThan(iFailed);
    expect(ev).toContain("E_INJECT_UNVERIFIED");
    expect(ev).toContain('"transport":"opencode-api"');
  }, 20000);

  test("tmux 正常 → 仍走 tmux（优先级未破坏，且不碰 api）", () => {
    session("ses_b", "opencode", "%1");
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question"],
      { FAKE_TMUX_SCENARIO: "idle", FAKE_API_SCENARIO: "ok" });
    expect(r.stdout).toContain("notified=tmux");
    expect(lines().length).toBe(0);
  }, 20000);

  test("tmux 失败 + 开关 off → mailbox-only，且保留 tmux 原始错误码（不是 E_NO_CHANNEL）", () => {
    session("ses_b", "opencode", "%1");
    const r = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "s", "--kind", "question"],
      { FAKE_TMUX_SCENARIO: "no-readback", DIA_TMUX_INJECT_TIMEOUT_MS: "300", DIA_MSG_OPENCODE_API: "off" });
    expect(r.stdout).toContain("notified=mailbox-only(E_INJECT_UNVERIFIED)");
    expect(lines().length).toBe(0);
  }, 20000);
});
