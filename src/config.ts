import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
if(process.env.HARNESS_HOME!==undefined&&(!process.env.HARNESS_HOME.trim()||!isAbsolute(process.env.HARNESS_HOME))) throw new Error('HARNESS_HOME must be an absolute path.');
export const stateDir = resolve(process.env.HARNESS_HOME ?? join(homedir(), '.local-ai-harness'));
export const socketPath = join(stateDir, 'local.sock');
export type Resume = {objective:string; verified:string; blocker:string; next:string};
export type Project = Resume & {id:string; name:string; root:string; revision:number; available:boolean};
export type Registry = {projects:Project[]; suggestedId:string|null; syncEnabled:boolean};
