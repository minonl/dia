import { describe, expect, test, beforeEach } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// v2 语义（2026-12-07）：ack=认领（不焚、冻结升级）、只有 close 焚、escalated 可见可认领。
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
const run = (args: string[], extra: Record<string, string> = {}) =>
  spawnSync("bun", [cli, "msg", ...args], { encoding: "utf8", env: env(extra) });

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
const send = (args: string[] = [], extra: Record<string, string> = {}) => {
  const r = run(["send", "--to", "ses_b", "--body", "正文", "--subject", "S", "--json", ...args], { DIA_SESSION_ID: "ses_a", ...extra });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  return JSON.parse(r.stdout).id as string;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-sem-v2-"));
  mkdirSync(join(root, "collab"), { recursive: true });
  session("ses_a");
  session("ses_b");
});

describe("ack = 认领", () => {
  test("ack 不焚正文；only close 焚", () => {
    const id = send();
    expect(run(["ack", id, "--json"], { DIA_SESSION_ID: "ses_b" }).status).toBe(0);
    let m = readMsg("ses_b", id);
    expect(m.state).toBe("acked");
    expect(m.body).toBe("正文");
    expect(m.burned_at).toBeUndefined();
    expect(m.ack_kind).toBe("claim");

    expect(run(["close", id, "--reason", "done", "--json"], { DIA_SESSION_ID: "ses_b" }).status).toBe(0);
    m = readMsg("ses_b", id);
    expect(m.state).toBe("closed");
    expect(m.body).toBe("");
    expect(m.burn_reason).toBe("closed");
  }, 20000);

  test("逃生开关：DIA_MSG_ACK_BURN=1 恢复旧「ack 即焚」", () => {
    const id = send();
    expect(run(["ack", id, "--json"], { DIA_SESSION_ID: "ses_b", DIA_MSG_ACK_BURN: "1" }).status).toBe(0);
    const m = readMsg("ses_b", id);
    expect(m.state).toBe("acked");
    expect(m.body).toBe("");
    expect(m.burn_reason).toBe("acked");
  }, 20000);

  test("ack 冻结升级：ACK_HOLD 内不升级；到期升级但正文保留", () => {
    const id = send(["--kind", "question", "--requires-reply"]);
    run(["ack", id, "--json"], { DIA_SESSION_ID: "ses_b" });
    // created 拨到 5h 前，acked 拨到 1h 前：旧语义会因为 created>30min 升级；新语义 hold=4h 内不动
    rewrite("ses_b", id, (m) => {
      m.created_at = new Date(Date.now() - 5 * 3600_000).toISOString();
      m.acked_at = new Date(Date.now() - 1 * 3600_000).toISOString();
    });
    expect(run(["escalate", "--due", "--json"]).stdout).not.toContain(id);
    expect(readMsg("ses_b", id).state).toBe("acked");

    // 认领超过 hold（拨到 5h 前）→ 升级，但正文仍在
    rewrite("ses_b", id, (m) => { m.acked_at = new Date(Date.now() - 5 * 3600_000).toISOString(); });
    expect(run(["escalate", "--due", "--json"]).stdout).toContain(id);
    const m = readMsg("ses_b", id);
    expect(m.state).toBe("escalated");
    expect(m.body).toBe("正文");
    expect(m.burned_at).toBeUndefined();
  }, 20000);

  test("escalated 可以认领（我接了，别催）", () => {
    const id = send();
    rewrite("ses_b", id, (m) => {
      m.state = "escalated";
      m.escalated_at = new Date().toISOString();
      m.created_at = new Date(Date.now() - 6 * 3600_000).toISOString();
    });
    const r = run(["ack", id, "--json"], { DIA_SESSION_ID: "ses_b" });
    expect(r.status).toBe(0);
    const m = readMsg("ses_b", id);
    expect(m.state).toBe("acked");
    expect(m.acked_at).toBeTruthy();
  }, 20000);
});

describe("收件箱与指标", () => {
  test("dia in 默认不列 acked；--include-acked 才列", () => {
    const id = send();
    run(["ack", id, "--json"], { DIA_SESSION_ID: "ses_b" });
    expect(run(["inbox", "--json"], { DIA_SESSION_ID: "ses_b" }).stdout).not.toContain(id);
    expect(run(["inbox", "--include-acked", "--json"], { DIA_SESSION_ID: "ses_b" }).stdout).toContain(id);
  }, 20000);

  test("escalated 的 notify 默认隐藏（--include-fyi 才看）", () => {
    const id = send(["--kind", "notify"]);
    rewrite("ses_b", id, (m) => { m.state = "escalated"; m.escalated_at = new Date().toISOString(); });
    expect(run(["inbox", "--json"], { DIA_SESSION_ID: "ses_b" }).stdout).not.toContain(id);
    expect(run(["inbox", "--include-fyi", "--json"], { DIA_SESSION_ID: "ses_b" }).stdout).toContain(id);
  }, 20000);

  test("escalated 默认出现在 dia in（不再消失）", () => {
    const id = send(["--kind", "handoff"]);
    rewrite("ses_b", id, (m) => {
      m.state = "escalated";
      m.escalated_at = new Date().toISOString();
    });
    expect(run(["inbox", "--json"], { DIA_SESSION_ID: "ses_b" }).stdout).toContain(id);
  }, 20000);

  test("dia msg stale 报告 claimed（认领未完结）", () => {
    const id = send();
    run(["ack", id, "--json"], { DIA_SESSION_ID: "ses_b" });
    rewrite("ses_b", id, (m) => { m.acked_at = new Date(Date.now() - 5 * 3600_000).toISOString(); });
    const st = JSON.parse(run(["stale", "--json"]).stdout);
    expect(st.claimed.count).toBe(1);
    expect(st.claimed.ids).toContain(id);
    expect(run(["stale", "--check"]).status).toBe(2);
  }, 20000);

  test("escalated 的内部摘要（不外发）记录催办对象", () => {
    const id = send();
    rewrite("ses_b", id, (m) => { m.state = "escalated"; m.escalated_at = new Date().toISOString(); });
    const d = JSON.parse(run(["digest", "--json"]).stdout);
    expect(d.count).toBeGreaterThanOrEqual(1);
    expect(d.targets.some((t: any) => t.id === id && t.recipient === "ses_b")).toBe(true);
  }, 20000);

  test("dia msg status 带「投递实况」（不进宿主则显式可见）", () => {
    const id = send();
    const r = run(["status", id], { DIA_SESSION_ID: "ses_b" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("投递实况：");
    // 测试环境没有真宿主库 → 必须显式降级，而不是假装已送达
    expect(/absent|inbox_resident|consumed|exposed|no-db|sandbox/.test(r.stdout)).toBe(true);
  }, 20000);

  test("dia msg burn <id> 单条止血", () => {
    const id = send();
    expect(run(["burn", id]).status).toBe(0); // dry-run
    expect(readMsg("ses_b", id).body).toBe("正文");
    expect(run(["burn", id, "--apply", "--reason", "acked"]).status).toBe(0);
    const m = readMsg("ses_b", id);
    expect(m.body).toBe("");
    expect(m.burned_at).toBeTruthy();
  }, 20000);
});
