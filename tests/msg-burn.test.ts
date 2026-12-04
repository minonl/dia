// 正文即焚（burn）：消息正文在「不再需要」时被清掉，元数据留作审计。
//
// 口径：
//   · burn 只清 body（+ bodies/<id>.md），留 burned_at / burn_reason / body_sha256 / body_bytes；
//   · ack → burned(acked)；超时升级 → burned(timeout)；不可投递 → burned(undeliverable)；
//   · 幂等：重复 ack/burn 不覆盖首个 burned_at，不报错；
//   · `dia msg burn` 是兜底命令，默认 dry-run，--apply 才写盘。
import { describe, expect, test, beforeEach } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const cli = join(import.meta.dir, "..", "packages", "cli", "src", "index.ts");
let root: string;
const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", [cli, "msg", ...args], {
  encoding: "utf8",
  env: { ...process.env, DIA_ROOT: root, DIA_SESSION_ID: "", OPENCODE_SESSION_ID: "", ...env },
});
const json = (s: string) => JSON.parse(s);
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const readMsg = (sid: string, id: string) =>
  JSON.parse(readFileSync(join(root, "collab", "inbox", sid, `${id}.json`), "utf8"));

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "dia-burn-")); });

/** 造会话记录（retryDue/escalateDue 都按 sessions/ 里的记录遍历） */
function session(sid: string) {
  const sd = join(root, "collab", "sessions");
  mkdirSync(sd, { recursive: true });
  writeFileSync(join(sd, `${sid}.json`), JSON.stringify({
    schema: 1, session_id: sid, host: "cli", display_name: sid, cwd: "/tmp",
    started_at: new Date().toISOString(), last_seen: new Date().toISOString(),
    capabilities: ["msg:v2"], address: `session:${sid}`,
  }));
}

type Seed = {
  id: string; sid: string; body?: string; state?: string; ageMs?: number;
  attempts?: number; nextRetryAt?: string; bodyRef?: string; injectedAt?: string;
};
function seed(o: Seed) {
  const dir = join(root, "collab", "inbox", o.sid);
  mkdirSync(dir, { recursive: true });
  const created = new Date(Date.now() - (o.ageMs ?? 60_000)).toISOString();
  const bytes = Buffer.byteLength(o.body ?? "");
  writeFileSync(join(dir, `${o.id}.json`), JSON.stringify({
    schema: 2, id: o.id, thread_id: "th-burn", seq: 1,
    from: { session_id: "ses_from" }, to: { session_id: o.sid },
    kind: "notify", subject: `s-${o.id}`,
    ...(o.body !== undefined ? { body: o.body, body_bytes: bytes } : {}),
    ...(o.bodyRef ? { body_ref: o.bodyRef } : {}),
    requires_reply: false, hops: 0, idempotency_key: `th-burn#${o.id}`,
    created_at: created, state: o.state || "pending", transport: "file",
    ...(o.injectedAt ? { injected_at: o.injectedAt } : {}),
    ...(o.attempts !== undefined ? { attempts: o.attempts } : {}),
    ...(o.nextRetryAt ? { next_retry_at: o.nextRetryAt } : {}),
  }));
}

describe("正文即焚：ack", () => {
  test("send → ack：body 清空、state=acked、有 body_sha256、body_bytes 保持原值", () => {
    session("ses_a"); session("ses_b");
    const sent = json(run(["send", "--to", "ses_b", "--kind", "notify", "--subject", "S", "--body", "危险正文", "--json"],
      { DIA_SESSION_ID: "ses_a" }).stdout);
    expect(readMsg("ses_b", sent.id).body).toBe("危险正文");

    const r = run(["ack", sent.id, "--json"], { DIA_SESSION_ID: "ses_b" });
    if (r.status !== 0) console.error(r.stdout, r.stderr);
    expect(r.status).toBe(0);
    expect(json(r.stdout).state).toBe("acked");

    const m = readMsg("ses_b", sent.id);
    expect(m.state).toBe("acked");
    expect(m.body).toBe("");
    expect(m.body_ref).toBeUndefined();
    expect(m.burn_reason).toBe("acked");
    expect(m.burned_at).toBeTruthy();
    expect(m.body_sha256).toBe(sha("危险正文"));
    // 原长度保留（不是 0）
    expect(m.body_bytes).toBe(Buffer.byteLength("危险正文"));
    // 元数据原样
    expect(m.subject).toBe("S");
    expect(m.from.session_id).toBe("ses_a");
    expect(m.to.session_id).toBe("ses_b");
    expect(m.thread_id).toBe(sent.thread_id);
    expect(m.kind).toBe("notify");
  });

  test("重复 ack 幂等：不报错，不覆盖首个 burned_at", () => {
    session("ses_a"); session("ses_b");
    const sent = json(run(["send", "--to", "ses_b", "--subject", "S2", "--body", "b2", "--json"], { DIA_SESSION_ID: "ses_a" }).stdout);
    expect(run(["ack", sent.id, "--json"], { DIA_SESSION_ID: "ses_b" }).status).toBe(0);
    const first = readMsg("ses_b", sent.id);

    const again = run(["ack", sent.id, "--json"], { DIA_SESSION_ID: "ses_b" });
    expect(again.status).toBe(0);
    expect(json(again.stdout).state).toBe("acked");

    const second = readMsg("ses_b", sent.id);
    expect(second.burned_at).toBe(first.burned_at);
    expect(second.body_sha256).toBe(first.body_sha256);
    expect(second.body).toBe("");
  });

  test("show 读到已焚消息不崩：body 为空，带 burned_at/burn_reason/sha 前 12 位", () => {
    session("ses_a"); session("ses_b");
    const sent = json(run(["send", "--to", "ses_b", "--subject", "S3", "--body", "xyz", "--json"], { DIA_SESSION_ID: "ses_a" }).stdout);
    run(["ack", sent.id, "--json"], { DIA_SESSION_ID: "ses_b" });

    const r = run(["show", sent.id], { DIA_SESSION_ID: "ses_b" });
    if (r.status !== 0) console.error(r.stdout, r.stderr);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("正文已焚");
    expect(r.stdout).toContain(sha("xyz").slice(0, 12));

    const j = json(run(["show", sent.id, "--json"], { DIA_SESSION_ID: "ses_b" }).stdout);
    expect(j.body).toBe("");
    expect(j.burned_at).toBeTruthy();
    expect(j.burn_reason).toBe("acked");
  });
});

describe("正文即焚：超时 / 不可投递", () => {
  test("超时升级 → burn_reason=timeout，tombstone 事件照常进 trace", () => {
    session("ses_a");
    // 已送达（injected_at 有值）才焚：升级焚正文的旧行为对「确实送到过」的消息不回归
    seed({ id: "m-old", sid: "ses_a", body: "超时正文", ageMs: 5 * 3600_000, injectedAt: new Date().toISOString() });
    const r = run(["escalate", "--due"]);
    if (r.status !== 0) console.error(r.stdout, r.stderr);
    expect(r.stdout).toContain("m-old");

    const m = readMsg("ses_a", "m-old");
    expect(m.state).toBe("escalated");
    expect(m.body).toBe("");
    expect(m.burn_reason).toBe("timeout");
    expect(m.body_sha256).toBe(sha("超时正文"));

    const t = run(["trace", "m-old", "--json"]);
    expect(t.stdout).toContain("escalated");
    expect(t.stdout).toContain("burned");
  });

  test("超时升级但从未送达（injected_at 为空）→ 只标 escalated，正文保留（P1 守卫）", () => {
    session("ses_a");
    seed({ id: "m-never", sid: "ses_a", body: "没送到过的正文", ageMs: 5 * 3600_000 });
    const r = run(["escalate", "--due"]);
    expect(r.status).toBe(0);
    const m = readMsg("ses_a", "m-never");
    expect(m.state).toBe("escalated");
    expect(m.burned_at).toBeUndefined();
    expect(m.body).toBe("没送到过的正文");
  });

  test("重试预算耗尽但会话记录还在 → 不焚，也不再进重试队列（等 TTL 升级兜底）", () => {
    session("ses_a");
    seed({ id: "m-dead", sid: "ses_a", body: "投不出去的正文", state: "pending", attempts: 3,
      nextRetryAt: new Date(Date.now() - 1000).toISOString() });

    const r = run(["retry", "--json"]);
    if (r.status !== 0) console.error(r.stdout, r.stderr);
    expect(r.status).toBe(0);
    const rows = json(r.stdout).retried as any[];
    // 预算用完就不再重投；但有会话记录 = 进程可能重启回来读 → 正文必须留着
    expect(rows.some((x) => x.id === "m-dead")).toBe(false);
    const m = readMsg("ses_a", "m-dead");
    expect(m.body).toBe("投不出去的正文");
    expect(m.burned_at).toBeUndefined();
  });

  test("目标会话不存在（过宽限期）→ 收敛为 escalated，正文保留（2026-12-04 改为不焚）", () => {
    // 没有 ses_ghost 的会话记录：这个收件箱没人读。从未送达 ⇒ 正文必须留（#296 同口径），
    // 但状态要明确收敛（此前是「焚正文 + state 仍 pending」的僵尸消息）。
    seed({ id: "m-ghost", sid: "ses_ghost", body: "幽灵正文", ageMs: 11 * 60_000 });
    const r = run(["retry", "--json"]);
    expect(r.status).toBe(0);
    const m = readMsg("ses_ghost", "m-ghost");
    expect(m.state).toBe("escalated");
    expect(m.escalated_at).toBeTruthy();
    expect(m.body).toBe("幽灵正文");
    expect(m.burned_at).toBeUndefined();
  });

  test("目标会话不存在但还在宽限期内 → 不焚（留给稍后启动的会话）", () => {
    seed({ id: "m-fresh", sid: "ses_late", body: "刚发的正文", ageMs: 60_000 });
    run(["retry", "--json"]);
    expect(readMsg("ses_late", "m-fresh").body).toBe("刚发的正文");
    expect(readMsg("ses_late", "m-fresh").burned_at).toBeUndefined();
  });

  test("会话记录存在但进程没起（超过宽限期）→ 不焚", () => {
    // 记录在 = 可能有重启后的进程回来读，正文必须留着（靠 TTL 升级兜底）
    session("ses_down");
    seed({ id: "m-down", sid: "ses_down", body: "等进程回来读", ageMs: 60 * 60_000 });
    const r = run(["upkeep", "--json"]);
    expect(r.status).toBe(0);
    const m = readMsg("ses_down", "m-down");
    expect(m.body).toBe("等进程回来读");
    expect(m.burned_at).toBeUndefined();
  });

  test("完全没有会话记录（超过宽限期）→ escalated（无人认领），正文保留", () => {
    seed({ id: "m-nobody", sid: "ses_nobody", body: "无人认领正文", ageMs: 60 * 60_000 });
    expect(run(["upkeep", "--json"]).status).toBe(0);
    const m = readMsg("ses_nobody", "m-nobody");
    expect(m.state).toBe("escalated");
    expect(m.body).toBe("无人认领正文");
    expect(m.burned_at).toBeUndefined();
  });
});

describe("正常流程自己收尾：reply / close / upkeep", () => {
  test("reply 成功后原文被焚（state=replied，reason=replied）", () => {
    session("ses_a"); session("ses_b");
    const sent = json(run(["send", "--to", "ses_b", "--kind", "question", "--subject", "Q", "--body", "原文正文", "--json"],
      { DIA_SESSION_ID: "ses_a" }).stdout);
    const r = run(["reply", sent.id, "--body", "结论", "--json"], { DIA_SESSION_ID: "ses_b" });
    if (r.status !== 0) console.error(r.stdout, r.stderr);
    expect(r.status).toBe(0);

    const m = readMsg("ses_b", sent.id);
    expect(m.state).toBe("replied");
    expect(m.body).toBe("");
    expect(m.burn_reason).toBe("replied");
    expect(m.body_sha256).toBe(sha("原文正文"));
    expect(m.body_bytes).toBe(Buffer.byteLength("原文正文"));
    // 回复本身有正文（不受影响）
    const rep = json(r.stdout).reply;
    expect(readMsg("ses_a", rep.id).body).toBe("结论");
  });

  test("close 成功后原文被焚（reason=closed），收件人与发送方两条路径都算", () => {
    session("ses_a"); session("ses_b");
    const r1 = json(run(["send", "--to", "ses_b", "--subject", "C1", "--body", "收件人关的正文", "--json"], { DIA_SESSION_ID: "ses_a" }).stdout);
    expect(run(["close", r1.id, "--reason", "done"], { DIA_SESSION_ID: "ses_b" }).status).toBe(0);
    const m1 = readMsg("ses_b", r1.id);
    expect(m1.state).toBe("closed");
    expect(m1.body).toBe("");
    expect(m1.burn_reason).toBe("closed");
    expect(m1.body_sha256).toBe(sha("收件人关的正文"));

    const r2 = json(run(["send", "--to", "ses_b", "--subject", "C2", "--body", "发送方撤回的正文", "--json"], { DIA_SESSION_ID: "ses_a" }).stdout);
    expect(run(["close", r2.id, "--reason", "dropped"], { DIA_SESSION_ID: "ses_a" }).status).toBe(0);
    const m2 = readMsg("ses_b", r2.id);
    expect(m2.state).toBe("closed");
    expect(m2.body).toBe("");
    expect(m2.burn_reason).toBe("closed");
  });

  test("upkeep 自动清扫历史终态；跑第二次没有任何新增（幂等）", () => {
    session("ses_a");
    seed({ id: "m-hist-esc", sid: "ses_a", body: "历史升级正文", state: "escalated", ageMs: 6 * 3600_000,
      injectedAt: new Date(Date.now() - 6 * 3600_000).toISOString() });
    seed({ id: "m-hist-closed", sid: "ses_a", body: "历史关闭正文", state: "closed" });
    seed({ id: "m-live", sid: "ses_a", body: "还活着的正文", state: "pending", ageMs: 60_000 });

    const first = json(run(["upkeep", "--json"]).stdout);
    expect(first.swept.burned).toBe(2);
    const esc = readMsg("ses_a", "m-hist-esc");
    expect(esc.body).toBe("");
    expect(esc.burn_reason).toBe("timeout");       // 升级来的记 timeout
    const closed = readMsg("ses_a", "m-hist-closed");
    expect(closed.body).toBe("");
    expect(closed.burn_reason).toBe("closed");
    expect(readMsg("ses_a", "m-live").body).toBe("还活着的正文");

    const burnedAt = [esc.burned_at, closed.burned_at];
    const second = json(run(["upkeep", "--json"]).stdout);
    expect(second.swept.burned).toBe(0);
    expect(readMsg("ses_a", "m-hist-esc").burned_at).toBe(burnedAt[0]);
    expect(readMsg("ses_a", "m-hist-closed").burned_at).toBe(burnedAt[1]);
  });

  test("清扫事件只写一条（多封一起焚也只一条 burn.sweep）", () => {
    session("ses_a");
    for (const id of ["m-s1", "m-s2", "m-s3"]) seed({ id, sid: "ses_a", body: `${id}-body`, state: "closed" });
    run(["upkeep", "--json"]);

    const evDir = join(root, "collab", "events");
    const lines = readdirSync(evDir).flatMap((f) => readFileSync(join(evDir, f), "utf8").split("\n").filter(Boolean));
    const sweeps = lines.filter((l) => l.includes('"burn.sweep"'));
    expect(sweeps.length).toBe(1);
    const ev = JSON.parse(sweeps[0]);
    expect(ev.note).toContain("burned=3");
    expect(ev.note).toContain("scanned=3");

    // 第二轮无事可做：不再写第二条
    run(["upkeep", "--json"]);
    const after = readdirSync(evDir).flatMap((f) => readFileSync(join(evDir, f), "utf8").split("\n").filter(Boolean))
      .filter((l) => l.includes('"burn.sweep"'));
    expect(after.length).toBe(1);
  });
});

describe("dia msg burn（兜底批量，默认 dry-run）", () => {
  test("默认 dry-run 不写盘；--apply 才写；未终态不受影响", () => {
    session("ses_a");
    seed({ id: "m-acked", sid: "ses_a", body: "a-body", state: "acked" });
    seed({ id: "m-replied", sid: "ses_a", body: "r-body", state: "replied" });
    seed({ id: "m-pending", sid: "ses_a", body: "p-body", state: "pending" });

    const dry = run(["burn", "--json"]);
    expect(dry.status).toBe(0);
    const d = json(dry.stdout);
    expect(d.dry_run).toBe(true);
    expect(d.burned).toBe(0);
    expect(d.candidates.map((c: any) => c.id).sort()).toEqual(["m-acked", "m-replied"]);
    // 没有写盘
    expect(readMsg("ses_a", "m-acked").body).toBe("a-body");
    expect(readMsg("ses_a", "m-acked").burned_at).toBeUndefined();

    // 显式 --dry-run 与 --apply 同给：报用法错误
    expect(run(["burn", "--dry-run", "--apply"]).status).toBe(2);

    const applied = run(["burn", "--apply", "--json"]);
    expect(applied.status).toBe(0);
    expect(json(applied.stdout).burned).toBe(2);
    for (const id of ["m-acked", "m-replied"]) {
      const m = readMsg("ses_a", id);
      expect(m.body).toBe("");
      expect(m.burned_at).toBeTruthy();
      expect(m.body_sha256).toBe(sha(id === "m-acked" ? "a-body" : "r-body"));
    }
    // 未终态的不动
    expect(readMsg("ses_a", "m-pending").body).toBe("p-body");
    expect(readMsg("ses_a", "m-pending").burned_at).toBeUndefined();

    // 再跑一次：已焚的不再是候选
    expect(json(run(["burn", "--json"]).stdout).candidates.length).toBe(0);
  });

  test("--closed 只收 closed", () => {
    session("ses_a");
    seed({ id: "m-acked2", sid: "ses_a", body: "x", state: "acked" });
    seed({ id: "m-closed", sid: "ses_a", body: "y", state: "closed" });
    const d = json(run(["burn", "--closed", "--json"]).stdout);
    expect(d.candidates.map((c: any) => c.id)).toEqual(["m-closed"]);
  });

  test("默认收「已送达后升级」的 escalated，按 timeout 记", () => {
    session("ses_a");
    seed({
      id: "m-esc", sid: "ses_a", body: "升级遗留正文", state: "escalated", ageMs: 6 * 3600_000,
      injectedAt: new Date(Date.now() - 6 * 3600_000).toISOString(),
    });
    expect(json(run(["burn", "--json"]).stdout).candidates.map((c: any) => c.id)).toEqual(["m-esc"]);
    expect(run(["burn", "--apply", "--json"]).status).toBe(0);
    const m = readMsg("ses_a", "m-esc");
    expect(m.body).toBe("");
    expect(m.burn_reason).toBe("timeout");
    expect(m.body_sha256).toBe(sha("升级遗留正文"));
  });

  // #296（2026-12-04 实测 825 条）：escalateDue 给「从未送达」留了正文，burnTerminal 却把它烧了
  test("从未送达（无 injected_at）的 escalated：burnTerminal 不得焚正文", () => {
    session("ses_a");
    seed({ id: "m-never2", sid: "ses_a", body: "没送到过的正文", state: "escalated", ageMs: 6 * 3600_000 });
    const d = json(run(["burn", "--json"]).stdout);
    expect(d.candidates.map((c: any) => c.id)).not.toContain("m-never2");
    expect(d.kept_undelivered).toBe(1);

    expect(run(["burn", "--apply", "--json"]).status).toBe(0);
    const m = readMsg("ses_a", "m-never2");
    expect(m.body).toBe("没送到过的正文");
    expect(m.burned_at).toBeUndefined();
  });
});

describe("向后兼容", () => {
  test("老消息（无 burned_*/body_bytes）读出来不报错、body 正常", () => {
    const dir = join(root, "collab", "inbox", "ses_old");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "m-old.json"), JSON.stringify({
      schema: 2, id: "m-old", thread_id: "th-old", seq: 1,
      from: { session_id: "ses_a" }, to: { session_id: "ses_old" },
      kind: "notify", subject: "老消息", body: "旧正文",
      requires_reply: false, hops: 0, idempotency_key: "th-old#1",
      created_at: "2026-11-01T00:00:00Z", state: "acked", transport: "file",
    }));
    const r = run(["show", "m-old", "--json"]);
    if (r.status !== 0) console.error(r.stdout, r.stderr);
    expect(r.status).toBe(0);
    const m = json(r.stdout);
    expect(m.body).toBe("旧正文");
    expect(m.burned_at).toBeUndefined();
    expect(m.burn_reason).toBeUndefined();
  });

  test("老终态消息被 burn --apply 补焚：body_bytes 从原正文补算", () => {
    const dir = join(root, "collab", "inbox", "ses_old");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "m-acked-old.json"), JSON.stringify({
      schema: 2, id: "m-acked-old", thread_id: "th-old", seq: 1,
      from: { session_id: "ses_a" }, to: { session_id: "ses_old" },
      kind: "notify", subject: "老 acked", body: "遗留正文",
      requires_reply: false, hops: 0, idempotency_key: "th-old#2",
      created_at: "2026-11-01T00:00:00Z", state: "acked", transport: "file",
    }));
    expect(run(["burn", "--apply", "--json"]).status).toBe(0);
    const m = readMsg("ses_old", "m-acked-old");
    expect(m.body).toBe("");
    expect(m.body_sha256).toBe(sha("遗留正文"));
    expect(m.body_bytes).toBe(Buffer.byteLength("遗留正文"));
  });

  test("body_ref（大正文）被焚时同时删掉 bodies/ 下的文件", () => {
    const bodies = join(root, "collab", "bodies");
    mkdirSync(bodies, { recursive: true });
    writeFileSync(join(bodies, "m-big.md"), "大正文内容");
    seed({ id: "m-big", sid: "ses_a", state: "acked", bodyRef: "bodies/m-big.md" });
    session("ses_a");

    expect(existsSync(join(bodies, "m-big.md"))).toBe(true);
    expect(run(["burn", "--apply", "--json"]).status).toBe(0);
    const m = readMsg("ses_a", "m-big");
    expect(m.body_ref).toBeUndefined();
    expect(m.body_sha256).toBe(sha("大正文内容"));
    expect(existsSync(join(bodies, "m-big.md"))).toBe(false);
  });
});
