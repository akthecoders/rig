import {build} from 'esbuild';
import {copyFile, mkdir, writeFile} from 'node:fs/promises';
import {swiftJourneyPath,swiftJourneyRules} from '../../scripts/journey-rules.mjs';
import {fileURLToPath} from 'node:url';
const here=new URL('./',import.meta.url);
const output=new URL('../../mac/Sources/HarnessMac/Resources/Review/',here);
await mkdir(output,{recursive:true});
await build({entryPoints:[fileURLToPath(new URL('review.js',here))],bundle:true,format:'iife',
  target:'safari17',platform:'browser',legalComments:'inline',minify:true,
  outfile:fileURLToPath(new URL('review.js',output))});
for(const file of ['index.html','review.css']) await copyFile(new URL(file,here),new URL(file,output));
await writeFile(swiftJourneyPath,swiftJourneyRules());

