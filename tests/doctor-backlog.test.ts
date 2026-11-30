import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxBacklog, claimsExpired } from "../src/doctor";

let tmp: string;
const DAY = 24 * 3600 * 1000;
const oldDays = Number(process.env.DIA_INBOX_DAYS || 7);

beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), "dia-dr-")); });
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

function backdate(p: string, days: number) {
  const t = (Date.now() - days * DAY) / 1000;
  utimesSync(p, t, t);
}

describe("inbox 积压", () => {
  test("没有 inbox → 跳过（null）", () => {
    expect(inboxBacklog({ dataRoot: join(tmp, "nope") })).toBeNull();
  });

  test("全是新文件 → ok", () => {
    const inbox = join(tmp, "inbox");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "a.md"), "x");
    const c = inboxBacklog({ dataRoot: tmp })!;
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("无超过");
  });

  test("超过阈值 → warn 且列出最旧的", () => {
    const inbox = join(tmp, "inbox");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "old.md"), "x");
    backdate(join(inbox, "old.md"), oldDays + 3);
    const c = inboxBacklog({ dataRoot: tmp })!;
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("old.md");
    expect(c.detail).toContain("未认领 1 份");
  });

  test("阈值可用 DIA_INBOX_DAYS 覆盖", () => {
    const inbox = join(tmp, "inbox");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "two-days.md"), "x");
    backdate(join(inbox, "two-days.md"), 2);
    const prev = process.env.DIA_INBOX_DAYS;
    process.env.DIA_INBOX_DAYS = "1";
    try {
      expect(inboxBacklog({ dataRoot: tmp })!.status).toBe("warn");
    } finally {
      if (prev === undefined) delete process.env.DIA_INBOX_DAYS;
      else process.env.DIA_INBOX_DAYS = prev;
    }
  });
});

describe("claim 过期", () => {
  const ledgerOf = () => join(tmp, "core", "knowledge", "ledger", "ledger.jsonl");

  test("没有 ledger → 跳过（null）", () => {
    expect(claimsExpired({ dir: tmp })).toBeNull();
  });

  test("全部未过期 → ok", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(ledgerOf(), JSON.stringify({ id: "c1", review_by: "2999-01-01" }) + "\n");
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("1 条");
  });

  test("过期 → warn，列出 id@review_by", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(
      ledgerOf(),
      [JSON.stringify({ id: "c1", review_by: "2026-11-15" }), JSON.stringify({ id: "c2", review_by: "2999-01-01" })].join("\n") + "\n",
    );
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("c1@2026-11-15");
    expect(c.detail).toContain("claim 过期 1 条");
  });

  test("void / superseded 不计", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(
      ledgerOf(),
      [
        JSON.stringify({ type: "void", id: "c1", review_by: "2020-01-01" }),
        JSON.stringify({ id: "c2", review_by: "2020-01-01", superseded: true }),
      ].join("\n") + "\n",
    );
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("ok");
  });

  test("嵌套 review.review_by 也算（yan 的台账形状）", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(ledgerOf(), JSON.stringify({ op: "define", id: "C-02", review: { review_by: "2026-11-15" } }) + "\n");
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("warn");
    expect(c.detail).toContain("C-02@2026-11-15");
  });

  test("活仓优先于安装快照", () => {
    mkdirSync(join(tmp, "repos", "yan", "core", "knowledge", "ledger"), { recursive: true });
    mkdirSync(join(tmp, "snap", "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(join(tmp, "repos", "yan", "core", "knowledge", "ledger", "ledger.jsonl"),
      JSON.stringify({ id: "LIVE", review: { review_by: "2020-01-01" } }) + "\n");
    writeFileSync(join(tmp, "snap", "core", "knowledge", "ledger", "ledger.jsonl"),
      JSON.stringify({ id: "SNAP", review: { review_by: "2999-01-01" } }) + "\n");
    const c = claimsExpired({ dir: join(tmp, "snap"), id: "yan", dataRoot: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.detail).toContain("LIVE");
    expect(c.detail).not.toContain("SNAP");
  });


  test("事件流折叠：define 旧日期 + transition 顺延 → 取新日期", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(ledgerOf(), [
      JSON.stringify({ op: "define", id: "C-09", review: { review_by: "2026-11-15" } }),
      JSON.stringify({ op: "transition", id: "C-09", to: "active", review: { review_by: "2026-12-15" } }),
    ].join("\n") + "\n");
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("ok");
  });

  test("事件流折叠：retired 的 claim 不再计过期", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(ledgerOf(), [
      JSON.stringify({ op: "define", id: "C-02", review: { review_by: "2026-11-15" } }),
      JSON.stringify({ op: "transition", id: "C-02", to: "retired" }),
    ].join("\n") + "\n");
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("ok");
  });

  test("事件流折叠：transition 不带 review 时沿用上一次的日期", () => {
    mkdirSync(join(tmp, "core", "knowledge", "ledger"), { recursive: true });
    writeFileSync(ledgerOf(), [
      JSON.stringify({ op: "define", id: "C-10", review: { review_by: "2026-12-15" } }),
      JSON.stringify({ op: "transition", id: "C-10", to: "active" }),
    ].join("\n") + "\n");
    const c = claimsExpired({ dir: tmp }, new Date("2026-11-30T00:00:00Z"))!;
    expect(c.status).toBe("ok");
  });


  test("子目录不计入文件数（processed/ 这类归档目录不该算积压）", () => {
    const inbox = join(tmp, "inbox");
    mkdirSync(join(inbox, "processed-20261130"), { recursive: true });
    writeFileSync(join(inbox, "fresh.md"), "x");
    const c = inboxBacklog({ dataRoot: tmp })!;
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("1 个文件");
  });

});
