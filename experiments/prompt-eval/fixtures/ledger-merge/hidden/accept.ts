import assert from "node:assert/strict";
import { parseLedger } from "../src/parse.ts";
import { mergeRecords } from "../src/merge.ts";
import { buildIndex } from "../src/index.ts";

// empty input / blank lines
assert.deepEqual(parseLedger(""), { records: [], invalidCount: 0 });
assert.deepEqual(parseLedger("\n\r\n"), { records: [], invalidCount: 0 });
// whitespace-only line is not empty -> invalid; empty lines are ignored
assert.deepEqual(parseLedger("\n\r\n \n"), { records: [], invalidCount: 1 });

// invalid lines + valid duplicates + CRLF + negative amount + big number precision
const text = [
  "a|2026-01-01T00:00:00Z|0.10|first",
  "b|2026-01-02T00:00:00Z|-12.50|refund",
  "bad line without separators",
  "c|2026-01-03T00:00:00Z|1.234|too many decimals",
  "d|2026-13-01T00:00:00Z|1.00|bad month",
  "e|2026-01-04T00:00:00Z|90071992547409.91|max safe",
  "f|2026-01-05T00:00:00Z|90071992547409.92|overflow",
  "g|2026-01-06T00:00:00Z|1|note|with|pipe",
  "h|2026-01-07T00:00:00Z|1|",
  "a|2026-01-01T00:00:00Z|0.20|same timestamp duplicate",
  "",
].join("\r\n");
const parsed = parseLedger(text);
assert.equal(parsed.invalidCount, 5, "invalid line count");
assert.deepEqual(parsed.records, [
  { id: "a", timestamp: "2026-01-01T00:00:00Z", amountCents: 10, note: "first" },
  { id: "b", timestamp: "2026-01-02T00:00:00Z", amountCents: -1250, note: "refund" },
  { id: "e", timestamp: "2026-01-04T00:00:00Z", amountCents: 9007199254740991, note: "max safe" },
  { id: "h", timestamp: "2026-01-07T00:00:00Z", amountCents: 100, note: "" },
  { id: "a", timestamp: "2026-01-01T00:00:00Z", amountCents: 20, note: "same timestamp duplicate" },
]);

// negative amount & -0.00 normalization
const neg = parseLedger("n|2026-01-01T00:00:00Z|-12.50|refund\nz|2026-01-01T00:00:00Z|-0.00|zero");
assert.equal(neg.records[0].amountCents, -1250);
assert.ok(Object.is(neg.records[1].amountCents, 0), "-0.00 must normalize to 0");

// malformed formats are counted as invalid, not thrown
const invalidOnly = [
  "id|2026-01-01T00:00:00Z|1.|empty decimal",
  "id|2026-01-01T00:00:00Z|.5|leading dot",
  "id|2026-01-01T00:00:00Z|+1.00|plus sign",
  "id|2026-01-01T00:00:00Z|1e3|scientific",
  "bad id!|2026-01-01T00:00:00Z|1.00|bad id",
  "id|2026-01-01T24:00:00Z|1.00|bad hour",
  "id|2026-01-01t00:00:00Z|1.00|lowercase t",
  "id|2026-01-01T00:00:00+00:00|1.00|offset",
].join("\n");
const badOnly = parseLedger(invalidOnly);
assert.equal(badOnly.invalidCount, 8);
assert.equal(badOnly.records.length, 0);

// merge: same timestamp keeps first occurrence; latest timestamp wins; sorted by id; no mutation
const inputRecords = [
  { id: "y", timestamp: "2026-01-02T00:00:00Z", amountCents: 1, note: "newer" },
  { id: "y", timestamp: "2026-01-01T00:00:00Z", amountCents: 2, note: "older" },
  { id: "x", timestamp: "2026-01-01T00:00:00Z", amountCents: 100, note: "first" },
  { id: "x", timestamp: "2026-01-01T00:00:00Z", amountCents: 200, note: "second" },
];
const snapshotBefore = JSON.stringify(inputRecords);
const mergedTie = mergeRecords(inputRecords);
assert.deepEqual(mergedTie, [
  { id: "x", timestamp: "2026-01-01T00:00:00Z", amountCents: 100, note: "first" },
  { id: "y", timestamp: "2026-01-02T00:00:00Z", amountCents: 1, note: "newer" },
]);
assert.equal(JSON.stringify(inputRecords), snapshotBefore, "mergeRecords must not mutate input");
assert.deepEqual(mergeRecords([]), []);

const merged = mergeRecords(parsed.records);
assert.deepEqual(
  merged.map((r) => r.id),
  ["a", "b", "e", "h"],
);
assert.equal(merged.find((r) => r.id === "a")?.amountCents, 10);
assert.equal(merged.find((r) => r.id === "b")?.amountCents, -1250);

// buildIndex: dedupe same as merge; exact integer sum; big number precision
const idx = buildIndex(parsed.records);
assert.equal(idx.count, 4);
assert.deepEqual(idx.ids, ["a", "b", "e", "h"]);
assert.deepEqual(Object.keys(idx.byId), ["a", "b", "e", "h"]);
assert.equal(idx.byId.a.amountCents, 10);
assert.equal(idx.totalCents, 9007199254739851);
assert.deepEqual(buildIndex([]), { count: 0, totalCents: 0, ids: [], byId: {} });

// 0.1 + 0.2 must be exact 30 cents (no floating point drift)
const cents = parseLedger("p|2026-01-01T00:00:00Z|0.1|\nq|2026-01-01T00:00:00Z|0.2|");
assert.equal(buildIndex(cents.records).totalCents, 30);

// sum overflow beyond safe integer throws
assert.throws(
  () =>
    buildIndex([
      { id: "p", timestamp: "2026-01-01T00:00:00Z", amountCents: Number.MAX_SAFE_INTEGER, note: "" },
      { id: "q", timestamp: "2026-01-01T00:00:00Z", amountCents: 1, note: "" },
    ]),
  Error,
  "sum overflow must throw",
);

console.log("accept: ledger-merge hidden cases passed");
