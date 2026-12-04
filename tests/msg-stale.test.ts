import { describe, expect, test, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// 2026-12-04：用户报「回执照像草稿」，但没有任何指标能回答「有多少条卡了多久」。
// `dia msg stale` + doctor 的 collab.stale 就是这条可观测性缺口。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
let root: string;

const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  DIA_ROOT: root,
  DIA_HOME: root,
  DIA_DATA_DIR: root,
  DIA_MSG_OPENCODE_API: "off",
  ...extra,
});
const run = (args: string[]) => spawnSync("bun", [cli, ...args], { encoding: "utf8", env: env() });

function session(id: string) {
  const dir = join(root, "collab", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    schema: 1, session_id: id, host: "opencode", display_name: id, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${id}`,
  }));
}
const msgPath = (sid: string, id: string) => join(root, "collab", "inbox", sid, `${id}.json`);
const rewrite = (sid: string, id: string, fn: (m: any) => void) => {
  const p = msgPath(sid, id);
  const m = JSON.parse(readFileSync(p, "utf8"));
  fn(m);
  writeFileSync(p, JSON.stringify(m));
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-stale-"));
  mkdirSync(join(root, "collab"), { recursive: true });
  session("ses_s");
  session("ses_b");
});

describe("dia msg stale：卡住的待办", () => {
  test("创建 2h 仍未消费 → stale=1，--check 退出码 2", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "卡住了", "--kind", "reply"]);
    expect(sent.status).toBe(0);
    const id = sent.stdout.trim().split("\t")[0];
    rewrite("ses_b", id, (m) => { m.created_at = new Date(Date.now() - 2 * 3600_000).toISOString(); });

    const r = run(["msg", "stale", "--json"]);
    expect(r.status).toBe(0);
    const st = JSON.parse(r.stdout);
    expect(st.count).toBe(1);
    expect(st.ids).toContain(id);
    expect(run(["msg", "stale", "--check"]).status).toBe(2);
  }, 20000);

  test("已消费（delivered_at）→ 不算卡住", () => {
    const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "已读", "--kind", "reply"]);
    const id = sent.stdout.trim().split("\t")[0];
    rewrite("ses_b", id, (m) => {
      m.created_at = new Date(Date.now() - 2 * 3600_000).toISOString();
      m.delivered_at = new Date().toISOString();
    });
    expect(JSON.parse(run(["msg", "stale", "--json"]).stdout).count).toBe(0);
    expect(run(["msg", "stale", "--check"]).status).toBe(0);
  }, 20000);

  test("终态 / 未到阈值 / exhausted 都不算", () => {
    const a = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "新消息", "--kind", "reply"]).stdout.trim().split("\t")[0];
    const b = run(["msg", "send", "--to", "ses_b", "--session", "ses_s", "--subject", "已关", "--kind", "reply"]).stdout.trim().split("\t")[0];
    rewrite("ses_b", b, (m) => {
      m.created_at = new Date(Date.now() - 2 * 3600_000).toISOString();
      m.state = "closed";
      m.closure_reason = "done";
    });
    const st = JSON.parse(run(["msg", "stale", "--json"]).stdout);
    expect(st.count).toBe(0);
    expect(st.ids).not.toContain(a);
    expect(st.ids).not.toContain(b);
  }, 20000);
});
