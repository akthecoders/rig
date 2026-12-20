// Inspect a single exact Git snapshot without printing matches or private identities.
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'

const args = process.argv.slice(2)
const staged = args.length === 1 && args[0] === '--staged'
if (!staged && !(args.length === 2 && args[0] === '--commit' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(args[1]))) {
  throw Error('Usage: node scripts/check-publication.mjs --staged | --commit FULL_SHA')
}
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {maxBuffer: 64 << 20}).toString('utf8').trimEnd()
const tree = staged ? git('write-tree') : git('rev-parse', args[1] + '^{tree}')
const identities = staged
  ? ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map(key => git('var', key))
  : git('show', '-s', '--no-show-signature', '--format=%an <%ae>%n%cn <%ce>', args[1]).split('\n')
const issues = []
if (!staged && /^(gpgsig|mergetag) /m.test(git('cat-file','commit',args[1]).split('\n\n',1)[0])) {
  console.warn('Review the signature and any embedded identity separately.')
}
for (const id of identities) {
  const match = /^([^<]+) <(?:[0-9]+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com>(?: [0-9]+ [+-][0-9]{4})?$/.exec(id)
  if (!match || match[1].toLowerCase() !== match[2].toLowerCase()) issues.push('Use the public GitHub handle and its noreply address.')
}
if (identities.length !== 2) issues.push('Unexpected author metadata.')

// Approved screenshot and speech fixtures contain only the reviewed chunk types.
function media(bytes, png) {
  const start = png ? 8 : 12
  if (png ? bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a'
    : bytes.toString('ascii',0,4) !== 'RIFF' || bytes.toString('ascii',8,12) !== 'WAVE') return false
  const allowed = png ? ['IHDR','PLTE','IDAT','IEND','tRNS','sRGB','cICP','cHRM','gAMA'] : ['fmt ','data']
  const types = []
  for (let i = start; i < bytes.length;) {
    if (i + 8 > bytes.length) return false
    const name = png ? i + 4 : i
    const type = bytes.toString('latin1', name, name + 4)
    if (!allowed.includes(type)) return false
    types.push(type)
    const length = png ? bytes.readUInt32BE(i) : bytes.readUInt32LE(i + 4)
    i += length + (png ? 12 : 8 + length % 2)
    if (i > bytes.length) return false
  }
  return png ? types[0] === 'IHDR' && types.includes('IDAT') && types.at(-1) === 'IEND' : types.join() === 'fmt ,data'
}

const files = git('ls-tree','-rz',tree).split('\0').filter(Boolean)
const blobs = files.map(entry => {
  const row = /^(100644|100755) blob ([a-f0-9]+)\t([^\x00-\x1f]+)$/.exec(entry)
  if (!row) throw Error('Review non-file entries or unusual paths before publication.')
  return {hash:row[2],path:row[3]}
})
const batch = execFileSync('git',['--no-replace-objects','cat-file','--batch'],{
  input:blobs.map(row => row.hash + '\n').join(''), maxBuffer:64 << 20
})
const privateFile = /(?:^|\/)(?:\.env(?:\..*)?|\.envrc|\.npmrc|\.netrc|\.ssh|\.aws|\.rig(?:-.*)?|\.local-ai-harness|node_modules|\.build|build|id_(?:rsa|ed25519)|credentials\.json)(?:\/|$)|\.(?:db|sqlite.*|pem|key|p12|pfx|log|har|trace|bundle|gguf|safetensors|zip|tar|gz)$/i
const token = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:github_pat_|gh[pors]_|sk-)[a-z0-9_-]{30,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|https?:\/\/[^\s/@]+:[^\s/@]+@/i
const home = homedir()
const personalEmail = /[\w.+-]+@(?:gmail|hotmail|outlook|yahoo|icloud|protonmail)\.com\b/i
let offset = 0
for (const [index,{path,hash}] of blobs.entries()) {
  const fail = reason => issues.push('Entry ' + (index+1) + ' · ' + reason)
  const end = batch.indexOf(10,offset)
  const header = batch.toString('ascii',offset,end).split(' ')
  const size = Number(header[2])
  if (header[0] !== hash || header[1] !== 'blob' || !Number.isSafeInteger(size)) throw Error('Unexpected Git object.')
  const bytes = batch.subarray(end+1,end+1+size)
  offset = end+size+2
  if (batch[offset-1] !== 10) throw Error('Truncated Git batch.')
  if (privateFile.test(path) || personalEmail.test(path)) fail('sensitive path')
  if (/\.(png|wav)$/i.test(path)) {
    if (!path.startsWith('docs/previews/') || !media(bytes,path.endsWith('.png'))) fail('review media metadata')
    continue
  }
  if (bytes.includes(0)) { fail('unexpected binary'); continue }
  const text = new TextDecoder('utf8',{fatal:true}).decode(bytes)
  if ((home.length > 1 && text.includes(home + '/')) || /\/(?:private\/)?var\/folders\/[a-z0-9]{2}\//i.test(text)) fail('local path')
  // This negative test must keep rejecting URLs with synthetic user info.
  const scan = path === 'test/goal-integration.test.ts'
    ? text.replace('https://' + 'reader:secret@docs.example.invalid/', '') : text
  if (token.test(scan)) fail('possible credential')
  // Published copyright notices must retain their original attribution.
  if (path !== 'THIRD_PARTY_NOTICES.txt' && personalEmail.test(text)) fail('personal email')
}
if (offset !== batch.length || !blobs.length) throw Error('Unexpected Git batch length or empty tree.')
if (issues.length) {
  for (const reason of new Set(issues)) console.error(reason)
  console.error('Inspect entries locally in git ls-tree -r order. No matched values were printed.')
  process.exitCode = 1
} else {
  console.log('Checked ' + blobs.length + ' files and both Git identities. Tree ' + tree)
}
