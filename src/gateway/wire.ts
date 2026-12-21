import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Tool} from '@modelcontextprotocol/server';
import {isRecord,type Data} from '../contracts.ts';

export const lifetime=15*60_000;
export const hex=/^[a-f0-9]{64}$/;
export const textHash=(value:string)=>createHash('sha256').update(value).digest('hex');
export const readLabel='Tool read - ';
const identifier={type:'string',pattern:'^[a-f0-9]{64}$'};
// There is no free-form query, URL, command, credential or other argument.
export const readTool:Tool={
  name:'rig_read_record',
  inputSchema:{type:'object',properties:{handle:identifier},required:['handle'],additionalProperties:false},
  outputSchema:{type:'object',properties:{handle:identifier,digest:identifier},required:['handle','digest'],additionalProperties:false},
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}
};
export function toolRequest(handle:string){
  return {name:readTool.name,arguments:{handle}};
}
export function toolResult(handle:string,text:string){
  return {content:[{type:'text' as const,text}],structuredContent:{handle,digest:textHash(text)},isError:false};
}
export function boundText(row:Data,result:Data){
  const text=result.content?.[0]?.text;
  const record=selector(row);
  const {_meta,resultType,...payload}=result;
  if(!record.tool||typeof text!=='string'||record.digest!==textHash(text)||resultType!==undefined&&resultType!=='complete'||
     !isDeepStrictEqual(payload,toolResult(record.handle,text)))throw Error('Invalid gateway result.');
  return {contents:[{uri:row.uri,mimeType:row.mimeType,text}]};
}
export function selector(row:Data){
  const match=typeof row.uri==='string'&&/^rigrecord:\/\/(tool|resource)\/([a-f0-9]{64})\/([a-f0-9]{64})$/.exec(row.uri);
  if(!match||typeof row.name!=='string'||row.mimeType!=='text/plain'||
     row.name.startsWith(readLabel)!==(match[1]==='tool'))throw Error('Invalid gateway record.');
  return {tool:match[1]==='tool',handle:match[2],digest:match[3]};
}
export function exactTool(row:unknown){
  return isRecord(row)&&isDeepStrictEqual(row,readTool);
}
