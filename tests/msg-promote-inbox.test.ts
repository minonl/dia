import { describe, expect, test, beforeEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { resolveOpencodeBin, classifyPromoteResult } from "../src/msg-api.ts";

// promote 走 opencode 2.7 inbox API 原地 steer（不另发第二条 prompt → 不重复投递），
// 且 notify 入队默认 60s 窗口（旧 300s 太慢）。全部走 fake-opencode-api.sh，零联网。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fakeBin = join(import.meta.dir, "fixtures", "fake-opencode-api.sh");

let root: string;
let apiLog: string;

const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...(process.env as Record<string, string>),
    DIA_ROOT: root, DIA_HOME: root, DIA_DATA_DIR: root,
    DIA_MSG_WEBHOOK_URL: "", DIA_MSG_OPENCODE_API: "auto",
    DIA_MSG_API_BIN: fakeBin,
    DIA_MSG_PROMOTE_SOON: "off",
    FAKE_API_TRANSCRIPT: apiLog,
    ...env,
  },
});

const session = (id: string) => {
  writeFileSync(join(root, "collab", "sessions", `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
  }));
};
const idOf = (out: string) => out.trim().split("\t")[0];
const lines = (): string[] => (existsSync(apiLog) ? readFileSync(apiLog, "utf8").trim().split("\n").filter(Boolean) : []);
const readMsg = (sid: string, id: string) => JSON.parse(readFileSync(join(root, "collab", "inbox", sid, `${id}.json`), "utf8"));
const rewrite = (sid: string, id: string, fn: (m: any) => void) => {
  const p = join(root, "collab", "inbox", sid, `${id}.json`);
  const m = JSON.parse(readFileSync(p, "utf8"));
  fn(m);
  writeFileSync(p, JSON.stringify(m));
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-promote-inbox-"));
  apiLog = join(root, "api.log");
  mkdirSync(join(root, "collab", "sessions"), { recursive: true });
  session("ses_s");
  session("ses_b");
});

describe("无 session 登记的 ses_* 收件会话", () => {
  test("不再 E_NO_CHANNEL：按 id 直接走 opencode-api（auto）", () => {
    const r = run(["msg", "send", "--to", "ses_norecordx", "--session", "ses_s", "--subject", "无记录", "--kind", "notify"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("notified=opencode-api(queued)");
    const m = readMsg("ses_norecordx", idOf(r.stdout));
    expect(m.injected_at).toBeTruthy();
  });
});

describe("resolveOpencodeBin", () => {
  test("DIA_MSG_API_BIN 显式优先；否则按 PATH 找可执行文件", () => {
    expect(resolveOpencodeBin({ DIA_MSG_API_BIN: "/custom/opencode", PATH: "" })).toBe("/custom/opencode");
    mkdirSync(join(root, "bin"), { recursive: true });
    const fake = join(root, "bin", "opencode");
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);
    expect(resolveOpencodeBin({ PATH: join(root, "bin") })).toBe(fake);
  });
});

describe("classifyPromoteResult", () => {
  test("exit 0（204/空体）→ ok；404 → E_API_NO_SESSION；409 → E_API_BUSY", () => {
    expect(classifyPromoteResult(0, "", "")).toEqual({ ok: true });
    expect(classifyPromoteResult(1, "HTTP 404 Not Found\n", "")).toEqual({ ok: false, code: "E_API_NO_SESSION" });
    expect(classifyPromoteResult(1, "HTTP 409 Conflict\n", "")).toEqual({ ok: false, code: "E_API_BUSY" });
    expect(classifyPromoteResult(null, "", "", { spawnError: "ENOENT" })).toEqual({ ok: false, code: "E_API_SPAWN" });
  });
});

describe("promote 原地 steer（inbox PATCH）", () => {
  test("notify 入队记录 message_id（= inbox item id）；超窗后 retry 走 PATCH delivery=steer，不再发第二条 prompt", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "通知", "--kind", "notify"]);
    expect(sent.status).toBe(0);
    const id = idOf(sent.stdout);
    const m0 = readMsg("ses_b", id);
    expect(m0.api_delivery.delivery).toBe("queue");
    expect(m0.api_delivery.message_id).toBe("msg_fake0001abcdef");
    expect(lines().length).toBe(1);

    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 120_000).toISOString(); });
    const r = run(["msg", "retry"]);                 // 默认 promote 窗口 60s → 已超窗
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(id);
    const last = lines().at(-1)!;
    expect(last).toContain("api PATCH /api/session/ses_b/inbox/msg_fake0001abcdef");
    expect(last).toContain('"delivery":"steer"');
    expect(lines().filter((l) => l.includes("/api/session/ses_b/prompt") && l.includes('"resume":true')).length).toBe(0);
    const m = readMsg("ses_b", id);
    expect(m.promoted_at).toBeTruthy();
    expect(m.api_delivery.resume).toBe(true);
    expect(m.api_delivery.delivery).toBe("steer");
    expect(m.api_delivery.wake_by).toBe("promote");
    expect(m.api_delivery.message_id).toBe("msg_fake0001abcdef");   // 同一 item，不是新消息
    expect(m.state).toBe("pending");
  }, 20000);

  test("promote-soon：睡 0 后把已超窗的 notify 唤醒（PATCH）；已消费则不动", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "催", "--kind", "notify"]);
    const id = idOf(sent.stdout);
    rewrite("ses_b", id, (m) => { m.injected_at = new Date(Date.now() - 120_000).toISOString(); });
    const r = run(["msg", "promote-soon", id]);
    expect(r.status).toBe(0);
    expect(lines().at(-1)).toContain("/api/session/ses_b/inbox/msg_fake0001abcdef");
    expect(readMsg("ses_b", id).promoted_at).toBeTruthy();

    // 已消费（delivered_at）→ 不再投
    const sent2 = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "已读", "--kind", "notify"]);
    const id2 = idOf(sent2.stdout);
    const before = lines().length;
    rewrite("ses_b", id2, (m) => {
      m.injected_at = new Date(Date.now() - 120_000).toISOString();
      m.delivered_at = new Date().toISOString();
    });
    const r2 = run(["msg", "promote-soon", id2]);
    expect(r2.stdout).toContain("already-consumed");
    expect(lines().length).toBe(before);
  }, 20000);
});
