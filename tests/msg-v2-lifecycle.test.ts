import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as collab from "../src/collab.ts";
import * as exposeScan from "../src/expose-scan.ts";
import * as sem from "../src/msg-semantics.ts";

// 迭代 2/3：exposed 扫描（方案 B）、markExposedOnly 幂等、老化回收与归档。
let root: string;
let dbFile: string;
// bun test 在**同一个进程**里跑所有文件：本文件会改 process.env，必须在 afterEach 还原，
// 否则后续用例（persona/migrate/postinstall）会拿到已删除的临时数据根而误红。
const ORIG_ENV: Record<string, string | undefined> = {};
for (const k of ["DIA_ROOT", "DIA_HOME", "DIA_DATA_DIR", "DIA_EXPOSE_DB", "DIA_EXPOSE_SCAN"]) {
  ORIG_ENV[k] = process.env[k];
}

function session(id: string) {
  mkdirSync(join(root, "collab", "sessions"), { recursive: true });
  writeFileSync(join(root, "collab", "sessions", `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
  }));
}

const msgPath = (sid: string, id: string) => join(root, "collab", "inbox", sid, `${id}.json`);
const readMsg = (sid: string, id: string) => JSON.parse(readFileSync(msgPath(sid, id), "utf8"));
const writeMsg = (sid: string, m: any) => {
  mkdirSync(join(root, "collab", "inbox", sid), { recursive: true });
  writeFileSync(msgPath(sid, m.id), JSON.stringify(m));
};
const seed = (sid: string, id: string, extra: any = {}) => {
  writeMsg(sid, {
    schema: 2, id, thread_id: `th-${id}`, seq: 1,
    from: { session_id: "ses_a" }, to: { session_id: sid },
    kind: "notify", subject: "s", body: "正文", body_bytes: 6,
    requires_reply: false, hops: 0, idempotency_key: `th-${id}#1`,
    created_at: new Date().toISOString(), state: "pending", transport: "file",
    ...extra,
  });
};

function makeOpencodeDb(rows: { sid: string; seq: number; type: string; data: string }[]) {
  const { Database } = require("bun:sqlite");
  const db = new Database(dbFile);
  db.exec(`CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT);`);
  const ins = db.prepare("INSERT INTO session_message(session_id, seq, type, data) VALUES (?,?,?,?)");
  for (const r of rows) ins.run(r.sid, r.seq, r.type, r.data);
  db.close();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-v2-life-"));
  dbFile = join(root, "opencode.db");
  mkdirSync(join(root, "collab"), { recursive: true });
  process.env.DIA_ROOT = root;
  process.env.DIA_HOME = root;
  process.env.DIA_DATA_DIR = root;
  process.env.DIA_EXPOSE_DB = dbFile;
  delete process.env.DIA_EXPOSE_SCAN;
  session("ses_a");
  session("ses_b");
});

afterEach(() => {
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("exposed 扫描（方案 B）", () => {
  test("pointer 在当前历史 → 写 exposed_at，且不写 delivered_at", () => {
    seed("ses_b", "m-p1");
    makeOpencodeDb([
      { sid: "ses_b", seq: 1, type: "user", data: JSON.stringify({ text: "[dia-msg] 通知\nid=m-p1 from=ses_a" }) },
    ]);
    const r = exposeScan.scanExposed();
    expect(r.skipped).toBeNull();
    expect(r.marked).toBe(1);
    const m = readMsg("ses_b", "m-p1");
    expect(m.exposed_at).toBeTruthy();
    expect(m.delivered_at).toBeUndefined();
    expect(m.state).toBe("delivered");
  }, 20000);

  test("真实 id 形态（含连字符）也能命中", () => {
    seed("ses_b", "m-mx8ocwxe-6f1417");
    makeOpencodeDb([
      { sid: "ses_b", seq: 1, type: "user", data: JSON.stringify({ text: "[dia-msg]\\nid=m-mx8ocwxe-6f1417 from=ses_a" }) },
    ]);
    expect(exposeScan.scanExposed().marked).toBe(1);
    expect(readMsg("ses_b", "m-mx8ocwxe-6f1417").exposed_at).toBeTruthy();
  }, 20000);

  test("pointer 在最后一次 compaction 之前 → 不算（避免高估）", () => {
    seed("ses_b", "m-p2");
    makeOpencodeDb([
      { sid: "ses_b", seq: 1, type: "user", data: JSON.stringify({ text: "id=m-p2" }) },
      { sid: "ses_b", seq: 2, type: "compaction", data: "{}" },
      { sid: "ses_b", seq: 3, type: "user", data: JSON.stringify({ text: "新历史，无指针" }) },
    ]);
    expect(exposeScan.scanExposed().marked).toBe(0);
    expect(readMsg("ses_b", "m-p2").exposed_at).toBeUndefined();
  }, 20000);

  test("markExposedOnly 幂等：第二次不重写、不重复事件、不写 delivered", () => {
    seed("ses_b", "m-p3");
    const first = collab.markExposedOnly("ses_b", ["m-p3"]);
    expect(first).toBe(1);
    const before = readFileSync(msgPath("ses_b", "m-p3"), "utf8");
    const second = collab.markExposedOnly("ses_b", ["m-p3"]);
    expect(second).toBe(0);
    expect(readFileSync(msgPath("ses_b", "m-p3"), "utf8")).toBe(before);
    expect(readMsg("ses_b", "m-p3").delivered_at).toBeUndefined();
  }, 20000);

  test("终态消息也回填 exposed（closed/replied 统计口径）", () => {
    seed("ses_b", "m-closed-exposed", { state: "closed" });
    makeOpencodeDb([
      { sid: "ses_b", seq: 1, type: "user", data: JSON.stringify({ text: "id=m-closed-exposed-abc123" }) },
    ]);
    // 用真实 id 形态
    const m = JSON.parse(readFileSync(join(root, "collab", "inbox", "ses_b", "m-closed-exposed.json"), "utf8"));
    m.id = "m-closed-exposed-abc123";
    writeFileSync(join(root, "collab", "inbox", "ses_b", "m-closed-exposed-abc123.json"), JSON.stringify(m));
    const r = exposeScan.scanExposed();
    expect(r.marked).toBe(1);
    expect(readMsg("ses_b", "m-closed-exposed-abc123").exposed_at).toBeTruthy();
  }, 20000);

  test("DB 缺失 → 降级 skipped=no-db，不抛", () => {
    seed("ses_b", "m-p4");
    process.env.DIA_EXPOSE_DB = join(root, "nope.db");
    const r = exposeScan.scanExposed();
    expect(r.skipped).toBe("no-db");
    expect(r.marked).toBe(0);
  }, 20000);
});

describe("投递实况探针（dia msg probe）", () => {
  test("只在宿主收件箱 → inbox_resident（这就是「回执照像草稿」的形态）", () => {
    seed("ses_b", "m-q1-aaa111");
    const { Database } = require("bun:sqlite");
    const db = new Database(dbFile);
    db.exec("CREATE TABLE session_inbox (id TEXT, session_id TEXT, type TEXT, payload TEXT, delivery TEXT, enqueued_seq INTEGER, time_created INTEGER);");
    db.prepare("INSERT INTO session_inbox VALUES (?,?,?,?,?,?,?)").run("row1", "ses_b", "prompt", "id=m-q1-aaa111", "steer", 1, Date.now());
    db.exec("CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT);");
    db.close();
    const r = exposeScan.probeMessage({ id: "m-q1-aaa111", to: { session_id: "ses_b" } });
    expect(r.state).toBe("inbox_resident");
    expect(r.inbox?.delivery).toBe("steer");
    expect(r.next).toContain("deliver");
  }, 20000);

  test("进了当前历史 → consumed（压过 inbox 残留）", () => {
    seed("ses_b", "m-q2-bbb222");
    const { Database } = require("bun:sqlite");
    const db = new Database(dbFile);
    db.exec("CREATE TABLE session_inbox (id TEXT, session_id TEXT, type TEXT, payload TEXT, delivery TEXT, enqueued_seq INTEGER, time_created INTEGER);");
    db.prepare("INSERT INTO session_inbox VALUES (?,?,?,?,?,?,?)").run("row2", "ses_b", "prompt", "id=m-q2-bbb222", "steer", 1, Date.now());
    db.exec("CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT);");
    db.prepare("INSERT INTO session_message VALUES (?,?,?,?)").run("ses_b", 5, "user", JSON.stringify({ text: "id=m-q2-bbb222" }));
    db.close();
    const r = exposeScan.probeMessage({ id: "m-q2-bbb222", to: { session_id: "ses_b" } });
    expect(r.state).toBe("consumed");
    expect(r.history?.seq).toBe(5);
  }, 20000);

  test("compaction 之前的记录不算 consumed → 退回 inbox/exposed/absent", () => {
    seed("ses_b", "m-q3-ccc333");
    const { Database } = require("bun:sqlite");
    const db = new Database(dbFile);
    db.exec("CREATE TABLE session_inbox (id TEXT, session_id TEXT, type TEXT, payload TEXT, delivery TEXT, enqueued_seq INTEGER, time_created INTEGER);");
    db.exec("CREATE TABLE session_message (session_id TEXT, seq INTEGER, type TEXT, data TEXT);");
    db.prepare("INSERT INTO session_message VALUES (?,?,?,?)").run("ses_b", 1, "user", JSON.stringify({ text: "id=m-q3-ccc333" }));
    db.prepare("INSERT INTO session_message VALUES (?,?,?,?)").run("ses_b", 2, "compaction", "{}");
    db.close();
    const r = exposeScan.probeMessage({ id: "m-q3-ccc333", to: { session_id: "ses_b" }, exposed_at: "2026-12-01T00:00:00Z" });
    expect(r.state).toBe("exposed");
  }, 20000);

  test("DB 缺失 → skipped=no-db（状态不可信要显式）", () => {
    process.env.DIA_EXPOSE_DB = join(root, "missing.db");
    const r = exposeScan.probeMessage({ id: "m-x", to: { session_id: "ses_b" } });
    expect(r.skipped).toBe("no-db");
  }, 20000);
});

describe("老化回收与归档", () => {
  test("超过保留期 → 焚正文并置 expired（不进 backlog）", () => {
    seed("ses_b", "m-old", { created_at: new Date(Date.now() - 100 * 86400_000).toISOString() });
    const r = collab.expireBodies({ retentionMs: 90 * 86400_000 });
    expect(r.burned).toBe(1);
    const m = readMsg("ses_b", "m-old");
    expect(m.body).toBe("");
    expect(m.state).toBe("expired");
    expect(m.burned_at).toBeTruthy();
    expect(sem.isOpen(m)).toBe(false);
  }, 20000);

  test("超过归档期 → archived_at，默认 inbox 不列，--include-archived 才列", () => {
    seed("ses_b", "m-arch", { created_at: new Date(Date.now() - 400 * 86400_000).toISOString() });
    expect(collab.archiveOld({ archiveMs: 365 * 86400_000 })).toBe(1);
    expect(readMsg("ses_b", "m-arch").archived_at).toBeTruthy();
    expect(collab.inbox("ses_b", {}).map((m) => m.id)).not.toContain("m-arch");
    expect(collab.inbox("ses_b", { includeArchived: true }).map((m) => m.id)).toContain("m-arch");
  }, 20000);

  test("未到期不动", () => {
    seed("ses_b", "m-fresh");
    expect(collab.expireBodies({ retentionMs: 90 * 86400_000 }).burned).toBe(0);
    expect(readMsg("ses_b", "m-fresh").body).toBe("正文");
  }, 20000);
});
