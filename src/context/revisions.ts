import {fail,id,textField,type Data} from '../contracts.ts';
import {numberField,record,type Binding,type RemoteRef,type DeploymentRevision} from './model.ts';

const recent = 7*86400_000;

function commit(value:unknown) {
  const oid=textField(value,64);
  if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)||/^0+$/.test(oid))fail(400,'Provide an exact Git commit identifier.');
  return oid;
}

function label(value:unknown) {
  const result=textField(value,120);
  if(!/^[A-Za-z0-9_][A-Za-z0-9_.\/@:-]*$/.test(result)||result.includes('..'))fail(400,'Provide a bounded revision label.');
  return result;
}

export function remoteObservation(value:unknown):RemoteRef|null {
  if(value===null)return null;
  const row=record(value,'repositorySourceId ref commit observedAt');
  return {repositorySourceId:id(row.repositorySourceId),ref:label(row.ref),commit:commit(row.commit),
    observedAt:numberField(row.observedAt,1,Number.MAX_SAFE_INTEGER)};
}

export function deploymentObservation(value:unknown):DeploymentRevision|null {
  if(value===null)return null;
  const row=record(value,'repositorySourceId service environment deploymentId artifact commit observedAt');
  const artifact=label(row.artifact);
  if(!/^sha256:[a-f0-9]{64}$/.test(artifact))fail(400,'Use an immutable SHA-256 deployment artifact.');
  return {repositorySourceId:id(row.repositorySourceId),service:label(row.service),environment:label(row.environment),
    deploymentId:label(row.deploymentId),artifact,commit:commit(row.commit),
    observedAt:numberField(row.observedAt,1,Number.MAX_SAFE_INTEGER)};
}

export function revisionComparisons(bindings:Binding[],now=Date.now()):Data[] {
  const repositories=new Map(bindings.filter(row=>row.kind==='repo').map(row=>[row.id,row]));
  const current=(time:number|null)=>time!==null&&time<=now&&time>=now-recent;
  const live=(binding:Binding)=>binding.expiresAt===null||binding.expiresAt>now;
  return bindings.flatMap(binding=>{
    const observations=[
      ...(binding.remote?[{kind:'remote_ref',entry:binding.remote}]:[]),
      ...(binding.deployment?[{kind:'deployment',entry:binding.deployment}]:[]),
    ];
    return observations.flatMap(({kind,entry})=>{
      const repository=repositories.get(entry.repositorySourceId);
      if(!repository||!live(binding)||!live(repository))return [];
      const checkout=repository.checkout;
      const fresh=current(repository.checkedAt)&&current(entry.observedAt);
      const status=!checkout||checkout.commit.length!==entry.commit.length?'unknown':!fresh?'stale':
        checkout.commit===entry.commit?'matches':'different';
      return [{kind,status,repositorySourceId:repository.id,observationSourceId:binding.id,verification:'supplied_observation',
        local:checkout&&{commit:checkout.commit,branch:checkout.branch,checkedAt:repository.checkedAt},
        reported:entry}];
    });
  });
}
