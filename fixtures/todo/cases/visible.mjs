import {test} from 'node:test';
import assert from 'node:assert/strict';
import './select.mjs';

const rows = Object.freeze([
  {id:1, list:'work', done:true},
  {id:2, list:'home', done:true},
  {id:3, list:'work', done:false}
].map(Object.freeze));

test('clearing Work leaves completed Home tasks alone', () => {
  assert.deepEqual(clearList(rows, 'work').map(t => t.id), [2, 3]);
});
test('the action count describes only the selected list', () => {
  assert.equal(clearCount(rows, 'work'), 1);
  assert.equal(clearCount(rows, 'other'), 0);
});
test('clearing an empty list is safe', () => {
  assert.deepEqual(clearList([], 'work'), []);
});
