import assert from "node:assert/strict";
import { mergeIntervals, contains, clipIntervals } from "../src/interval.ts";

// empty input
assert.deepEqual(mergeIntervals([]), []);
assert.equal(contains([], 0), false);
assert.deepEqual(clipIntervals([], { start: 0, end: 10 }), []);

// basic merge: overlap, containment, sorting out-of-order
assert.deepEqual(mergeIntervals([{ start: 5, end: 10 }, { start: 1, end: 3 }]), [
  { start: 1, end: 3 },
  { start: 5, end: 10 },
]);
assert.deepEqual(mergeIntervals([{ start: 1, end: 5 }, { start: 3, end: 8 }]), [{ start: 1, end: 8 }]);
assert.deepEqual(mergeIntervals([{ start: 1, end: 10 }, { start: 3, end: 5 }]), [{ start: 1, end: 10 }]);

// adjacent half-open intervals must merge: [1,3) + [3,5) -> [1,5)
assert.deepEqual(mergeIntervals([{ start: 1, end: 3 }, { start: 3, end: 5 }]), [{ start: 1, end: 5 }]);
// non-adjacent boundary stays separate
assert.deepEqual(mergeIntervals([{ start: 1, end: 3 }, { start: 4, end: 5 }]), [
  { start: 1, end: 3 },
  { start: 4, end: 5 },
]);

// duplicate + out-of-order + chain of adjacent intervals
assert.deepEqual(
  mergeIntervals([
    { start: 10, end: 20 },
    { start: 1, end: 5 },
    { start: 10, end: 20 },
    { start: 5, end: 6 },
    { start: 2, end: 4 },
  ]),
  [
    { start: 1, end: 6 },
    { start: 10, end: 20 },
  ],
);
assert.deepEqual(
  mergeIntervals([
    { start: 3, end: 4 },
    { start: 1, end: 2 },
    { start: 2, end: 3 },
  ]),
  [{ start: 1, end: 4 }],
);

// negative endpoints
assert.deepEqual(mergeIntervals([{ start: -5, end: -1 }, { start: -1, end: 2 }]), [
  { start: -5, end: 2 },
]);

// no mutation and fresh objects
const mergeInput = [{ start: 5, end: 10 }, { start: 1, end: 3 }];
const mergeSnapshot = JSON.stringify(mergeInput);
const mergeOut = mergeIntervals(mergeInput);
assert.equal(JSON.stringify(mergeInput), mergeSnapshot);
assert.notEqual(mergeOut, mergeInput);
assert.notEqual(mergeOut[0], mergeInput[1]);

// invalid format must throw
const invalidIntervals: unknown[] = [
  [{ start: 5, end: 5 }],
  [{ start: 10, end: 5 }],
  [{ start: 1.5, end: 3 }],
  [{ start: NaN, end: 3 }],
  [{ start: 0, end: Infinity }],
  [{ start: "1", end: 3 }],
  [{ start: 1 }],
  [null],
  [undefined],
  "not array",
  [{ start: Number.MAX_SAFE_INTEGER + 1, end: Number.MAX_SAFE_INTEGER + 2 }],
];
for (const bad of invalidIntervals) {
  assert.throws(() => mergeIntervals(bad as any), Error, `mergeIntervals invalid: ${String(bad && JSON.stringify(bad))}`);
}

// contains: half-open boundary [start, end), unsorted/unmerged input, negative
const ivs = [
  { start: 10, end: 20 },
  { start: 1, end: 5 },
  { start: 5, end: 8 },
];
assert.equal(contains(ivs, 1), true); // start included
assert.equal(contains(ivs, 5), true); // boundary covered by adjacent [5,8)
assert.equal(contains(ivs, 8), false); // end excluded
assert.equal(contains(ivs, 10), true);
assert.equal(contains(ivs, 20), false);
assert.equal(contains(ivs, 0), false);
assert.equal(contains([{ start: -3, end: -1 }], -2), true);
assert.equal(contains([{ start: -3, end: -1 }], -1), false);
assert.equal(contains([{ start: 0, end: 5 }], 5), false);

// contains invalid point / interval throws
for (const p of [1.5, NaN, Infinity, "3", null]) {
  assert.throws(() => contains(ivs, p as any), Error, `contains invalid point: ${String(p)}`);
}
assert.throws(() => contains([{ start: 1, end: 1 }], 1), Error);
assert.throws(() => contains("bad" as any, 1), Error);

// clipIntervals: intersection, dropping empty/touching, range inside interval
assert.deepEqual(clipIntervals([{ start: 0, end: 10 }], { start: 3, end: 7 }), [{ start: 3, end: 7 }]);
assert.deepEqual(
  clipIntervals([{ start: 5, end: 10 }, { start: 0, end: 2 }], { start: 3, end: 7 }),
  [{ start: 5, end: 7 }],
);
assert.deepEqual(clipIntervals([{ start: 0, end: 10 }], { start: 2, end: 5 }), [{ start: 2, end: 5 }]);
assert.deepEqual(clipIntervals([{ start: 0, end: 2 }], { start: 2, end: 5 }), []); // touching dropped
assert.deepEqual(clipIntervals([{ start: 3, end: 4 }], { start: 3, end: 4 }), [{ start: 3, end: 4 }]);
assert.deepEqual(clipIntervals([{ start: 10, end: 20 }], { start: 0, end: 5 }), []);

// clip then merge overlapping/adjacent/out-of-order/duplicates
assert.deepEqual(
  clipIntervals([{ start: 0, end: 5 }, { start: 4, end: 12 }], { start: 2, end: 10 }),
  [{ start: 2, end: 10 }],
);
assert.deepEqual(
  clipIntervals([{ start: 0, end: 3 }, { start: 3, end: 5 }], { start: 2, end: 4 }),
  [{ start: 2, end: 4 }],
);
assert.deepEqual(
  clipIntervals([{ start: 8, end: 12 }, { start: 0, end: 5 }, { start: 8, end: 12 }], { start: 4, end: 9 }),
  [
    { start: 4, end: 5 },
    { start: 8, end: 9 },
  ],
);
assert.deepEqual(clipIntervals([{ start: -5, end: 5 }], { start: -2, end: 2 }), [{ start: -2, end: 2 }]);

// no mutation and fresh objects for clip
const clipInput = [{ start: 0, end: 10 }];
const clipRange = { start: 2, end: 8 };
const clipSnapshot = JSON.stringify({ clipInput, clipRange });
const clipOut = clipIntervals(clipInput, clipRange);
assert.equal(JSON.stringify({ clipInput, clipRange }), clipSnapshot);
assert.notEqual(clipOut, clipInput);
assert.notEqual(clipOut[0], clipInput[0]);

// clip invalid range / intervals throws (even for empty input)
for (const badRange of [
  { start: 3, end: 3 },
  { start: 5, end: 1 },
  { start: 0, end: 1.5 },
  { start: NaN, end: 2 },
  { start: "0", end: 2 },
  null,
  undefined,
]) {
  assert.throws(
    () => clipIntervals([{ start: 0, end: 1 }], badRange as any),
    Error,
    `clipIntervals invalid range: ${String(badRange && JSON.stringify(badRange))}`,
  );
}
assert.throws(() => clipIntervals([], { start: 2, end: 2 }), Error);
assert.throws(() => clipIntervals([{ start: 0, end: 0 }], { start: 0, end: 1 }), Error);
assert.throws(() => clipIntervals("bad" as any, { start: 0, end: 1 }), Error);

console.log("accept: interval-policy hidden cases passed");
