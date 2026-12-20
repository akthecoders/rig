import {parentPort,workerData} from 'node:worker_threads';
import {analyze,type Job} from './analyze.ts';

if(parentPort)parentPort.postMessage(analyze(workerData as Job));
