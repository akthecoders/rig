import type {DatabaseSync} from 'node:sqlite';
import {digest} from './contracts.ts';
import {newRegistry} from './registry.ts';
import {installWorkspaceGuards,installWorkspaceVersion,workspaceLedgerSchema} from './workspace.ts';

function invalid():never{
  throw Object.assign(Error('Unrecognized or partial Rig schema. No migration applied.'),{code:'SCHEMA'});
}

// A committed migration checksum describes the program that was supposed to
// run. Also check the resulting objects, including authority and erasure
// triggers. Use the application's own definitions, never SQL from the copy.
function catalog(db:DatabaseSync){
  return db.prepare(`SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name`).all();
}
function columns(db:DatabaseSync,name:string){
  return digest(db.prepare('SELECT name,type,pk,hidden FROM pragma_table_xinfo(?) ORDER BY cid').all(name));
}
function expected(version:number){
  const reference=newRegistry(':memory:');
  try{
    const db=reference.db;
    // Legacy registries can differ in SQL formatting and column defaults.
    // Their identity, key and column layout still have to match.
    const legacy=new Map(catalog(db).filter(r=>r.type==='table')
      .map(row=>[String(row.name),columns(db,String(row.name))]));
    db.exec(workspaceLedgerSchema);
    for(let i=0;i<version;i++)installWorkspaceVersion(db,i);
    const required=new Set(catalog(db).map(row=>String(row.name)));
    // A crash after committing a migration can precede installation of the
    // registry writer guards. upgrade() recreates them before opening work.
    installWorkspaceGuards(db);
    const definitions=new Map(catalog(db).map(row=>[String(row.name),digest(row)]));
    return {legacy,required,definitions};
  }finally{reference.close()}
}
const templates=new Map<number,ReturnType<typeof expected>>();

export function checkWorkspaceObjects(db:DatabaseSync,version:number){
  const template=templates.get(version)??expected(version);
  templates.set(version,template);
  const missing=new Set(template.required);
  for(const row of catalog(db)){
    const name=String(row.name);
    if(template.legacy.has(name)){
      if(row.type!=='table'||columns(db,name)!==template.legacy.get(name))invalid();
    }else if(digest(row)!==template.definitions.get(name))invalid();
    missing.delete(name);
  }
  if(missing.size)invalid();
  if(version)storeIdentity(db);
}

export function storeIdentity(db:DatabaseSync){
  const rows=db.prepare('SELECT * FROM store_identity LIMIT 2').all();
  if(rows.length!==1||!Object.values(rows[0]).every(value=>
    typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)))invalid();
  return rows[0];
}
