import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/text.js';

test('slugify basic', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.equal(slugify('  Hello   World  '), 'hello-world');
  assert.equal(slugify('A/B Test'), 'a-b-test');
});
test('slugify symbols', () => {
  assert.equal(slugify('__foo__bar_'), 'foo-bar');
  assert.equal(slugify('a---b'), 'a-b');
  assert.equal(slugify(''), '');
  assert.equal(slugify('---'), '');
});
