import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.js';

test('csv basic', () => {
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('a,b\n'), [['a', 'b']]);
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
});
test('csv quoted', () => {
  assert.deepEqual(parseCsv('name,note\n"Smith, John","He said ""hi"""'), [
    ['name', 'note'],
    ['Smith, John', 'He said "hi"'],
  ]);
  assert.deepEqual(parseCsv('a,"b\nc",d'), [['a', 'b\nc', 'd']]);
});
