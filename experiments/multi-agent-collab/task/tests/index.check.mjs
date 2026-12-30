import test from 'node:test';
import assert from 'node:assert/strict';
import * as lib from '../src/index.js';

test('index exports all', () => {
  for (const name of ['avg', 'median', 'slugify', 'parseCsv']) {
    assert.equal(typeof lib[name], 'function', `missing export ${name}`);
  }
  assert.equal(lib.avg([2, 4]), 3);
  assert.equal(lib.median([1, 2]), 1.5);
  assert.equal(lib.slugify('A B'), 'a-b');
  assert.deepEqual(lib.parseCsv('x\n1'), [['x'], ['1']]);
});
