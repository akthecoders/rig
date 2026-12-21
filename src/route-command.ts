import type {VoiceWork,VoiceResult,WorkModels} from './voice-work.ts';
import {stale,type Data} from './contracts.ts';

const names:Record<string,string>={'speech':'speak','speech input':'transcribe','speech output':'speak','transcription':'transcribe','coding':'code','text':'chat'};
export async function routeCommand(w:VoiceWork,settings:WorkModels['settings']):Promise<VoiceResult|undefined>{
  const listing=/^(?:list|show|read|describe)(?: me)? (?:the |my |current )?(?:model routes|models|provider settings|model settings)$/.test(w.command);
  const match=/^(set|switch|disable|turn off) (?:the )?([a-z]+(?: (?:input|output))?) (fallback )?(?:model|route)(?: to (.+?) (?:on|using) (.+))?$/.exec(w.command);
  if(!listing&&!match)return;
  if(!settings)return {summary:'Provider settings are unavailable in this profile.'};
  const cfg=settings.status();
  const rows:Data[]=cfg.roles;
  if(listing){
    const labels=rows.map(row=>row.role+' · '+(row.label||row.provider||'off')+' · '+(row.model||'')+' · '+row.state+
      (row.fallback?' · fallback '+row.fallback.label+' · '+row.fallback.model+' · '+row.fallback.state:''));
    return {summary:'Configured '+cfg.configuredMode+'. Active '+cfg.activeMode+'. '+labels.join('. '),
      detail:labels.join('\n')+'\nTo change a saved route, use set the chat route to MODEL on PROVIDER. You can also set the chat fallback route to MODEL on PROVIDER. To switch off, use disable the chat route.'};
  }
  const [,verb,key,fallback,model,provider]=match!;
  const role=names[key]??key;
  const disable=verb==='disable'||verb==='turn off';
  if(!rows.find(x=>x.role===role)||disable===!!model)
    return {summary:'Choose one displayed role and name both a model and an existing provider, or explicitly disable the role.'};
  const fields:Data={revision:cfg.revision,role,...(fallback&&{fallback:true})};
  if(!disable){
    const matches=cfg.providers.filter((row:Data)=>[row.label,row.id].some(x=>x?.toLowerCase()===provider));
    if(['builtin','on-device','on device'].includes(provider))matches.push({id:'builtin'});
    if(matches.length!==1)return {summary:'Choose a single provider by the exact label or identifier shown in Settings.'};
    const original=w.text.normalize('NFKC').replace(/\s+/g,' ').trim().replace(/[.!?]+$/,'').replace(/[, ]+please$/i,'').trim();
    const source=/\b(?:model|route) to (.+?) (?:on|using) (.+)$/i.exec(original);
    if(!source||source[1].toLowerCase()!==model||source[2].toLowerCase()!==provider)
      return {summary:'Use the exact model identifier from Settings.'};
    fields.provider=matches[0].id;
    fields.model=fields.provider==='builtin'?
      ['Whisper','Qwen','macOS','Kokoro'].find(name=>name.toLowerCase()===model)??source[1]:source[1];
  }
  const preview=settings.preview(fields);
  if(!preview.changed)return {summary:'That route already matches your request.'};
  if(!preview.proof||preview.revision!==cfg.revision)stale();
  const details=[preview.summary,'Previous · '+JSON.stringify(preview.before),'Requested · '+JSON.stringify(preview.after),
    'Changes the saved route for this profile. Future requests can send this modality to the selected destination. No provider will be contacted during this change.'].join('\n');
  const action={...fields,proof:preview.proof};
  return w.review('Change '+role+(fallback?' fallback':'')+' routing',details,action,async()=>{
    await w.project('voice.routeChange',action);
    return {summary:'Saved the '+role+(fallback?' fallback':'')+' route. Check active routes in Settings before continuing.',settingsChanged:true};
  });
}
