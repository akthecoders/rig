// Disposable offline packaging check. Requires the locked dependencies already
// installed. The host provides Node and a POSIX shell. Nothing is distributed.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
  readdirSync, realpathSync, rmSync} from 'node:fs';
import {dirname, join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const scratch = mkdtempSync(join(realpathSync('/tmp'), 'rig-package-'));
const stage = join(scratch, 'runtime'), home = join(scratch, 'profile'), cwd = join(scratch, 'unrelated');
const read = name => readFileSync(join(stage, name));
const json = name => JSON.parse(read(name));
const digest = name => createHash('sha256').update(read(name)).digest('hex');

function copy(name, target = name) {
  const origin = join(root, name);
  assert.ok(origin.startsWith(root + sep) && realpathSync(origin) === origin, 'Unsafe input ' + name);
  cpSync(origin, join(stage, target), {
    recursive: true, force: false, errorOnExist: true,
    filter(path) {
      const file = lstatSync(path);
      const local = relative(root, path);
      assert.ok(file.isFile() || file.isDirectory(), 'Refusing links or special files in ' + name);
      assert.doesNotMatch(local, /(^|\/)\.(?:git|env|npmrc|netrc|ssh|aws)(?:$|[/.])/);
      if (name === 'src' && local !== 'src/folder-helper.c') assert.match(local, file.isDirectory() ? /^src(?:\/[\w-]+)*$/ : /^src\/(?:[\w-]+\/)*[\w-]+\.(?:ts|mjs)$/);
      if (name.startsWith('node_modules/')) assert.ok(!relative(origin, path).split(sep).includes('node_modules'), 'Unexpected nested install');
      return true;
    }
  });
}

function stageRuntime() {
  for (const name of ['rig', 'package.json', 'package-lock.json', 'dependency-inventory.json',
    'THIRD_PARTY_NOTICES.txt', 'install', 'Install.command', 'Makefile', 'ui/workspace',
    'run-mac', 'mac/Package.swift', 'mac/VoiceUsage.plist', 'mac/Sources', 'mac/Tests',
    'scripts/incident-envelope.ts', 'scripts/producer-result.ts', 'scripts/rollout-observation.ts',
    'scripts/mcp-gateway.ts', 'scripts/provider-relay.ts', 'scripts/private-pipe.ts',
    'fixtures/monitoring', 'scripts/walkthrough.ts', 'scripts/walkthrough-evidence.ts', 'scripts/walkthrough-terminal.ts',
    'scripts/setup.ts', 'scripts/node-runtime.sh', 'scripts/build-folder.mjs', 'scripts/web.ts', 'scripts/private-runtime.ts', 'scripts/voice.ts', 'scripts/voice-models.sh',
    'scripts/natural-voice.ts', 'scripts/kokoro.py', 'scripts/whisper-session.c', 'scripts/waymark.ts', 'fixtures/waymark',
    'docs/previews/voice-heart.wav', 'docs/previews/voice-michael.wav',
    'server/pattern-catalog.ts', 'fixtures/org/people.ts', 'fixtures/events.ts', 'docs/evidence', 'src', 'fixtures/mcp.ts', 'fixtures/lab/mcp.json', 'fixtures/lab/seeds.ts', 'fixtures/lab/services.ts',
    'docs/examples/media-scenario.json', 'docs/examples/work-scenario.json']) copy(name);
  const inventory = json('dependency-inventory.json'), lock = json('package-lock.json');
  const lockedApp = inventory.locks.find(entry => entry.path === 'package-lock.json');
  assert.equal(lockedApp.sha256, digest('package-lock.json'));
  assert.equal(inventory.notices.sha256, digest('THIRD_PARTY_NOTICES.txt'));
  assert.deepEqual(lock.packages[''].dependencies, json('package.json').dependencies);
  let count = 0;
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.dev) continue;
    assert.match(path, /^node_modules\/(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/);
    copy(path);
    const metadata = json(path + '/package.json');
    assert.equal(metadata.name, path.slice('node_modules/'.length));
    assert.equal(metadata.version, pkg.version);
    count++;
  }
  assert.equal(count, lockedApp.runtime);
  console.log('Copied and checked ' + count + ' runtime packages, lock and notices.');

  // Exercise the real launcher out of tree. Refuse any editor fallback to
  // SwiftPM debug files, including the source checkout's existing build.
  if (process.platform !== 'darwin') {
    console.log('Mac artifact check skipped on this platform.');
    return;
  }
  const run=(command,args)=>{
    const result=spawnSync(command,args,{cwd,encoding:'utf8',timeout:180000,
      env:{HOME:home,TMPDIR:scratch,PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/sbin:/sbin'}});
    assert.equal(result.status,0,result.error?.message||result.stderr);
    return result.stdout;
  };
  run(join(stage,'rig'),['mac','--build-only']);
  const app='mac/.build/Rig.app',binary=app+'/Contents/MacOS/HarnessMac';
  run('/usr/bin/codesign',['--verify','--strict',join(stage,app)]);
  assert.ok(lstatSync(join(stage,binary)).mode & 0o111);
  assert.ok(['cffaedfe','cafebabe','cafebabf'].includes(read(binary).subarray(0,4).toString('hex')));
  assert.match(run(join(stage,binary),['--check-resources']),/Rig app resources ready/);
  const resources=app+'/Contents/Resources/HarnessMac_HarnessMac.bundle/Contents/Resources/Review';
  assert.deepEqual(readdirSync(join(stage, resources)).sort(), ['index.html', 'review.css', 'review.js']);
  for (const file of ['index.html', 'review.css', 'review.js']) {
    const source = 'mac/Sources/HarnessMac/Resources/Review/' + file;
    assert.equal(digest(resources + '/' + file), inventory.editor.resources.find(r => r.path === source).sha256);
  }
  console.log('Built and verified staged Rig.app, microphone declaration and three editor assets.');
}

// Optional installed-client pass on an attended Mac. No system-wide input,
// microphone or external sites. Never connect to the owner's running instance.
async function clients(env){
  assert.equal(process.platform,'darwin');
  assert.equal(process.argv.length,3);
  assert.ok(process.env.RIG_PLAYWRIGHT?.startsWith('/'));
  const {chromium}=createRequire(realpathSync(process.env.RIG_PLAYWRIGHT))('playwright');
  const entry=join(stage,'inspect-clients.mjs');
  // Pass the real RPC bytes through unchanged. Record only the names of
  // successful startup reads. No paths, project data or keys in the log.
  writeFileSync(entry,`import {spawnSync} from 'node:child_process';
    import {appendFileSync,readFileSync} from 'node:fs';
    import {fileURLToPath} from 'node:url';
    const input=readFileSync(0);
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('./src/cli.ts',import.meta.url)),...process.argv.slice(2)],{input,timeout:5000,maxBuffer:2000000});
    if(result.status!==0)process.exit(1);
    if(process.argv[2]==='rpc'){
      const {operation}=JSON.parse(input),reply=JSON.parse(result.stdout);
      if(reply.ok&&['project.list','inbox.list'].includes(operation))
        appendFileSync(new URL('./native-reads',import.meta.url),operation+'\\n',{mode:0o600});
    }
    process.stdout.write(result.stdout);
  `,{flag:'wx',mode:0o600});
  const native=spawn(join(stage,'mac/.build/Rig.app/Contents/MacOS/HarnessMac'),['-ApplePersistenceIgnoreState','YES'],{
    cwd,env:{...env,HARNESS_NODE:process.execPath,HARNESS_CLI:entry},stdio:'ignore',timeout:18000,killSignal:'SIGKILL'});
  const exit=once(native,'exit');
  try{
    for(let i=0;i<110&&native.exitCode===null;i++){
      if(existsSync(join(stage,'native-reads'))&&read('native-reads').toString().includes('inbox.list'))break;
      await sleep(100);
    }
    assert.ok(existsSync(join(stage,'native-reads')));
    const names=read('native-reads').toString();
    assert.match(names,/project\.list\ninbox\.list/);
    assert.equal(native.exitCode,null);
    console.log('Staged Rig.app launched. Its project and inbox reads reached the staged daemon.');
  }finally{
    if(native.exitCode===null&&native.signalCode===null)native.kill('SIGTERM');
    await exit;
  }
  const bridge=spawn(process.execPath,['--input-type=module','-e',
    "import {startWeb} from './scripts/web.ts';const page=await startWeb({central:false,voice:false,port:0,stop:async()=>{}});"+
    "process.stdin.resume();process.stdin.on('end',async()=>{await page.close();process.exit()});console.log(page.link)"],
    {cwd:stage,env,stdio:['pipe','pipe','ignore'],timeout:30000,killSignal:'SIGKILL'});
  const done=once(bridge,'exit');
  let browser;
  try{
    const link=await Promise.race([once(bridge.stdout,'data').then(([b])=>b.toString().trim()),done.then(()=>assert.fail('Staged web startup failed'))]);
    assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/#key=[0-9a-f]{64}$/.test(link));
    browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const page=await browser.newPage({serviceWorkers:'block',permissions:[]});
    page.setDefaultTimeout(5500);
    await page.route('**/*',route=>new URL(route.request().url()).origin===new URL(link).origin?route.continue():route.abort());
    await page.goto(link);
    await page.locator('[data-act=settings]').first().waitFor();
    await page.keyboard.press('Control+Shift+L');
    const input=page.locator('#private-command');
    await input.fill('resume INC 42');await input.press('Enter');
    await page.locator('.uchart').waitFor();
    assert.equal(await page.locator('#studio').evaluate(el=>getComputedStyle(el).colorScheme),'dark');
    await page.keyboard.press('Control+Shift+L');
    await input.fill('read chart');await input.press('Enter');
    await page.locator('#sheet [role=status]').filter({hasText:'2400 milliseconds'}).waitFor();
    console.log('Packaged web client resumed the Studio incident in dark mode and read the rendered sample.');
  }catch{throw Error('Staged web client did not verify the incident read.')}
  finally{bridge.stdin.end();await browser?.close();await done}
}

let daemon, closed;
async function exercise() {
  // Block loading modules from the original checkout, global installs or any
  // enclosing node_modules even if the machine happens to have those packages.
  const guard = "import {registerHooks} from 'node:module'; import {fileURLToPath} from 'node:url';" +
    "registerHooks({resolve(id,ctx,next){const r=next(id,ctx);" +
    "if(!r.url.startsWith('node:') && !fileURLToPath(r.url).startsWith(" + JSON.stringify(stage + sep) +
    ")) throw Error('Dependency outside staged runtime');return r}});";
  const env = {HOME:home, HARNESS_HOME:home, TMPDIR:scratch, PATH:dirname(process.execPath) + ':/usr/bin:/bin',
    NO_COLOR:'1', NODE_OPTIONS:'--no-global-search-paths --import=data:text/javascript;base64,' + Buffer.from(guard).toString('base64')};
  const executable = join(stage, 'rig');
  // Exercise the same stdin path as an independent producer. No checkout,
  // profile data or worker authority goes into a portable comparison.
  const shared={deliveryId:'10000000-0000-4000-8000-000000000001',revision:'1',
    manifestDigest:'a'.repeat(64),bundleDigest:'b'.repeat(64)};
  const attempt={attemptId:'20000000-0000-4000-8000-000000000002',epoch:1,requestedAt:200};
  const checks=['baseline','candidate','withheld'].map(stage=>({
    stage,checkId:stage==='withheld'?'negative-case':'unit',contentDigest:(stage==='baseline'?'c':'d').repeat(64)}));
  const producerPacket={...shared,schemaVersion:2,packetDigest:'e'.repeat(64),createdAt:100,toolchain:'node',checks};
  const reports=checks.map(({stage,checkId,contentDigest},index)=>({
    ...shared,schemaVersion:1,kind:'delivery-checks',stage,contentDigest,observer:'offline',
    checks:[{checkId,checkDigest:(index===2?'8':'9').repeat(64),receiptId:'fixture-'+index,observedAt:210+index,
      outcome:index===0?'failed':'passed'}]}));
  const produce=records=>spawnSync(executable,['producer-result'],{env,cwd,timeout:10000,encoding:'utf8',
    input:JSON.stringify({schemaVersion:2,producerPacket,attempt,completedAt:220,reports:records})});
  const first=produce(reports),reordered=produce(reports.toReversed()),incomplete=produce(reports.slice(1));
  assert.equal(first.status,0,first.error?.message||first.stderr);
  assert.equal(reordered.status,0,reordered.error?.message||reordered.stderr);
  assert.equal(first.stdout,reordered.stdout);
  const {resultDigest,...receipt}=JSON.parse(first.stdout);
  assert.deepEqual(receipt,{schemaVersion:2,kind:'delivery-supplied-result',packetDigest:producerPacket.packetDigest,
    attemptId:attempt.attemptId,epoch:1});
  assert.match(resultDigest,/^[a-f0-9]{64}$/);
  assert.equal(incomplete.status,1);
  assert.equal(incomplete.stdout,'');
  assert.match(incomplete.stderr,/Cannot compare supplied results/);
  console.log('Packaged producer compared a complete v2 packet in both orders and refused missing evidence.');
  const converted=spawnSync(executable,['incident-envelope'],{env,cwd,timeout:10000,input:read('fixtures/monitoring/relay.json')});
  assert.equal(converted.status,0);
  const event=JSON.parse(converted.stdout);
  assert.equal(event.source,'urn:rig:alertmanager:relay-pager');
  assert.match(event.data.inputs[1].text,/2400 milliseconds/);
  assert.doesNotMatch(converted.stdout.toString(),/private annotation|webhook-worker/);
  console.log('Packaged monitoring import selected a fictional metric and omitted source labels.');
  for (const name of ['install','Install.command','rig']) assert.ok(lstatSync(join(stage,name)).mode & 0o100);
  const check=spawnSync(executable,['start','--local','--no-open','--no-voice','--check'],{
    env:{...env,HOME:home,HARNESS_HOME:join(home,'bootstrap'),npm_config_offline:'true'},
    cwd,encoding:'utf8',timeout:15000});
  assert.equal(check.status,0,check.error?.message||check.stderr);
  assert.match(check.stdout,/Ready\. Local workspace/);
  console.log('Packaged installer opened and closed a private local profile.');
  daemon = spawn(executable, ['daemon'], {env, cwd, stdio:['ignore','pipe','pipe']});
  closed = new Promise(resolve => daemon.once('close', resolve));
  daemon.stderr.setEncoding('utf8').on('data', chunk => process.stderr.write(chunk));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Timed out waiting for packaged daemon')), 10000);
    daemon.once('error', reject);
    daemon.once('close', () => {clearTimeout(timer); reject(Error('Daemon stopped during startup'));});
    daemon.stdout.once('data', () => {clearTimeout(timer); resolve();});
  });
  assert.ok(lstatSync(join(home, 'local.sock')).isSocket());
  const input = ['/lab','/open 1','/read','/try exponential 2','/design','/confirm','/docs',
    '/sources work ci','/refresh','/reviewed','/ask What am I working on?',
    '/do resume INC 42','/do list tabs','/do enter focus mode','/do go to signals','/do read chart','/do exit focus mode',
    '/do go to activity','/do go to sources','/quit',''].join('\n');
  const result = spawnSync(executable, ['studio'], {env, cwd, input, encoding:'utf8', timeout:20000, killSignal:'SIGKILL'});
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.doesNotMatch(result.stdout, /^  !|Unknown command/m);
  for (const expected of ['DEV-284', '6s waiting / 10s budget', 'RFC-12 · Webhook delivery guarantees v1',
    'PR-71 on rev-B missing integration.', 'Consulted North fixture', 'Missing checks', 'You’re working on Retry failed webhooks',
    'Focus on','Focus off','Fictional p95 latency','2400 milliseconds','Activity · Delivery latency spike','Source snapshots · Delivery latency spike']) assert.ok(result.stdout.includes(expected), expected);
  assert.equal(result.stdout.split('/reviewed to mark seen').length, 2);
  assert.deepEqual(readdirSync(cwd), []);
  console.log('Packaged daemon and Studio passed Relay, RFC creation, CI lookup, acknowledgement, Focus and chart narration.');
  if(process.argv[2]==='--clients')await clients(env);
}

try {
  for (const path of [stage, home, cwd]) mkdirSync(path, {mode:0o700});
  stageRuntime();
  await exercise();
} finally {
  if (daemon?.pid && daemon.exitCode === null && daemon.signalCode === null) {
    daemon.kill('SIGTERM');
    const timer = setTimeout(() => daemon.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(timer);
  }
  rmSync(scratch, {recursive:true, force:true});
}
