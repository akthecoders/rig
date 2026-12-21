// Offline rehearsal for one synthetic organization. Keep this witness and the
// inert ledger outside the simulated service failure. No endpoint or cutover.
import {binding, bytesDigest, digest, fields, object, requireThat, validId, type Identity} from './team-access.ts';
import {grantFingerprints, rosterFingerprints} from './recovery-authority.ts';
import type {FixtureLedger} from './ledger.ts';
import {reconcileRestored} from './team-runs.ts';
import {bump, type State} from './team-state.ts';
import {sweepIntake} from './team-intake.ts';
import {privatePaths, publishArtifact, readArtifact, type RecoveryPaths} from './recovery-files.ts';

const interval = 300_000;
type Snapshot = {at:number; watermark:number; state:State};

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
    actors: roster, retired,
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

export function serviceRehearsal(org:string, ledger:FixtureLedger, clock:()=>number, paths?:RecoveryPaths) {
  const epoch = ledger.epoch(org);
  let backupHash = '', historyHash = '', stopped = false;
  const files = paths && privatePaths(paths);
  let backupDigest:string|undefined, witnessDigest:string|undefined;
  let sequence = 0, mutationPending = false;
  let latest:History | undefined;
  // The fixture simulates a separate private replica. Keep the authoritative
  // board image out of the public history and replace it on every acknowledgement.
  let replica:State['boards'];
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
  return {
    // In disk mode the old pin must become unusable before the primary
    // transaction starts. An ambiguous COMMIT leaves the witness incomplete.
    beginMutation() {
      if (!files) return;
      requireThat(!stopped && !mutationPending && ledger.checkAuthority(org) === epoch, 'RECOVERY_REQUIRED', 409);
      try {
        witnessDigest = publishArtifact(files.witnessPath, {schemaVersion:2, kind:'fixture-recovery-witness',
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
      checkOrigin(state);
      requireThat(!mutationPending, 'INCOMPLETE_HISTORY', 409);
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

function recoverState(org:string, ledger:FixtureLedger, clock:()=>number, epoch:string, copy:Snapshot,
  independent:History, replica:State['boards'],witness:string) {
  const now = clock(), age = now - copy.at;
  requireThat(epoch === ledger.checkAuthority(org,independent.actors,copy.state), 'RECOVERY_REQUIRED', 409);
  requireThat(age >= 0 && age <= interval, 'INVALID_SNAPSHOT', 409);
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
  const actors = structuredClone(independent.actors);
  for (const a of actors) {
    a.credentialVersion = bump(a.credentialVersion);
    a.visibilityVersion = bump(a.visibilityVersion);
    a.grants = []; // A new grant requires fresh confirmation.
  }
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
export function recoverColdRehearsal(org:string, ledger:FixtureLedger, clock:()=>number,
  paths:RecoveryPaths, expectedWitnessDigest:string) {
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
  return recoverState(org, ledger, clock, witness.epoch, copy, history, witness.replica as State['boards'],expectedWitnessDigest);
}
