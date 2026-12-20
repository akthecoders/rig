import {test} from 'node:test';
import assert from 'node:assert/strict';
import './select.mjs';

test('a pinned task remains even if it shares a title with a cleared task', () => {
  const items = [{id:1, title:'Read', list:'home', done:true, pinned:true},
                 {id:2, title:'Read', list:'home', done:true}];
  const kept = clearList(items, 'home');
  assert.deepEqual(kept, [items[0]]);
  assert.equal(clearCount(items, 'home'), items.length - kept.length);
});
test('the count agrees with the resulting list for every state combination', () => {
  for (let mask = 0; mask < 256; ++mask) {
    const tasks = Array.from({length:4}, (_, i) => ({
      id:i, list:i % 2 ? 'work' : 'home', done:!!(mask & 1<<i), pinned:!!(mask & 16<<i)
    }));
    const kept = clearList(tasks, 'work');
    assert.equal(clearCount(tasks, 'work'), tasks.length - kept.length);
    assert.deepEqual(clearList(kept, 'work'), kept);
  }
});
