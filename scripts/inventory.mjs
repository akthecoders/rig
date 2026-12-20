// Offline. Run after npm ci and npm run bundle. --check never writes output.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, renameSync, writeFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const check = process.argv[2] === '--check';
if (process.argv.length !== (check ? 3 : 2)) throw Error('Usage: node scripts/inventory.mjs [--check]');
const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const file = path => {
  const bytes = readFileSync(path);
  return {path, bytes: bytes.length, sha256: sha256(bytes)};
};
function requireMatch(condition, message) {
  if (!condition) throw Error(message);
}

function inventoryLock(dir) {
  const lockPath = dir + 'package-lock.json', manifest = json(dir + 'package.json');
  const {lockfileVersion, packages} = json(lockPath);
  requireMatch(lockfileVersion === 3, 'Review the lockfile format in ' + lockPath);
  for (const key of ['name', 'version', 'dependencies', 'optionalDependencies', 'devDependencies']) {
    requireMatch(isDeepStrictEqual(manifest[key], packages[''][key]), 'Manifest mismatch in ' + lockPath + ' ' + key);
  }
  const direct = Object.keys({...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies});
  delete packages[''];
  const entries = Object.entries(packages);
  for (const [path, pkg] of entries) {
    requireMatch(/^node_modules\/(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(path) &&
      pkg.license && pkg.version && pkg.integrity && pkg.resolved?.startsWith('https://registry.npmjs.org/'),
    'Review nested, non-registry or incomplete entry ' + path + ' in ' + lockPath);
  }
  for (const name of direct) requireMatch(packages['node_modules/' + name], 'Missing locked dependency ' + name);
  const dev = entries.filter(([, p]) => p.dev).length;
  return {packages, direct, summary: {...file(lockPath), total: entries.length,
    runtime: entries.length - dev, dev, optional: entries.filter(([, p]) => p.optional).length}};
}
const app = inventoryLock(''), server = inventoryLock('server/');
for (const [path, pkg] of Object.entries(server.packages)) {
  // The server image has its own install. Only borrow notices for identical tarballs.
  const local = app.packages[path];
  requireMatch(local && ['version', 'license', 'integrity'].every(k => local[k] === pkg[k]),
    'Server dependency needs an independent notice review for ' + path);
}

// Only esbuild is platform-specific in these locks. Keep the Mac selection stable
// on other builders, while checking the actual installed binary package on each.
const target = {os: 'darwin', cpu: 'arm64'};
const selects = (p, os, cpu) => (!p.os || p.os.includes(os)) && (!p.cpu || p.cpu.includes(cpu));
const packages = [];
let skipped = 0;
for (const path of Object.keys(app.packages).sort()) {
  const name = path.slice('node_modules/'.length), p = app.packages[path], s = server.packages[path];
  if (p.os || p.cpu) {
    requireMatch(name.startsWith('@esbuild/') && p.optional && p.dev && p.license === 'MIT' &&
      p.version === app.packages['node_modules/esbuild'].version && p.os.length === 1 && p.cpu.length === 1,
    'Review platform package ' + name);
  }
  if (!selects(p, process.platform, process.arch)) {
    requireMatch(!existsSync(path), 'Unexpected foreign-platform install at ' + path);
    skipped++;
  } else {
    const installed = json(path + '/package.json');
    requireMatch(installed.name === name && installed.version === p.version && installed.license === p.license,
      'Installed package differs from lock at ' + path);
  }
  packages.push({name, version: p.version, declaredLicense: p.license, resolved: p.resolved, integrity: p.integrity,
    scope: p.dev ? 'dev' : 'runtime', direct: app.direct.includes(name), optional: !!p.optional,
    os: p.os, cpu: p.cpu, macInstall: selects(p, target.os, target.cpu) ? 'included' : 'skipped-platform',
    server: s && {scope: s.dev ? 'dev' : 'runtime', direct: server.direct.includes(name), optional: !!s.optional},
    dependencies: p.dependencies, optionalDependencies: p.optionalDependencies,
    peerDependencies: p.peerDependencies, peerDependenciesMeta: p.peerDependenciesMeta,
    notices: []});
}

async function editorInventory() {
  // Mirror ui/documents/bundle.mjs, but derive attribution from bytes actually
  // retained by the linker. Byte comparison catches a stale or different bundle.
  requireMatch(!process.env.ESBUILD_BINARY_PATH, 'Use the locked esbuild installation.');
  const {build, version} = await import('esbuild');
  const dir = 'mac/Sources/HarnessMac/Resources/Review/', outfile = dir + 'review.js';
  const result = await build({entryPoints: ['ui/documents/review.js'], bundle: true, format: 'iife',
    target: 'safari17', platform: 'browser', legalComments: 'inline', minify: true,
    outfile, write: false, metafile: true});
  const resources = ['index.html', 'review.css', 'review.js'];
  requireMatch(isDeepStrictEqual(readdirSync(dir).sort(), resources), 'Review new Mac editor assets or fonts.');
  requireMatch(!/@font-face|@import|url\s*\(/i.test(read(dir + 'review.css')), 'Review CSS asset dependencies.');
  const linked = [...read(dir + 'index.html').matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]).sort();
  requireMatch(isDeepStrictEqual(linked, ['review.css', 'review.js']), 'Review new HTML resource links.');
  const output = result.metafile.outputs[outfile];
  requireMatch(result.outputFiles.length === 1 && output.imports.length === 0, 'Review external editor resources.');
  for (const name of resources) {
    const built = name === 'review.js' ? result.outputFiles[0].contents : readFileSync('ui/documents/' + name);
    requireMatch(readFileSync(dir + name).equals(built), 'Stale Mac editor resource ' + name + '. Run npm run bundle.');
  }
  const inputs = Object.keys(output.inputs).sort().map(path => {
    const {bytesInOutput} = output.inputs[path];
    const pkg = packages.find(p => path.startsWith('node_modules/' + p.name + '/'));
    requireMatch(pkg || path === 'ui/documents/review.js', 'Unattributed editor input ' + path);
    if (pkg) pkg.editorBytes = (pkg.editorBytes ?? 0) + bytesInOutput;
    return {...file(path), bytesInOutput, package: pkg?.name};
  });
  return {tool: 'esbuild@' + version, transformation: 'bundled and minified for Safari 17, inline legal comments',
    resources: resources.map(name => file(dir + name)), fonts: 'system fonts only', inputs};
}
const editor = await editorInventory();

// Retain complete publisher notices, including README grants and file-specific
// terms. Identical texts are printed once with every applicable source listed.
const groups = new Map();
const legalHeaders = /\/\*\*?[\s*]*@license[\s\S]*?\*\//g;
const normalize = body => body.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd();
function notice(pkg, source, body = read(source)) {
  const text = normalize(body);
  requireMatch(text.length > 30, 'Review incomplete notice in ' + source);
  const hash = sha256(text);
  if (!groups.has(hash)) groups.set(hash, {text, references: []});
  groups.get(hash).references.push(pkg.name + '@' + pkg.version + ' — ' + source);
  pkg.notices.push({source, sha256: hash});
}
const companion = {'@ai-sdk/provider-utils': 'ai/LICENSE', '@lit-labs/ssr-dom-shim': 'lit/LICENSE'};
for (const pkg of packages) {
  if (pkg.macInstall === 'skipped-platform') continue;
  const {name} = pkg, dir = 'node_modules/' + name + '/';
  if (name.startsWith('@esbuild/')) {
    notice(pkg, 'node_modules/esbuild/LICENSE.md');
  } else if (Object.hasOwn(companion, name)) {
    const other = 'node_modules/' + companion[name];
    const sibling = json(other.slice(0, other.lastIndexOf('/')) + '/package.json');
    const current = json(dir + 'package.json');
    requireMatch(sibling.license === current.license && sibling.repository.url === current.repository.url,
      'Review companion license for ' + name);
    notice(pkg, other);
  } else if (name === 'pg-types' || name === 'pgpass') {
    const path = dir + 'README.md', grant = read(path).split(/^## license\s*$/im)[1];
    requireMatch(grant?.includes('Permission is hereby granted'), 'Review ' + path);
    notice(pkg, path, grant.trim());
  } else {
    const files = readdirSync(dir).sort().filter(path => /^(licen[cs]e|notice|thirdpartynoticetext|copying|copyright|patents)(\.|$)/i.test(path));
    requireMatch(files.some(path => /^(licen[cs]e|copying)/i.test(path)), 'Missing license for ' + name);
    for (const path of files) notice(pkg, dir + path);
  }
  if (name === '@ai-sdk/provider-utils') notice(pkg, dir + 'src/to-json-schema/zod3-to-json-schema/LICENSE');
  const headers = {
    'ai': ['src/util/deep-partial.ts', 'src/util/value-of.ts'],
    '@ai-sdk/provider-utils': ['src/secure-json-parse.ts'],
    'pg-connection-string': ['index.js'],
    'split2': ['index.js']
  };
  for (const path of headers[name] ?? []) {
    const header = read(dir + path).match(/(?:^\/\/[^\n]*\n)+|^\/\*[\s\S]*?\*\//m)?.[0];
    requireMatch(header?.includes('Copyright'), 'Review file header in ' + dir + path);
    notice(pkg, dir + path, header);
  }
  if (name === '@lit-labs/ssr-dom-shim' || pkg.editorBytes > 0 && pkg.declaredLicense === 'BSD-3-Clause') {
    const sources = name === '@lit-labs/ssr-dom-shim'
      ? readdirSync(dir, {recursive: true}).filter(p => p.endsWith('.js')).sort().map(p => dir + p)
      : editor.inputs.filter(i => i.package === name).map(i => i.path);
    for (const source of sources) {
      for (const [header] of read(source).matchAll(legalHeaders)) notice(pkg, source, header);
    }
  }
}
for (const [header] of read('mac/Sources/HarnessMac/Resources/Review/review.js').matchAll(legalHeaders)) {
  requireMatch(groups.has(sha256(normalize(header))), 'Review unmatched inline legal notice in bundle.');
}

const bundled = packages.filter(p => p.editorBytes > 0);
const notices = [
  'Rig | Third-party npm notices',
  'Generated offline by node scripts/inventory.mjs. See dependency-inventory.json for scope and digests.',
  'These notices cover direct and transitive dependencies for the Mac development install and the server lock.',
  'The editor bundle contains code from the following packages after bundling and minification.',
  ...bundled.map(p => '  ' + p.name + '@' + p.version + '  ' + p.declaredLicense),
  'The lit entry module reexports the components above. Its own contribution is zero bytes.',
  '',
  'Package notices follow. Shared texts list all applicable sources. File-specific notices are included.',
  'For packages without a root license file, the source identifies the README or companion project license.',
  'The MCP packages include transitional terms. Refer to their complete notices below.',
  ...[...groups.values()].map(({text, references}) => '\n' + '='.repeat(76) + '\n' + references.join('\n') + '\n\n' + text),
  ''
].join('\n');
const report = {format: 1, target, locks: [app.summary, server.summary],
  scope: 'Both npm locks with a full Mac arm64 install and checked-in WebKit resources. Server notices reuse identical locked npm tarballs.',
  limitations: [
    'Package integrity values come from npm locks. Verification covers installed metadata and notice texts. Full extracted trees are outside scope.',
    'Foreign-platform optional binaries use lock metadata only. Optional peers absent from both locks are not shipped dependencies.',
    'Companion notices for @ai-sdk/provider-utils, @lit-labs/ssr-dom-shim and @esbuild require redistribution review.',
    'Excludes OS and image layers, platform frameworks, Node, browser, Swift toolchain, standalone executables and documentation previews.',
    'No packaged release was inspected. Include the relevant notices with any distributed artifacts and review their actual contents.'
  ],
  notices: {path: 'THIRD_PARTY_NOTICES.txt', sha256: sha256(notices)}, editor, packages};

for (const [path, text] of [[report.notices.path, notices], ['dependency-inventory.json', JSON.stringify(report, null, 2) + '\n']]) {
  if (check) requireMatch(existsSync(path) && read(path) === text, 'Missing or stale ' + path + '. Run node scripts/inventory.mjs.');
  else {
    const tmp = path + '.' + process.pid;
    writeFileSync(tmp, text, {flag: 'wx'});
    renameSync(tmp, path);
  }
}
console.log(check ? 'Verified' : 'Generated', packages.length, 'locked packages,', server.summary.total,
  'also in server lock,', skipped, 'platform skips on', process.platform, process.arch, 'and', bundled.length, 'editor contributors.');
