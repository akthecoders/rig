const seed = [
  {list:'work', title:'Review the notification settings', pinned:true, done:true},
  {list:'work', title:'Send the design walkthrough', done:true},
  {list:'work', title:'Check mobile reminders'},
  {list:'work', title:'Pair on the offline sync issue'},
  {list:'home', title:'Water the herbs', done:true},
  {list:'home', title:'Order coffee beans'}
];
const key = 'rig.example.todo.v1';
const find = id => document.getElementById(id);
let rows = structuredClone(seed), active = 'work', previous;
try {
  const saved = JSON.parse(localStorage.getItem(key));
  if (Array.isArray(saved) && saved.every(item => typeof item?.title === 'string' && ['work','home'].includes(item.list))) rows = saved;
} catch {}
function update(change) {
  previous = structuredClone(rows);
  change();
  save();
}
function save() {
  try { localStorage.setItem(key, JSON.stringify(rows)); }
  catch { find('status').textContent = 'Changes are available in this tab only.'; }
  draw();
}
function draw() {
  for (const id of ['work','home']) {
    find(id).setAttribute('aria-pressed', String(id === active));
    find(id+'Count').textContent = rows.filter(item => item.list === id).length;
  }
  const visible = rows.filter(item => item.list === active);
  find('title').textContent = active === 'work' ? 'Work' : 'Home';
  find('remaining').textContent = visible.filter(item => !item.done).length + ' to do';
  find('tasks').replaceChildren();
  for (const item of visible) {
    const row = find('row').content.cloneNode(true);
    const done = row.querySelector('input'), pin = row.querySelector('.pin'), remove = row.querySelector('.remove');
    row.querySelector('.name').textContent = item.title;
    done.checked = !!item.done;
    done.onchange = () => update(() => item.done = done.checked);
    pin.setAttribute('aria-pressed', String(!!item.pinned));
    pin.setAttribute('aria-label', (item.pinned?'Unpin ':'Pin ')+item.title);
    pin.onclick = () => update(() => item.pinned = !item.pinned);
    remove.setAttribute('aria-label', 'Remove '+item.title);
    remove.onclick = () => update(() => rows = rows.filter(other => other !== item));
    find('tasks').append(row);
  }
  if (!visible.length) find('tasks').textContent = 'This list is empty.';
  const count = clearCount(rows, active);
  find('clear').disabled = count === 0;
  find('clear').textContent = 'Clear completed ('+count+')';
  find('undo').disabled = !previous;
}
for (const id of ['work','home']) find(id).onclick = () => { active=id; draw(); };
find('new').onsubmit = event => {
  event.preventDefault();
  const input = find('input'), title = input.value.trim();
  if (title) update(() => rows.unshift({list:active,title}));
  input.value = '';
  input.focus();
};
find('clear').onclick = () => update(() => rows = clearList(rows,active));
find('undo').onclick = () => { if (previous) { rows=previous; previous=undefined; save(); } };
find('reset').onclick = () => update(() => rows = structuredClone(seed));
draw();
