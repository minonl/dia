import { describe, expect, test, beforeEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 2026-12-04 事故：`kind=reply` 只入队（resume:false），`retryDue` 见到 `injected_at` 就永久跳过 ⇒
// 消息在宿主 inbox 里躺到用户下次开口才被顺带处理。本文件锁两件事：
//   ① 入队 ≠ 消费：超过宽限仍未消费 → 重投；再超过 promote 窗口 → 强制唤醒一次。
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-queue-unfreeze-"));
  apiLog = join(root, "api.log");
  mkdirSync(join(root, "collab"), { recursive: true });
  session("ses_s");
  session("ses_b");
});

describe("入队 ≠ 消费（#队列冻结）", () => {
  test("入队 20 分钟仍未消费 → retry 必须重投（不再被 injected_at 短路）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "回执", "--kind", "reply"]);
    expect(sent.status).toBe(0);
    const id = idOf(sent.stdout);
    expect(readMsg("ses_b", id).injected_at).toBeTruthy();

    // 模拟「宿主收了但一直没跑」：入队时间拨到 20 分钟前
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 20 * 60_000).toISOString(); });
    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    expect(r.stdout).not.toContain("nothing to retry");
  }, 20000);

  test("刚入队（<宽限）不催：retry 不重投", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "刚发", "--kind", "reply"]);
    const id = idOf(sent.stdout);
    const r = run(["msg", "retry"]);
    expect(r.stdout).not.toContain(id);
  }, 20000);

  test("已被消费（delivered_at）→ 永不重投", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "已读", "--kind", "reply"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => {
      m.injected_at = new Date(Date.now() - 20 * 60_000).toISOString();
      m.delivered_at = new Date().toISOString();
    });
    const r = run(["msg", "retry"]);
    expect(r.stdout).not.toContain(id);
  }, 20000);

  test("入队超过 promote 窗口仍未消费 → 重投时强制 resume:true（否则只是再排一次队）", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "催", "--kind", "reply"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => {
      m.injected_at = new Date(Date.now() - 40 * 60_000).toISOString();
      m.attempts = 0;
    });
    const r = run(["msg", "retry"], { DIA_MSG_PROMOTE_AFTER_MS: "1800000" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    const lines = existsSync(apiLog) ? readFileSync(apiLog, "utf8").trim().split("\n") : [];
    const promoteCall = lines.filter((l) => l.includes(`/api/session/ses_b/prompt`) && l.includes('"resume":true'));
    expect(promoteCall.length).toBeGreaterThanOrEqual(1);
  }, 20000);
});

describe("孤儿收件箱", () => {
  test("收件会话不存在且超过宽限 → 收敛为 escalated，正文保留（不焚）", () => {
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
    expect(m.state).toBe("escalated");
    expect(m.escalated_at).toBeTruthy();
    expect(m.body).toBe("正文必须留着");
    expect(m.burned_at).toBeUndefined();
  }, 20000);
});
