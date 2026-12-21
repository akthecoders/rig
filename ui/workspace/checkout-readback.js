// Used by Studio and the Web delivery panel. Independently derive the summary
// from the selected paths before displaying a claim about the live checkout.
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const oid=value=>typeof value==='string'&&!/^0+$/.test(value)&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const token=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const keys=(row,names)=>row&&typeof row==='object'&&!Array.isArray(row)&&
  Object.keys(row).every(key=>names.split(' ').includes(key));
const labels=['proposed','base','different'];
const reason=row=>row.reason===undefined||typeof row.reason==='string'&&/^[a-z_]{1,100}$/.test(row.reason);

// Display only. Accept the authenticated projection for the exact open
// session and review. Never serialize a whole delivery or local binding.
export function operatorReferenceText(record,binding){
  const ref=record?.operatorReference,scope=ref?.scope,review=ref?.review;
  const ids=['projectId','workItemId','taskId','sessionId'];
  const uuid=value=>token(value)&&value[14]==='4'&&/[89ab]/.test(value[19]);
  const revision=value=>typeof value==='string'&&/^[1-9][0-9]{0,17}$/.test(value);
  if(!binding||!keys(ref,'profileId scope review')||!keys(scope,'projectId workItemId taskId sessionId deliveryId')||
     !keys(review,'proofId expectedTaskRevision expectedRevision')||
     !uuid(ref.profileId)||ref.profileId!==binding.profileId||ids.some(k=>!uuid(scope[k])||scope[k]!==binding[k])||
     !uuid(scope.deliveryId)||scope.deliveryId!==record.deliveryId||
     !uuid(review.proofId)||review.proofId!==record.proof?.proofId||
     !revision(review.expectedTaskRevision)||review.expectedTaskRevision!==binding.taskRevision||
     review.expectedTaskRevision!==record.bundle?.taskRevision||
     !revision(review.expectedRevision)||review.expectedRevision!==record.revision||
     record.status!=='reviewed'||record.proof.current!==true||record.evidenceBlock||record.bundle.snapshotRoot!==undefined||
     record.reviewedChecks!==undefined&&!(Number.isSafeInteger(record.reviewedChecks?.expiresAt)&&record.reviewedChecks.expiresAt>Date.now()))
    return;
  return JSON.stringify(ref,null,2);
}

// The daemon checks the exact exported bytes. A recovery patch has its own
// count and digest. Never borrow a claim from the full patch or Git readback.
export function patchRehearsalSummary(patch){
  const report=patch?.rehearsal;
  if(!keys(report,'version scope files patchSha256 roundTrip')||report.version!==1||
     report.scope!=='selected_private_snapshots'||report.roundTrip!==true||
     !digest(patch.sha256)||report.patchSha256!==patch.sha256||!Array.isArray(patch.files)||
     report.files!==patch.files.length||report.files<1||report.files>10||
     patch.files.some(row=>!row||typeof row!=='object'||Array.isArray(row)))return;
  return 'Rig verified both patch directions in memory against '+report.files+
    ' selected private snapshot'+(report.files===1?'':'s')+'. This check left the checkout untouched.';
}

export function readbackMatches(result,record,expiresAt,prior){
  const {target,cleanliness:git,files,status}=result;
  const {bundle,reviewedChecks}=record;
  const now=Date.now();
  if(!keys(result,'schemaVersion mode status deliveryId revision bundleDigest target provenance cleanliness coverage applicationAllowed executionAllowed effects readback files notes expiresAt reason previewDigest verifyId')||
    result.schemaVersion!==1||result.mode!=='checkout_readback_only'||result.coverage!=='selected_paths'||
    result.provenance!=='authorized_checkout'||result.applicationAllowed!==false||result.executionAllowed!==false||
    !Array.isArray(result.effects)||result.effects.length||result.deliveryId!==record.deliveryId||result.revision!==record.revision||
    result.bundleDigest!==bundle.bundleDigest||result.expiresAt!==expiresAt||!Number.isSafeInteger(expiresAt)||
    expiresAt<=now||expiresAt>now+60000||reviewedChecks?.expiresAt!==undefined&&!(reviewedChecks.expiresAt>now)||
    !keys(target,'repository base head checkoutGeneration checkoutInstance observedCommit observedBranch headEvidenceDigest')||
    !['repository','base','head'].every(k=>target[k]===bundle[k])||!oid(target.observedCommit)||!digest(target.checkoutInstance)||
    !digest(target.headEvidenceDigest)||typeof target.checkoutGeneration!=='string'||!/^(?:0|[1-9]\d{0,18})$/.test(target.checkoutGeneration)||
    target.observedBranch!=null&&(typeof target.observedBranch!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_./-]{0,239}$/.test(target.observedBranch))||
    !keys(git,'status paths reason tree indexEvidenceDigest evidenceDigest')||!reason(git)||
    !Array.isArray(files)||!files.length||!Array.isArray(git.paths)||git.paths.length!==files.length||files.length!==bundle.files.length)
    return false;
  const aggregate=git.paths.some(row=>row?.status==='dirty')?'dirty':git.paths.some(row=>row?.status==='unknown')?'unknown':'verified_clean';
  if(git.status!==aggregate)return false;
  let conflict=false,complete=true;
  for(const [i,row] of files.entries()){
    const proof=git.paths[i],original=bundle.files[i];
    if(!keys(row,'fileId path content head mode index')||!keys(proof,'path status reason')||!reason(proof)||
      row.fileId!==original.fileId||row.path!==original.name||proof.path!==row.path||!labels.includes(row.content))return false;
    if(row.content==='different')conflict=true;
    if(row.index==='matches_head'){
      if(!labels.includes(row.head)||!['same','changed'].includes(row.mode))return false;
      if(proof.status==='verified_clean'){
        if(row.head!==row.content||row.mode!=='same'||proof.reason!==undefined)return false;
      }else if(proof.status!=='dirty'||proof.reason!=='worktree_bytes_or_mode_differ_from_head'||
        row.mode==='same'&&row.content===row.head&&row.head!=='different')return false;
      if(row.mode==='changed'||row.head==='different'||row.head==='proposed'&&row.content==='base')conflict=true;
    }else{
      complete=false;
      if(row.head!=='unknown'||row.mode!=='unknown')return false;
      if(proof.status==='dirty'){
        conflict=true;
        const staged=['index_differs_from_head','selected_path_missing_from_index','selected_path_unmerged'].includes(proof.reason);
        if(row.index!==(staged?'conflict':'unknown')||!staged&&proof.reason!=='selected_path_missing_from_head')return false;
      }else if(proof.status!=='unknown'||row.index!=='unknown')return false;
    }
  }
  const outcome=conflict?'conflict':!complete?'unavailable':files.every(row=>row.content==='base')?'still_base':
    files.every(row=>row.content==='proposed')?'already_proposed':'mixed';
  if(result.readback!==outcome)return false;
  if(!complete)return !prior&&status==='blocked'&&result.reason==='incomplete_selected_git_evidence'&&
    result.previewDigest===undefined&&result.verifyId===undefined;
  if(result.reason!==undefined||!digest(result.previewDigest)||!digest(git.indexEvidenceDigest)||!digest(git.evidenceDigest)||
    !oid(git.tree)||git.tree.length!==target.observedCommit.length)return false;
  if(!prior)return status==='preview'&&token(result.verifyId);
  return status==='basis_rechecked'&&result.verifyId===undefined&&prior.status==='preview'&&
    result.previewDigest===prior.previewDigest&&['files','target','cleanliness','readback'].every(k=>JSON.stringify(result[k])===JSON.stringify(prior[k]));
}

export function readbackTitle(state){
  return ({already_proposed:'All selected files match the proposal',still_base:'All selected files still match the base',
    mixed:'Some selected files match the proposal',conflict:'Conflicting checkout evidence',
    unavailable:'Git evidence incomplete'})[state];
}
export function comparisonLine(row){
  const text=k=>({base:'base',proposed:'proposal',different:'other content',unknown:'unknown'})[k];
  return 'On disk · '+text(row.content)+' | HEAD · '+text(row.head)+' | Index · '+
    (row.index==='matches_head'?'matches HEAD':row.index)+' | Executable bit · '+row.mode;
}
