import {randomUUID} from 'node:crypto';
import {pinCheckout} from '../checkout.ts';
import {digest,fail,stale,type Data} from '../contracts.ts';
import type {FolderScope} from '../folder-grant.ts';
import {withCheckoutSelection} from './checkout-selection.ts';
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
  if(a.selection!=='reviewed'||a.files!==undefined||a.grantId!==undefined)stale();
  const verify=op==='delivery.checkoutVerify';
  const {previewDigest}=current.handle('delivery.patch',{...a,direction:'forward',previewDigest:undefined});
  const view=current.handle('delivery.get',a);
  if(!view.proof?.current||view.proof.proofId!==a.proofId||view.status!=='reviewed')stale();
  const required=view.bundle.files.map(({fileId,name}:Data)=>({fileId,name}));
  const paths=required.map((row:Data)=>row.name);
  const pin=digest(['reviewed-checkout-selection.v1',scope,gitId,projectRevision,a.deliveryId,a.expectedRevision,a.proofId,
    ctx.taskRevision,previewDigest,required]);
  const ttl=60_000,expiresAt=Date.now()+ttl;
  if(!verify&&a.consentId===undefined){
    if(a.readGit!==undefined)stale();
    return {version:1,status:'consent',root:scope.root,paths,expiresAt,
      consentId:tickets.issue('checkout-review',contextId,{pin,expiresAt},ttl)};
  }
  if(a.readGit!==true)fail(400,'Confirm the selected file and Git metadata read.');
  const saved=verify?tickets.consume(a.verifyId,'checkout-verify',contextId):
    tickets.consume(a.consentId,'checkout-review',contextId);
  if(saved.pin!==pin||saved.expiresAt<=Date.now()||verify&&(!saved.previewDigest||a.previewDigest!==saved.previewDigest))stale();
  const selectionId=verify?saved.selectionId:randomUUID();
  let target:ReturnType<typeof pinCheckout>;
  try{target=pinCheckout(scope.root,true)}catch{stale()}
  try{
    if(target.rootId!==scope.rootIdentity||target.gitId!==gitId||target.gitHandle===undefined||!target.valid())stale();
    const result=withCheckoutSelection(scope,{fd:target.gitHandle,identity:gitId},required,selectionId,(selection,observe)=>{
      ctx.checkoutBasis=observe;
      try{return current.handle(op,{...a,...selection})}finally{delete ctx.checkoutBasis}
    });
    if(!target.valid()||saved.expiresAt<=Date.now()||result.applicationAllowed!==false||
       result.provenance!=='authorized_checkout'||result.target.checkoutGeneration!==scope.checkoutGeneration)stale();
    if(verify||result.status==='blocked')return {...result,expiresAt};
    if(result.status!=='preview'||!result.previewDigest)stale();
    const next={pin,selectionId,expiresAt,previewDigest:result.previewDigest};
    return {...result,expiresAt,verifyId:tickets.issue('checkout-verify',contextId,next,ttl)};
  }finally{target.close()}
}
