import { describe, expect, test, beforeEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 2026-12-04 / 12-24 事故：`notify` 只入队（resume:false + delivery=queue），`retryDue` 见到 `injected_at`
// 就永久跳过 ⇒ 消息在宿主 inbox 里躺到用户下次开口（或人工 queue→steer）才被处理。本文件锁：
//   ① 入队 ≠ 消费：promote 窗口内不重发 resume:false（避免重复排队 + 刷爆 attempts）；
//      超过窗口仍未消费 → 强制唤醒一次（resume:true），落 promoted_at，后续重投沿用 wake。
//   ② 收件会话已不存在（孤儿）：收敛为 escalated（保留正文），不再「焚正文 + state 仍 pending」。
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
  DIA_MSG_RETRY_SOON_SCHEDULE: "60000",
  ...extra,
});

const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("bun", [cli, ...args], { encoding: "utf8", env: baseEnv(env) });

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
  writeFileSync(p, JSON.stringify(m));
};
const idOf = (out: string) => out.trim().split("\t")[0];
const lines = (): string[] => (existsSync(apiLog) ? readFileSync(apiLog, "utf8").trim().split("\n").filter(Boolean) : []);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-queue-unfreeze-"));
  apiLog = join(root, "api.log");
  mkdirSync(join(root, "collab"), { recursive: true });
  session("ses_s");
  session("ses_b");
});

describe("入队 ≠ 消费（#队列冻结）", () => {
  test("notify 入队未消费，promote 窗口内（3 分钟）→ retry 不重复投（不刷 attempts、不再发 resume:false）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "通知", "--kind", "notify"]);
    expect(sent.status).toBe(0);
    const id = idOf(sent.stdout);
    expect(readMsg("ses_b", id).injected_at).toBeTruthy();
    const before = lines().length;

    // 模拟「宿主收了但一直没跑」：入队时间拨到 3 分钟前（< promote 窗口 5 分钟，此用例显式调回旧窗口）
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 3 * 60_000).toISOString(); });
    const r = run(["msg", "retry"], { DIA_MSG_PROMOTE_AFTER_MS: "300000" });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain(id);
    expect(lines().length).toBe(before);            // 没有重复投递
    const m = readMsg("ses_b", id);
    expect(m.attempts).toBe(1);
    expect(m.promoted_at).toBeUndefined();
  }, 20000);

  test("notify 入队超过 promote 窗口（默认 60s）→ 原地 PATCH inbox delivery=steer（不另发第二条 prompt，无重复副本），落 promoted_at", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "催", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    expect(lines().at(-1)).toContain('"delivery":"queue"');
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 11 * 60_000).toISOString(); });
    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    // promote 走 inbox API 原地 steer（同一 item 被唤醒，不再制造第二条副本）
    expect(lines().at(-1)).toContain("/api/session/ses_b/inbox/msg_fake0001abcdef");
    expect(lines().at(-1)).toContain('"delivery":"steer"');
    expect(lines().filter((l) => l.includes("/api/session/ses_b/prompt") && l.includes('"resume":true')).length).toBe(0);
    const m = readMsg("ses_b", id);
    expect(m.promoted_at).toBeTruthy();
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.delivery).toBe("steer");
    expect(m.api_delivery.wake_by).toBe("promote");
    expect(m.state).toBe("pending");                // 入队 ≠ 已消费
  }, 20000);

  test("已 promote 的消息再重投沿用 wake=true（wake_by=promote），不退回 resume:false", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "催", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 11 * 60_000).toISOString(); });
    expect(run(["msg", "retry"]).stdout).toContain(id);
    // 首次 promote 成功后仍然没被消费（≤10 分钟窗口内），重投必须继续唤醒而不是退回排队
    const r2 = run(["msg", "retry"]);
    expect(r2.status).toBe(0);
    expect(r2.stdout).toContain(id);
    expect(lines().at(-1)).toContain('"resume":true');
    const m = readMsg("ses_b", id);
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.wake_by).toBe("promote");
  }, 20000);

  test("显式 --no-wake 的 notify 入队超窗也不自动 promote（显式覆盖优先）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "别叫醒", "--kind", "notify", "--no-wake"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 11 * 60_000).toISOString(); });
    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain(id);
    expect(readMsg("ses_b", id).promoted_at).toBeUndefined();
  }, 20000);


  test("question 入队 5 分钟未消费（等 exposed 扫描的宽限内）→ retry 不重复投", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "问", "--kind", "question"]);
    const id = idOf(sent.stdout);
    expect(lines().at(-1)).toContain('"resume":true');
    const before = lines().length;
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 5 * 60_000).toISOString(); });
    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain(id);
    expect(lines().length).toBe(before);
  }, 20000);

  test("notify 先失败两次后成功入队（attempts=3）超窗 → promote 唤醒，不被 attempts 预算判死", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "三投才入队", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => {
      m.injected_at = new Date(Date.now() - 11 * 60_000).toISOString();
      m.attempts = 3;
    });
    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    const m = readMsg("ses_b", id);
    expect(m.exhausted_at).toBeUndefined();
    expect(m.promoted_at).toBeTruthy();
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.wake_by).toBe("promote");
  }, 20000);

  test("promote 投递失败（500）→ promoted_at 已落盘，status 顶层仍显示 resume=true(promote)", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "失败", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 11 * 60_000).toISOString(); });
    const r = run(["msg", "retry"], { FAKE_API_SCENARIO: "500" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    const st = JSON.parse(run(["msg", "status", id, "--json"]).stdout);
    expect(st.resume).toBe(true);
    expect(st.wake_by).toBe("promote");
  }, 20000);

  test("刚入队（<宽限）不催：retry 不重投", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "刚发", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    const r = run(["msg", "retry"]);
    expect(r.stdout).not.toContain(id);
  }, 20000);

  test("已被消费（delivered_at）→ 永不重投", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "已读", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => {
      m.injected_at = new Date(Date.now() - 20 * 60_000).toISOString();
      m.delivered_at = new Date().toISOString();
    });
    const r = run(["msg", "retry"]);
    expect(r.stdout).not.toContain(id);
  }, 20000);

  test("入队超过 promote 窗口仍未消费 → 重投时强制 resume:true（否则只是再排一次队）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "催", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => {
      m.injected_at = new Date(Date.now() - 40 * 60_000).toISOString();
      m.attempts = 0;
    });
    const r = run(["msg", "retry"], { DIA_MSG_PROMOTE_AFTER_MS: "1800000" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    const promoteCall = lines().filter((l) => l.includes("/api/session/ses_b/inbox/") && l.includes('"delivery":"steer"'))
      .concat(lines().filter((l) => l.includes("/api/session/ses_b/prompt") && l.includes('"resume":true')));
    expect(promoteCall.length).toBeGreaterThanOrEqual(1);
  }, 20000);
});

describe("孤儿收件箱", () => {
  test("无会话记录的 ses_* 收件箱 → 现在按 id 试 opencode-api 投递（不再 E_NO_CHANNEL 判死）", () => {
    // 直接造一个「没有 session 记录」的收件箱
    const dir = join(root, "collab", "inbox", "ses_gone");
    mkdirSync(dir, { recursive: true });
    const id = "m-orphan-1";
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({
      schema: 2, id, thread_id: "th-orphan", seq: 1,
      from: { session_id: "ses_s" }, to: { session_id: "ses_gone" },
      kind: "handoff", subject: "没人收的交接", body: "正文必须留着", body_bytes: 18,
      requires_reply: true, hops: 0, idempotency_key: "th-orphan#1",
      created_at: new Date(Date.now() - 2 * 3600_000).toISOString(),
      state: "pending", transport: "file",
    }));

    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    const m = readMsg("ses_gone", id);
    expect(m.injected_at).toBeTruthy();               // 真的投出去了（fake bin ok）
    expect(m.api_delivery?.resume).toBe(true);         // handoff → 唤醒类
    expect(m.api_delivery?.delivery).toBe("steer");
    expect(m.body).toBe("正文必须留着");
    expect(m.burned_at).toBeUndefined();
  }, 20000);
});
