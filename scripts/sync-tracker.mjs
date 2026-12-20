import { readFileSync, writeFileSync, lstatSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const path = join(root, 'Rig.html')
assert.ok(lstatSync(path).isFile())
const html = readFileSync(path, 'utf8')
const marker = /(<script type="application\/json" id="sources">)([\s\S]*?)(<\/script>)/
const [, start, raw, end] = html.match(marker)
const docs = JSON.parse(raw)
for (const name of Object.keys(docs)) {
  if (!/^(?:(?:docs\/(?:[\w-]+\/)*)?[\w.-]+\.md|docs\/examples\/(?:media|work)-scenario\.json)$/.test(name)) {
    throw Error('Review source path ' + name)
  }
  const source = join(root, name)
  assert.equal(realpathSync(source), source)
  docs[name] = readFileSync(source, 'utf8')
}
const payload = JSON.stringify(docs).replaceAll('<', '\\u003c')
const record = docs['docs/ACCEPTANCE.md']
const workflows = Array.from(record.matchAll(/^\| V(\d\d) \| (Pass|Partial|Fail|Blocked|Untested) \| (.*) \|$/gm),
  ([, id, state, evidence], i) => {
    assert.equal(Number(id), i + 1)
    return [state, evidence]
  })
assert.equal(workflows.length, 12)
const progress = JSON.parse(html.match(/^const implementation=(\{.+\})$/m)[1])
const items = Object.values(progress)
assert.equal(items.length, 31)
assert.ok(items.every(([status, note]) => status && note.trim()))
const summary = items.filter(([state]) => state === 'Done').length + ' of 31'
assert.ok(record.includes(summary), 'Review the acceptance rollup for ' + summary)
const next = html.replace(/^const workflows=\[.+\]$/m, () => 'const workflows=' + JSON.stringify(workflows).replaceAll('<', '\\u003c'))
  .replace(marker, () => start + payload + end)
assert.deepEqual(JSON.parse(next.match(/^const workflows=(\[.+\])$/m)[1]), workflows)
if (process.argv[2] === '--check') {
  if (next !== html) throw Error('Offline tracker is stale. Run npm run tracker:sync.')
} else {
  assert.equal(process.argv.length, 2)
  if (next !== html) writeFileSync(path, next)
}
console.log('Verified', Object.keys(docs).length, 'offline sources,', workflows.length, 'workflow verdicts and', summary, 'items done.')
