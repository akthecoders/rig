import type {Data} from '../../src/contracts.ts';
export function operatorReferenceText(record:Data,binding?:Data):string|undefined;
export function patchRehearsalSummary(patch?:Data):string|undefined;
export function readbackMatches(result:Data,record:Data,expiresAt:number,prior?:Data):boolean;
export function readbackTitle(state:string):string;
export function comparisonLine(row:Data):string;
