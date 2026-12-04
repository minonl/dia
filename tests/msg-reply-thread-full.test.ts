import { describe, expect, test, beforeEach } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// #290：thread 满 3 次往返时 `dia msg reply` 必须**明确拒绝**（exit 2 + stdout 中文指引，无「形似成功」摘要），
// 并给一条出路：`--new-thread` 自动续一个新线程（subject 前缀「续 <原 thread id>」+ refs.continued_from）。
const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
let root: string;

const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, ...args], {
  encoding: "utf8",
  env: {
    ...(process.env as Record<string, string>),
    DIA_ROOT: root,
    DIA_HOME: root,
    DIA_DATA_DIR: root,
    DIA_MSG_WEBHOOK_URL: "",
    DIA_MSG_OPENCODE_API: "off",   // 本用例只关心 reply 语义，不碰投递通道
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

const inbox = (sid: string) => {
  const dir = join(root, "collab", "inbox", sid);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as any);
};
const msg = (sid: string, id: string) => inbox(sid).find((m) => m.id === id);
const eventsFor = (id: string): any[] => {
  const dir = join(root, "collab", "events");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
    .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((e: any) => e.msg_id === id);
};
const idOf = (stdout: string) => stdout.split("\t")[0];

/** 造一条 hops=3 的回复消息（在 ses_b 的收件箱里，等待 ses_a 再回）。 */
function threadAtHops3(): { id: string; thread: string } {
  const sent = run(["msg", "send", "--to", "ses_b", "--session", "ses_a", "--subject", "q", "--kind", "question", "--thread", "th_full", "--body", "q"]);
  expect(sent.status).toBe(0);
  let cur = idOf(sent.stdout);
  let from = "ses_b";
  for (let hop = 1; hop <= 3; hop++) {
    const r = run(["msg", "reply", cur, "--body", `r${hop}`, "--session", from]);
    expect(r.status).toBe(0);
    cur = idOf(r.stdout);
    from = from === "ses_b" ? "ses_a" : "ses_b";
  }
  // cur 现在在 from 的收件箱里，hops=3：下一条回复由对方（另一个会话）发起
  expect(msg(from, cur).hops).toBe(3);
  expect(msg(from, cur).thread_id).toBe("th_full");
  return { id: cur, thread: "th_full" };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dia-threadfull-"));
  session("ses_a");
  session("ses_b");
});

describe("#290 thread 满 3 次往返时 reply 的语义", () => {
  test("满 thread 直接 reply → exit 2 + stdout 中文指引，且没有 replied 事件、没有新消息", () => {
    const { id } = threadAtHops3();
    // 消息在谁的收件箱里，谁就是「该回复的人」（reply 只认自己 inbox 里的消息）
    const sender = msg("ses_b", id) ? "ses_b" : "ses_a";
    const target = sender === "ses_b" ? "ses_a" : "ses_b";
    const beforeB = inbox("ses_b").length;
    const beforeA = inbox("ses_a").length;

    const r = run(["msg", "reply", id, "--body", "第 4 次", "--session", sender]);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("该 thread 已满 3 次往返");
    expect(r.stdout).toContain("--new-thread");
    // 不得打印任何形似成功的摘要（新消息 id / thread 行）
    expect(r.stdout).not.toMatch(/^m-[0-9a-z]+/m);
    expect(r.stderr).toContain("E_HOPS");
    // 没有写任何东西：状态未变、没有 replied 事件、两个收件箱条数不变
    expect(eventsFor(id).some((e) => e.event === "replied")).toBe(false);
    expect(inbox("ses_b").length).toBe(beforeB);
    expect(inbox("ses_a").length).toBe(beforeA);
  });

  test("--new-thread → 成功、新 thread、subject 前缀「续 <原 thread>」、refs 指回原 thread，status 可见续接", () => {
    const { id, thread } = threadAtHops3();
    const sender = msg("ses_b", id) ? "ses_b" : "ses_a";
    const target = sender === "ses_b" ? "ses_a" : "ses_b";

    const r = run(["msg", "reply", id, "--body", "续一条", "--session", sender, "--new-thread"]);
    expect(r.status).toBe(0);
    const newId = idOf(r.stdout);

    // 新消息落在原消息的 from（= 对方）收件箱
    const fresh = msg(target, newId);
    expect(fresh).toBeTruthy();
    expect(fresh.thread_id).not.toBe(thread);
    expect(fresh.subject.startsWith(`续 ${thread}`)).toBe(true);
    expect(fresh.hops).toBe(0);
    expect(fresh.refs.continued_from).toBe(thread);
    expect(fresh.refs.continued_from_msg).toBe(id);

    // 原消息仍被标成 replied（不是「什么都没发生」）
    const orig = msg(sender, id);
    expect(orig.state).toBe("replied");
    expect(orig.reply_id).toBe(newId);

    // `dia msg status` 能看出续接关系
    const st = JSON.parse(run(["msg", "status", newId, "--json"]).stdout);
    expect(st.continued_from).toBe(thread);
    expect(st.refs.continued_from).toBe(thread);
    const human = run(["msg", "status", newId]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain(`续接自=${thread}`);
  });
});
