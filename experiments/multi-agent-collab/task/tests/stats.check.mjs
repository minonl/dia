import test from 'node:test';
import assert from 'node:assert/strict';
import { avg, median } from '../src/stats.js';

test('avg basic', () => {
  assert.equal(avg([1, 2, 3]), 2);
  assert.equal(avg([2, 4]), 3);
  assert.equal(avg([5]), 5);
});
test('avg empty throws & no mutation', () => {
  assert.throws(() => avg([]), /empty/i);
  const a = [1, 2, 3];
  avg(a);
  assert.deepEqual(a, [1, 2, 3]);
});
test('median odd/even', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([7]), 7);
});
test('median empty throws & no mutation', () => {
  assert.throws(() => median([]), /empty/i);
  const a = [3, 1, 2];
  median(a);
  assert.deepEqual(a, [3, 1, 2]);
});
