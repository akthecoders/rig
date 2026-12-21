import {randomUUID} from 'node:crypto';
import {pinCheckout} from '../checkout.ts';
import {digest,fail,stale,type Data} from '../contracts.ts';
import type {FolderScope} from '../folder-grant.ts';
import {withCheckoutSelection} from './checkout-selection.ts';
import {requireCheckoutMapping} from './patch.ts';
import type {delivery} from './index.ts';

type Tickets={
  issue:(type:string,ctx:string,fields:Data,ttl:number)=>string;
  consume:(id:string,type:string,ctx:string)=>Data;
};

// This is a separate, narrower grant than the project evidence policy or
// folder browser. It is only issued after the private review, names every
// path before the read, and can never be exchanged for a folder or Git handle.
export function reviewCheckout(op:string,a:Data,ctx:Data,scope:FolderScope,projectRevision:number,gitId:string,
  current:ReturnType<typeof delivery>,tickets:Tickets){
  const {contextId}=scope;
  const readback=a.selection==='readback';
  if((!readback&&a.selection!=='reviewed')||a.files!==undefined||a.grantId!==undefined)stale();
  const verify=op==='delivery.checkoutVerify';
  const patch=current.handle('delivery.patch',{...a,direction:'forward',previewDigest:undefined});
  requireCheckoutMapping(patch);
  const {previewDigest}=patch;
  const view=current.handle('delivery.get',a);
  if(!view.proof?.current||view.proof.proofId!==a.proofId||view.status!=='reviewed')stale();
  requireCheckoutMapping(view.bundle);
  const required=view.bundle.files.map(({fileId,name}:Data)=>({fileId,name}));
  const paths=required.map((row:Data)=>row.name);
  const pin=digest([readback?'reviewed-checkout-readback.v1':'reviewed-checkout-selection.v1',
    scope,gitId,projectRevision,a.deliveryId,a.expectedRevision,a.proofId,
    ctx.taskRevision,previewDigest,required]);
  const ttl=60_000,opened=Date.now();
  if(!verify&&a.consentId===undefined){
    if(a.readGit!==undefined)stale();
    const expiresAt=opened+ttl;
    return {version:1,status:'consent',root:scope.root,paths,expiresAt,...(readback&&{mode:'checkout_readback_only'}),
      consentId:tickets.issue('checkout-review',contextId,{pin,expiresAt,...(readback&&{deadline:performance.now()+ttl})},ttl)};
  }
  if(a.readGit!==true)fail(400,'Confirm the selected file and Git metadata read.');
  const saved=verify?tickets.consume(a.verifyId,'checkout-verify',contextId):
    tickets.consume(a.consentId,'checkout-review',contextId);
  // Both readback observations share the original one-minute window,
  // even if the wall clock changes while a descriptor is being checked.
  const expiresAt=readback?saved.expiresAt:opened+ttl;
  const remaining=()=>{
    const now=Date.now();
    if(saved.expiresAt<=now)stale();
    if(!readback)return ttl;
    const ms=Math.floor(Math.min(saved.expiresAt-now,saved.deadline-performance.now()));
    if(!Number.isSafeInteger(ms)||ms<=0||now<opened||opened<saved.expiresAt-ttl)stale();
    return ms;
  };
  if(saved.pin!==pin||verify&&(!saved.previewDigest||a.previewDigest!==saved.previewDigest))stale();
  remaining();
  const selectionId=verify?saved.selectionId:randomUUID();
  let target:ReturnType<typeof pinCheckout>;
  try{target=pinCheckout(scope.root,true)}catch{stale()}
  try{
    if(target.rootId!==scope.rootIdentity||target.gitId!==gitId||target.gitHandle===undefined||!target.valid())stale();
    const result=withCheckoutSelection(scope,{fd:target.gitHandle,identity:gitId},required,selectionId,(selection,observe)=>{
      ctx.checkoutBasis=observe;
      try{return current.handle(op,{...a,...selection})}finally{delete ctx.checkoutBasis}
    });
    if(readback){
      const latest=current.handle('delivery.get',a);
      if(!latest.proof?.current||latest.proof.proofId!==a.proofId||latest.revision!==a.expectedRevision||
          latest.status!=='reviewed'||result.mode!=='checkout_readback_only'||result.executionAllowed!==false||
          verify&&(result.status!=='basis_rechecked'||result.previewDigest!==saved.previewDigest))stale();
    }
    if(!target.valid()||result.applicationAllowed!==false||
       result.provenance!=='authorized_checkout'||result.target.checkoutGeneration!==scope.checkoutGeneration)stale();
    const lifetime=remaining();
    if(verify||result.status==='blocked')return {...result,expiresAt};
    if(result.status!=='preview'||!result.previewDigest)stale();
    const next={pin,selectionId,expiresAt,previewDigest:result.previewDigest,...(readback&&{deadline:saved.deadline})};
    return {...result,expiresAt,verifyId:tickets.issue('checkout-verify',contextId,next,lifetime)};
  }finally{target.close()}
}
