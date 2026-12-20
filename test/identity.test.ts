import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {observe} from '../src/evidence.ts';
import {newRegistry, type Claim} from '../src/registry.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const action = 'read_git_revision';
type Target = ReturnType<ReturnType<typeof newRegistry>['evidenceTarget']>;
const read = ({p, action, gitHandle}: Target) => observe(p.root, action, gitHandle);

function checkout(root: string, value: string) {
  const git = join(root, '.git');
  mkdirSync(join(git, 'refs', 'heads'), {recursive: true});
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/topic\n');
  writeFileSync(join(git, 'refs', 'heads', 'topic'), value + '\n');
}

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rig-identity-')));
  const root = join(dir, 'checkout'), git = join(root, '.git');
  const db = newRegistry(':memory:');
  t.after(() => {
    try { db.close(); } finally { rmSync(dir, {recursive: true, force: true}); }
  });
  checkout(root, A);
  const {id} = db.add(root, 'Fictional project');
  const revision = () => db.get(id).revision;
  const grant = () => db.evidencePolicy(id, revision(), action, true);
  const target = () => db.evidenceTarget(id, action);
  return {dir, root, git, db, id, revision, grant, target};
}

for (const part of ['root', '.git']) {
  for (const timing of ['before', 'during']) {
    test('replacing ' + part + ' ' + timing + ' a pinned read blocks publication until relink and regrant', async t => {
      const {dir, root, git, db, id, revision, grant, target} = fixture(t);
      grant();
      const original = target();
      const captured = await read(original);
      assert.equal(captured.value, A);

      // Launch the read first in the second case. Its child inherits the pinned
      // directory descriptor. The rename happens before the parent handles I/O.
      const pending = timing === 'during' ? read(original) : undefined;
      renameSync(part === 'root' ? root : git, join(dir, 'retired'));
      checkout(root, B);
      if (!pending) await assert.rejects(read(original), /Evidence read failed/);
      const result = pending ? await pending : captured;
      assert.equal(result.value, A);
      assert.equal(db.list(root).suggestedId, null);
      assert.throws(grant, {status: 409});
      assert.throws(() => db.recordEvidence(id, original.p.revision, action, result),
        {status: 409, code: 'RELINK_REQUIRED'});
      assert.throws(target, {status: 403});
      assert.throws(grant, {status: 409});
      assert.deepEqual(db.knowledge(id), {claims: [], entries: []});

      assert.equal(db.relink(id, revision(), root).available, true);
      assert.throws(target, {status: 403});
      grant();
      assert.throws(() => db.recordEvidence(id, original.p.revision, action, result), {status: 409});
      const next = target();
      const saved = db.recordEvidence(id, next.p.revision, action, await read(next));
      assert.deepEqual(saved.entries.map(e => e.value), [B]);
      assert.equal(saved.claims[0].status, 'provisional');
    });
  }
}

test('a symlink to the original checkout cannot restore its grant', async t => {
  const {dir, root, target, grant, db, id} = fixture(t);
  grant();
  const pinned = target(), moved = join(dir, 'moved');
  renameSync(root, moved);
  symlinkSync(moved, root, 'dir');
  await assert.rejects(read(pinned), /folder changed/);
  assert.throws(target, {code: 'RELINK_REQUIRED'});
  assert.throws(grant, {status: 409});
  assert.deepEqual(db.knowledge(id).entries, []);
});

test('Git metadata links, linked worktrees and redirected refs never supply a revision', async t => {
  const {dir, git, target, grant, db, id} = fixture(t);
  const foreign = join(dir, 'foreign'), other = join(foreign, '.git');
  checkout(foreign, B);
  grant();
  for (const name of ['HEAD', 'refs', 'refs/heads/topic']) {
    const path = join(git, name), held = path + '.saved';
    renameSync(path, held);
    symlinkSync(join(other, name), path);
    await assert.rejects(read(target()), /Evidence read failed/);
    rmSync(path);
    renameSync(held, path);
  }
  renameSync(git, join(dir, 'original'));
  symlinkSync(other, git, 'dir');
  assert.throws(target, {code: 'RELINK_REQUIRED'});
  assert.throws(grant, {status: 409});
  rmSync(git);
  writeFileSync(git, 'gitdir: ' + other + '\n');
  db.relink(id, db.get(id).revision, db.get(id).root);
  assert.throws(grant, {status: 409});
  assert.throws(target, {status: 403});
  assert.deepEqual(db.knowledge(id).entries, []);
});

test('a returning revision and an unchanged revision after relink both need fresh approval', async t => {
  const {dir, git, db, id, grant, revision, target} = fixture(t);
  const capture = async (value: string) => {
    const pinned = target();
    const item = await read(pinned);
    assert.equal(item.value, value);
    const {claims} = db.recordEvidence(id, pinned.p.revision, action, item);
    const current = claims.find(c => c.field === 'git.revision' && c.value === value);
    assert.ok(current);
    return current;
  };
  const approve = (claim: Claim) => db.approve(id, revision(), claim.id, claim.version, 'approved');
  const branch = join(git, 'refs', 'heads', 'topic');
  grant();
  const first = await capture(A);
  approve(first);
  assert.equal((await capture(A)).status, 'verified');
  writeFileSync(branch, B);
  assert.equal((await capture(B)).status, 'provisional');
  assert.equal(db.knowledge(id).claims.find(c => c.value === A)?.decision?.stale, true);
  writeFileSync(branch, A);
  const returned = await capture(A);
  assert.notEqual(returned.version, first.version);
  assert.equal(returned.status, 'provisional');
  assert.equal(returned.decision, undefined);
  assert.throws(() => approve(first), /Stale review/);
  approve(returned);
  assert.equal((await capture(A)).status, 'verified');

  const next = join(dir, 'other-checkout');
  checkout(next, A);
  db.relink(id, revision(), next);
  assert.throws(target, {status: 403});
  assert.equal(db.knowledge(id).claims.some(c => c.status === 'verified'), false);
  assert.throws(() => approve(returned), /Stale review/);
  grant();
  const linked = await capture(A);
  assert.notEqual(linked.version, returned.version);
  assert.equal(linked.status, 'provisional');
  assert.equal(linked.decision, undefined);
  assert.throws(() => approve(returned), /Stale review/);
  approve(linked);
  assert.equal((await capture(A)).status, 'verified');
});

test('relative checkouts and blank or relative state paths are refused', t => {
  const {dir, db, id, revision} = fixture(t);
  assert.throws(() => db.add('.', 'Relative'), {status: 400});
  assert.throws(() => db.relink(id, revision(), 'checkout'), {status: 400});
  const config = fileURLToPath(new URL('../src/config.ts', import.meta.url));
  for (const path of ['', '  ', './relative']) {
    const child = spawnSync(process.execPath, [config], {
      cwd: dir, env: {HARNESS_HOME: path}, timeout: 5000, encoding: 'utf8'
    });
    assert.equal(child.status, 1);
    assert.match(child.stderr, /HARNESS_HOME must be an absolute path/);
  }
});
