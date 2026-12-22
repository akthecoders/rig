// Offline rehearsal for one synthetic organization. Keep this witness and the
// inert ledger outside the simulated service failure. No endpoint or cutover.
import {binding, bytesDigest, digest, fields, fixtureIdentity, object, requireThat, validId, type Identity} from './team-access.ts';
import {grantFingerprints, rosterFingerprints} from './recovery-authority.ts';
import type {FixtureLedger,Interruption} from './ledger.ts';
import {reconcileRestored} from './team-runs.ts';
import {bump, type State, type Store} from './team-state.ts';
import {sweepIntake} from './team-intake.ts';
import {privatePaths, publishArtifact, readArtifact, type RecoveryPaths} from './recovery-files.ts';
import {provisioned} from './failover-authority.ts';

const interval = 300_000;
type Snapshot = {at:number; watermark:number; state:State};

export function recoverySnapshotAge(at:number,now:number,maxLossMs:number){
  requireThat(Number.isSafeInteger(maxLossMs)&&maxLossMs>=0&&maxLossMs<=interval&&
    Number.isSafeInteger(now)&&Number.isSafeInteger(at)&&at>=0&&now>=at&&now-at<=maxLossMs,
    'INVALID_SNAPSHOT',409);
  return now-at;
}

// The independent projection retains revocations, project lifecycle and
// registration fences. Ordinary label text and proposal bytes stay out of it.
function projectHistory(s:State, actors:Identity[], ledger:FixtureLedger, prior:string[]) {
  const roster = actors.map(a => {
    fields(a,['orgId','principalId','deviceId','active','expiresAt','credentialVersion','visibilityVersion',
      'policyVersion','roles','teams','serviceKind','canCreateProject','grants']);
    requireThat(a.orgId === s.orgId && validId(a.deviceId) && validId(a.principalId), 'UNKNOWN_AUTHORITY');
    return structuredClone({...a,grants:[]}) as Identity;
  });
  requireThat(new Set(roster.map(binding)).size === roster.length, 'UNKNOWN_AUTHORITY');
  // A grant withdrawn entirely from the latest roster must not revive on a
  // later restart. Only its opaque identity is needed to prevent that replay.
  const retired=[...new Set([...prior,...grantFingerprints(s.orgId,actors)])].sort();
  requireThat(retired.length<=65536,'INCOMPLETE_HISTORY',409);
  return {
    actors: roster, retired, stateDigest:digest(s),
    boards:Object.entries(s.boards??{}).map(([projectId,board])=>({projectId,hash:digest(board),
      withdrawn:structuredClone(board.withdrawn),revision:board.revision})),
    head: ledger.head(s.orgId),
    lifecycle: Object.values(s.projects).map(({projectId, state, revision, admin, offline}) =>
      ({projectId, state, revision, admin, offline})),
    fences: Object.entries(s.receipts).filter(([id, r]) => id.startsWith('e:') && r.value.status === 'fenced')
      .map(([key, value]) => ({key, receipt: structuredClone(value)})),
    labels: s.events.filter(e => e.type === 'project.labelUpdated').map(e => {
      const receipt = s.receipts['e:' + e.eventId];
      requireThat(receipt?.value.status === 'accepted', 'INCOMPLETE_METADATA');
      return {eventId: String(e.eventId), projectId: receipt.projectId, acceptedAt: receipt.at};
    }),
    actions: Object.values(s.actions).map(a => ({id:a.item.actionId, hash:digest(a.item)}))
  };
}
type History = ReturnType<typeof projectHistory>;

// The operator retains this position separately from the two artifacts.
// A journal head alone cannot identify a newer offboarding or withdrawal.
function position(orgId:string,incarnation:string,sequence:number,witnessDigest:string,backupDigest:string,latest:History){
  const {head,stateDigest,actors,retired,boards,lifecycle}=latest;
  const revocationDigest=digest(['fixture.revocations.v1',orgId,incarnation,actors,retired,lifecycle,boards]);
  return {version:1 as const,orgId,incarnation,sequence,head,stateDigest,witnessDigest,backupDigest,revocationDigest};
}
export type RecoveryPosition=ReturnType<typeof position>;

function resetRoster(actors:Identity[],now:number):Identity[]{
  // Seal the same disabled devices as a fresh startup. A device may have
  // expired since the witness, even if the replacement clock later lags.
  return actors.map(a=>fixtureIdentity({...a,credentialVersion:bump(a.credentialVersion),
    visibilityVersion:bump(a.visibilityVersion),grants:[]},now));
}

export function serviceRehearsal(org:string, ledger:FixtureLedger, clock:()=>number, paths?:RecoveryPaths,
  prior?:RecoveryPosition) {
  const epoch = ledger.epoch(org);
  let backupHash = '', historyHash = '', stopped = false;
  const files = paths && privatePaths(paths);
  let backupDigest:string|undefined, witnessDigest:string|undefined;
  let sequence = 0, mutationPending = false;
  let latest:History | undefined;
  // The fixture simulates a separate private replica. Keep the authoritative
  // board image out of the public history and replace it on every acknowledgement.
  let replica:State['boards'];
  if(prior!==undefined){
    requireThat(files&&prior.orgId===org&&prior.incarnation===epoch,'STALE_RECOVERY_WITNESS',409);
    const saved=readCold(org,files,prior.witnessDigest);
    requireThat(saved.epoch===epoch&&saved.history.head===ledger.head(org)&&
      digest(position(org,epoch,saved.sequence,prior.witnessDigest,saved.backupDigest,saved.history))===digest(prior),
      'STALE_RECOVERY_WITNESS',409);
    latest=saved.history;
    replica=saved.replica;
    backupDigest=saved.backupDigest;
    witnessDigest=prior.witnessDigest;
    backupHash=digest(saved.copy);
    historyHash=digest(latest);
    sequence=saved.sequence;
  }
  function publishWitness() {
    if (!files || !latest) return;
    // A publication failure invalidates this writer instance. Do not return
    // a stale pin as if the newly committed state had been acknowledged.
    try {
      witnessDigest = publishArtifact(files.witnessPath, {schemaVersion:2, kind:'fixture-recovery-witness',
        org, epoch, sequence:++sequence, phase:'committed', backupDigest:backupDigest ?? null, latest, replica}, witnessDigest);
    } catch (error) { stopped = true; witnessDigest = undefined; throw error; }
  }
  function checkOrigin(state:State,actors?:Identity[]) {
    requireThat(!stopped && state.orgId === org && state.incarnation === epoch &&
      ledger.checkAuthority(org,actors,state) === epoch, 'WRITER_FENCED', 409);
  }
  function assertWritable(state:State) {
    checkOrigin(state);
    requireThat(!mutationPending,'INCOMPLETE_HISTORY',409);
    // Never restamp or update an older row with a current time or journal
    // head, including in the in-memory rehearsal.
    if(latest)requireThat(latest.stateDigest===digest(state)&&latest.head===ledger.head(org),
      'STALE_RECOVERY_WITNESS',409);
  }
  return {
    assertWritable,
    // An issuer change or a new withdrawal cannot be undone by recovering
    // an earlier position, even if the interrupted SQL write rolled back.
    priorForReservation(state:State,actors:Identity[]){
      if(!latest||!witnessDigest||!backupDigest||latest.head!==ledger.head(org))return;
      const prior=position(org,epoch,sequence,witnessDigest,backupDigest,latest);
      const next=projectHistory(state,actors,ledger,latest.retired);
      if(position(org,epoch,sequence,witnessDigest,backupDigest,next).revocationDigest===prior.revocationDigest)
        return prior;
    },
    // In retained mode the independent ledger already fences the prior
    // witness. Keep the exact files until the database reply. The standalone
    // rehearsal still has to invalidate its only witness directly.
    beginMutation() {
      if (!files) return;
      requireThat(!stopped && !mutationPending && ledger.checkAuthority(org) === epoch, 'RECOVERY_REQUIRED', 409);
      try {
        const retained=ledger.servicePosition(org);
        if(retained)requireThat(retained.epoch===epoch&&'pending' in retained.value&&retained.value.pending,
          'MUTATION_FENCE_REQUIRED',409);
        else witnessDigest = publishArtifact(files.witnessPath, {schemaVersion:2, kind:'fixture-recovery-witness',
            org, epoch, sequence:++sequence, phase:'pending'}, witnessDigest);
        mutationPending = true;
      } catch (error) { stopped = true; witnessDigest = undefined; throw error; }
    },
    // The fixture store must call this before acknowledging each commit,
    // including access changes. Take independent copies while it is healthy.
    acknowledge(state:State, actors:Identity[]) {
      checkOrigin(state,actors);
      requireThat(!files || mutationPending || !backupDigest && !witnessDigest, 'MUTATION_FENCE_REQUIRED', 409);
      latest = projectHistory(state, actors, ledger,latest?.retired??[]);
      replica=structuredClone(state.boards??{});
      historyHash = digest(latest);
      publishWitness();
      mutationPending = false;
    },
    snapshot(state:State):Snapshot {
      assertWritable(state);
      const copy = {at:clock(), watermark:ledger.head(org), state:structuredClone(state)};
      if (files) {
        try {
          backupDigest = publishArtifact(files.backupPath, {schemaVersion:1, kind:'fixture-recovery-backup',
            org, epoch, copy}, backupDigest);
          publishWitness();
        } catch (error) { stopped = true; witnessDigest = undefined; throw error; }
      }
      backupHash = digest(copy);
      return copy;
    },
    currentWitnessDigest() {
      requireThat(files && !mutationPending && backupDigest && witnessDigest, 'INCOMPLETE_HISTORY', 409);
      return witnessDigest;
    },
    currentPosition():RecoveryPosition {
      requireThat(files && !mutationPending && backupDigest && witnessDigest && latest &&
        ledger.checkAuthority(org)===epoch && ledger.head(org)===latest.head,'INCOMPLETE_HISTORY',409);
      return position(org,epoch,sequence,witnessDigest,backupDigest,latest);
    },
    stop() {
      requireThat(!stopped && !mutationPending && latest && backupHash, 'INCOMPLETE_HISTORY', 409);
      stopped = true;
      return structuredClone(latest);
    },
    recover(copy:Snapshot, independent:History) {
      requireThat(stopped, 'RECOVERY_REQUIRED', 409);
      requireThat(backupHash === digest(copy), 'INVALID_SNAPSHOT', 409);
      requireThat(historyHash === digest(independent), 'INCOMPLETE_HISTORY', 409);
      if (files) {
        requireThat(!mutationPending && witnessDigest, 'INCOMPLETE_HISTORY', 409);
        return recoverColdRehearsal(org, ledger, clock, files, witnessDigest);
      }
      return recoverState(org, ledger, clock, epoch, copy, independent, replica,
        digest(['fixture-recovery.v2',org,epoch,backupHash,historyHash]));
    }
  };
}

// Pair one controlled organization's store with its independent witness.
// The store acquires the row and runs a synchronous transition before
// writing. A rejected transition can roll back without invalidating the
// previous pin. Once the transition is accepted the old pin is unusable,
// even when the UPDATE or COMMIT reply is lost.
export function witnessedStore(orgId:string,store:Store,actors:Identity[],witness:ReturnType<typeof serviceRehearsal>,
  retention?:{assertCurrent:(state:State)=>void;reserve:(prior?:RecoveryPosition)=>void;retain:(position:RecoveryPosition)=>void}):Store{
  let tail=Promise.resolve();
  const roster=()=>actors.filter(a=>a.orgId===orgId);
  function enqueue<T>(org:string,run:()=>Promise<{state:State;roster:Identity[];value:T}>){
    const result=tail.then(async()=>{
      requireThat(org===orgId,'WRITER_FENCED',409);
      const committed=await run();
      requireThat(digest(roster())===digest(committed.roster),'UNKNOWN_AUTHORITY',409);
      witness.acknowledge(committed.state,committed.roster);
      if(retention){
        witness.snapshot(committed.state);
        retention.retain(witness.currentPosition());
      }
      return committed.value;
    });
    tail=result.then(()=>{},()=>{});
    return result;
  }
  function capture<T>(s:State,epoch:string,transition:()=>T){
    requireThat(s.orgId===orgId&&s.incarnation===epoch,'WRITER_FENCED',409);
    retention?.assertCurrent(s);
    witness.assertWritable(s);
    const value=transition();
    retention?.reserve(witness.priorForReservation(s,roster()));
    witness.beginMutation();
    return {value,state:structuredClone(s),roster:structuredClone(roster())};
  }
  const {mutateTimed}=store;
  return {
    mutate:(org,epoch,write)=>enqueue(org,()=>store.mutate(org,epoch,state=>capture(state,epoch,()=>write(state)))),
    ...(mutateTimed?{mutateTimed:<T>(org:string,epoch:string,write:(s:State,now:number)=>T)=>
      enqueue(org,()=>mutateTimed(org,epoch,(state,now)=>capture(state,epoch,()=>write(state,now))))}:{})
  };
}

function recoverState(org:string, ledger:FixtureLedger, clock:()=>number, epoch:string, copy:Snapshot,
  independent:History, replica:State['boards'],witness:string,replacement?:Identity[]) {
  const now = clock(), age = recoverySnapshotAge(copy.at,now,interval);
  const actors=replacement??resetRoster(independent.actors,now);
  requireThat(epoch === ledger.checkAuthority(org,independent.actors,copy.state), 'RECOVERY_REQUIRED', 409);
  requireThat(independent.head === ledger.head(org) && independent.head >= copy.watermark, 'JOURNAL_GAP', 409);
  const s = structuredClone(copy.state);
  // No fallback to an older snapshot if the current image cannot be proved.
  s.boards={};
  for(const {projectId,hash} of independent.boards){
    const board=replica?.[projectId];
    requireThat(board&&digest(board)===hash,'INCOMPLETE_HISTORY',409);
    s.boards[projectId]=structuredClone(board);
  }
  const retained = new Set(s.events.map(e => e.eventId));
  const lost = independent.labels.filter(e => !retained.has(e.eventId));
  requireThat(lost.every(e => e.acceptedAt >= copy.at && e.acceptedAt <= now), 'INCOMPLETE_METADATA', 409);
  // This fixture does not reconstruct missing registrations or infer owners.
  requireThat(Object.keys(s.projects).length === independent.lifecycle.length, 'UNKNOWN_PROJECT', 409);
  const changed = new Set<string>();
  for (const p of independent.lifecycle) {
    const old = s.projects[p.projectId];
    requireThat(old && old.admin === p.admin && old.offline === p.offline &&
      BigInt(old.revision) <= BigInt(p.revision), 'UNKNOWN_PROJECT', 409);
    if (p.state !== 'active' || old.revision !== p.revision) {
      changed.add(p.projectId);
      // Never serve a superseded alias from the backup or a historical page.
      old.shareLabel = p.state === 'active' ? 'Label awaiting confirmation' : '';
      old.state = p.state;
      old.revision = p.revision;
    }
  }
  s.events = s.events.filter(e => !changed.has(String(e.projectId)));
  s.visibility = bump(s.visibility);
  // rotate() validates journal continuity and fences the old writer. Any
  // subsequent failure leaves both service incarnations unavailable.
  reconcileRestored(s, ledger, copy.watermark, now, {epoch, head:independent.head,
    priorRoster:rosterFingerprints(org,independent.actors),
    recovery:{version:1,witness,roster:rosterFingerprints(org,actors),retired:independent.retired}});
  sweepIntake(s,now,actors);
  for (const {id, hash} of independent.actions) {
    requireThat(s.actions[id] && digest(s.actions[id].item) === hash, 'UNKNOWN_INTENT', 409);
  }
  for (const action of Object.values(s.actions)) {
    const i = action.item;
    requireThat(i.orgId === org && s.projects[i.projectId] &&
      i.targetKey === 'fixture-origin/' + org + '/ledger/lab', 'UNMAPPED_TARGET', 409);
    if (action.state === 'needs_reconciliation') {
      requireThat(s.holds[i.targetKey], 'MISSING_HOLD', 409);
      ledger.fence(i); // Preserve existing positive proof or deny every late send.
    } else {
      requireThat(ledger.lookup(i)?.outcome === action.state, 'MISSING_PROOF', 409);
    }
  }
  for (const job of Object.values(s.jobs)) {
    delete job.proposal;
    delete job.approval;
    delete job.lease;
    delete job.staged;
    if (job.phase === 'queued') job.phase = 'cancelled';
  }
  // A subsequent witness must still be able to date retained labels. Keep
  // receipts only for unchanged, witnessed labels, never a lost update.
  for (const e of s.events) if(e.type==='project.labelUpdated'){
    const key='e:'+e.eventId,receipt=copy.state.receipts[key];
    requireThat(receipt?.value.status==='accepted'&&receipt.projectId===e.projectId&&receipt.value.eventId===e.eventId&&
      independent.labels.some(row=>row.eventId===e.eventId&&row.projectId===e.projectId&&row.acceptedAt===receipt.at),
      'INCOMPLETE_METADATA',409);
    s.receipts[key]=structuredClone(receipt);
  }
  for (const {key, receipt} of independent.fences) s.receipts[key] = structuredClone(receipt);
  ledger.checkAuthority(org,actors,s);
  return {state:s, actors, snapshotAgeMs:age, lostLabels:lost.length,
    oldestLostMs:lost.reduce((max, event) => Math.max(max, now - event.acceptedAt), 0)};
}

// Only a pin independently retained after the final acknowledged operation
// establishes currency. The backup and witness cannot attest to themselves.
function readCold(org:string,paths:RecoveryPaths,expectedWitnessDigest:string) {
  requireThat(validId(org) && typeof expectedWitnessDigest === 'string' &&
    /^[0-9a-f]{64}$/.test(expectedWitnessDigest), 'CURRENT_WITNESS_REQUIRED', 409);
  const files = privatePaths(paths);
  const bytes = readArtifact(files.witnessPath);
  requireThat(bytesDigest(bytes) === expectedWitnessDigest, 'STALE_RECOVERY_WITNESS', 409);
  const witness:unknown = JSON.parse(bytes.toString('utf8'));
  requireThat(object(witness) && witness.schemaVersion === 2 && witness.kind === 'fixture-recovery-witness' &&
    witness.phase === 'committed' && witness.org === org && validId(witness.epoch) && Number.isSafeInteger(witness.sequence) &&
    Number(witness.sequence)>0 && object(witness.latest) && Array.isArray(witness.latest.retired) &&
    object(witness.replica), 'INVALID_RECOVERY_WITNESS', 409);
  const backup = readArtifact(files.backupPath);
  requireThat(bytesDigest(backup) === witness.backupDigest, 'INVALID_SNAPSHOT', 409);
  const record:unknown = JSON.parse(backup.toString('utf8'));
  requireThat(object(record) && record.schemaVersion === 1 && record.kind === 'fixture-recovery-backup' &&
    record.org === org && record.epoch === witness.epoch && object(record.copy) && object(record.copy.state) &&
    record.copy.state.orgId === org && record.copy.state.incarnation === record.epoch, 'INVALID_SNAPSHOT', 409);
  const copy = record.copy as Snapshot;
  const history = witness.latest as History;
  return {epoch:witness.epoch,copy,history,replica:witness.replica as State['boards'],
    sequence:Number(witness.sequence),backupDigest:bytesDigest(backup)};
}

export function recoverColdRehearsal(org:string, ledger:FixtureLedger, clock:()=>number,
  paths:RecoveryPaths, expectedWitnessDigest:string) {
  const {epoch,copy,history,replica}=readCold(org,paths,expectedWitnessDigest);
  return recoverState(org,ledger,clock,epoch,copy,history,replica,expectedWitnessDigest);
}

// Local preflight has no database authority. During installation repeat
// these checks under the primary lock and journal transaction.
function pinned(ledger:FixtureLedger,paths:RecoveryPaths,expected:RecoveryPosition,now:number,maxLossMs:number,
  interruption?:Interruption){
  const {orgId,witnessDigest}=expected;
  const retained=ledger.servicePosition(orgId);
  const prior=interruption&&ledger.interruptedPosition(orgId);
  requireThat(prior?digest(prior.interruption)===digest(interruption)&&digest(prior.position)===digest(expected):
    !retained||retained.epoch===expected.incarnation&&digest(retained.value)===digest(expected),
    'STALE_RECOVERY_WITNESS',409);
  const {epoch,copy,history,replica,sequence,backupDigest}=readCold(orgId,paths,witnessDigest);
  requireThat(digest(position(orgId,epoch,sequence,witnessDigest,backupDigest,history))===digest(expected)&&
    ledger.checkAuthority(orgId)===epoch&&ledger.head(orgId)===history.head,
    'STALE_RECOVERY_WITNESS',409);
  recoverySnapshotAge(copy.at,now,maxLossMs);
  if(prior)requireThat(copy.at<=prior.interruption.reservedAt&&prior.interruption.reservedAt<=now&&copy.watermark===expected.head&&
    digest(copy.state)===expected.stateDigest,'STALE_RECOVERY_WITNESS',409);
  return {epoch,copy,history,replica};
}
export function inspectInterruptedWrite(ledger:FixtureLedger,paths:RecoveryPaths,installed:State,now:number){
  const {position,interruption}=ledger.interruptedPosition(installed.orgId);
  const {epoch}=pinned(ledger,paths,position,now,interval,interruption);
  requireThat(digest(installed)===position.stateDigest&&ledger.checkAuthority(installed.orgId,undefined,installed)===epoch,
    'STALE_RECOVERY_WITNESS',409);
  return {position,interruption};
}
function replacementRoster(history:History,actors:Identity[],now:number){
  // The issuer supplies a complete replacement roster. Bind the same
  // principals, devices, policy and memberships. Permit explicit
  // offboarding and independently advanced credential versions only.
  const prior=new Map(history.actors.map(a=>[binding(a),a]));
  for(const actor of actors){
    const old=prior.get(binding(actor));
    requireThat(old&&prior.delete(binding(actor))&&(!actor.active||old.active&&actor.expiresAt>now)&&
      BigInt(actor.credentialVersion)>BigInt(old.credentialVersion)&&
      BigInt(actor.visibilityVersion)>BigInt(old.visibilityVersion)&&actor.expiresAt<=old.expiresAt&&
      digest(actor)===digest({...old,active:actor.active,credentialVersion:actor.credentialVersion,
        visibilityVersion:actor.visibilityVersion,expiresAt:actor.expiresAt,grants:[]}), 'UNKNOWN_AUTHORITY',409);
  }
  requireThat(prior.size===0,'UNKNOWN_AUTHORITY',409);
}
export function reviewReplacement(ledger:FixtureLedger,paths:RecoveryPaths,expected:RecoveryPosition,
  actors:Identity[],now:number,maxLossMs:number,interruption?:Interruption){
  const {history}=pinned(ledger,paths,expected,now,maxLossMs,interruption);
  replacementRoster(history,actors,now);
}

// Caller owns the exclusive organization row lock. No older witness
// without a commitment to the live row can be used for a handoff.
export function recoverPinnedOrganization(ledger:FixtureLedger,paths:RecoveryPaths,expected:RecoveryPosition,
  installed:State,actors:Identity[],now:number,maxLossMs:number,approval:string,permit?:object,interruption?:Interruption){
  const {orgId}=expected;
  const {epoch,copy,history,replica}=pinned(ledger,paths,expected,now,maxLossMs,interruption);
  requireThat(ledger.checkAuthority(orgId,undefined,installed)===epoch&&digest(installed)===history.stateDigest,
    'STALE_RECOVERY_WITNESS',409);
  if(permit){
    requireThat(provisioned(permit,approval,actors),'UNKNOWN_AUTHORITY',409);
    replacementRoster(history,actors,now);
  }else{
    const identities=(roster:Identity[])=>digest(roster.map(digest).sort());
    requireThat(identities(actors)===identities(resetRoster(history.actors,now)), 'UNKNOWN_AUTHORITY',409);
  }
  return recoverState(orgId,ledger,()=>now,epoch,copy,history,replica,approval,actors);
}
