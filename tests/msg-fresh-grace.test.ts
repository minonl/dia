import { describe, expect, test, beforeEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 修 retryDue 与 send 的并发双投：send() 写 pending → POST 首投进行中，upkeep 扫到同一条会再 POST 一次
// （2026-12-31 E2E 实测）。刚创建（<30s）且 attempts/injected 都没落的消息给宽限，不抢跑。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
const fakeBin = join(import.meta.dir, "fixtures", "fake-opencode-api.sh");
let root: string;
let apiLog: string;

const run = (args: string[]) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...process.env, DIA_ROOT: root, DIA_HOME: root, DIA_DATA_DIR: root,
    DIA_MSG_WEBHOOK_URL: "", DIA_MSG_OPENCODE_API: "auto",
    DIA_MSG_API_BIN: fakeBin, DIA_MSG_PROMOTE_SOON: "off", FAKE_API_TRANSCRIPT: apiLog,
  },
});
const lines = () => (existsSync(apiLog) ? readFileSync(apiLog, "utf8").trim().split("\n").filter(Boolean) : []);
const writeSession = (id: string) => writeFileSync(join(root, "collab", "sessions", `${id}.json`), JSON.stringify({
  schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
  started_at: new Date().toISOString(), last_seen: new Date().toISOString(), capabilities: ["msg:v2"], address: `session:${id}`,
}));
const writeMsg = (o: { created_at: string; attempts?: number; injected_at?: string }) => writeFileSync(
  join(root, "collab", "inbox", "ses_b", "m-fresh-1.json"),
  JSON.stringify({
    schema: 2, id: "m-fresh-1", thread_id: "th-fresh", seq: 1,
    from: { session_id: "ses_s" }, to: { session_id: "ses_b" },
    kind: "notify", subject: "fresh", body: "x", body_bytes: 1,
    requires_reply: false, hops: 0, idempotency_key: "th-fresh#1",
    created_at: o.created_at, state: "pending", transport: "file",
    ...(o.attempts !== undefined ? { attempts: o.attempts } : {}),
    ...(o.injected_at ? { injected_at: o.injected_at } : {}),
  }) + "\n",
);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-fresh-grace-"));
  apiLog = join(root, "api.log");
  mkdirSync(join(root, "collab", "sessions"), { recursive: true });
  mkdirSync(join(root, "collab", "inbox", "ses_b"), { recursive: true });
  writeSession("ses_s"); writeSession("ses_b");
});

describe("retryDue 新鲜消息宽限（防与 send 并发双投）", () => {
  test("created_at 刚创建（<30s）且无 attempts → retry 不抢跑；拨到 60s 前 → 正常重投", () => {
    writeMsg({ created_at: new Date(Date.now() - 5_000).toISOString() });
    const r = run(["msg", "retry"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("m-fresh-1");
    expect(lines().length).toBe(0);
    writeMsg({ created_at: new Date(Date.now() - 60_000).toISOString() });
    const r2 = run(["msg", "retry"]);
    expect(r2.status).toBe(0);
    expect(r2.stdout).toContain("m-fresh-1");
    expect(lines().length).toBe(1);
  }, 20000);
});
