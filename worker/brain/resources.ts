import path from 'node:path';
import type {Task} from './graph';
import type {ToolHost,ToolContext} from './runtime';
import {Store} from './store';
import {preferenceEntity,ResourceBinding} from './contracts';

// Window/document state is part of the requested task, not an installed-app
// variant. Only discard these exact, unambiguous phrases from name matching.
export function appIdentityTerms(terms:string[]){const instanceState=/^(?:new window|new tab|blank document|blank file|new document|empty document)$/i;return terms.filter(term=>!instanceState.test(term.trim()));}
export function exactAppMatch(options:any[],query:string){const normalized=query.trim().toLowerCase();const exact=options.filter(v=>String(v.name||'').trim().toLowerCase()===normalized);if(exact.length!==1||!String(exact[0].target||'').toLowerCase().startsWith('shell:appsfolder\\'))return undefined;const aliases=options.filter(v=>String(v.name||'').trim().toLowerCase()===normalized+'.exe');return aliases.length?exact[0]:undefined;}
// A router may put the names of requested output files in a folder's include
// list. Those names describe outcomes, not substrings of the exact folder path.
export function folderIdentityTerms(request:any,outcomes:any[]):string[]{
 if(request.kind!=='folder'||!(path.isAbsolute(request.query)||path.win32.isAbsolute(request.query)))return request.include;
 const names=new Set(outcomes.filter(o=>o.resourceId===request.id&&typeof o.target==='string').map(o=>path.win32.basename(o.target).toLowerCase()));
 return request.include.filter((term:string)=>!names.has(term.toLowerCase()));
}

// Only bind a profile name that the user actually supplied. A browser family
// or an inferred account name is not a profile selection.
export function explicitBrowserProfile(query:string,request:string,includes:string[]=[]){
 const match=query.trim().match(/\bprofile\s+(?:named\s+)?["']?([^"']+?)["']?\s*$/i);
 const mentioned=(value:string)=>{const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');return !!value&&new RegExp('\\bprofile\\s+(?:named\\s+)?["\']?'+escaped+'(?=["\'\\s.,;!?]|$)','i').test(request);};
 const phrase=match?.[1].trim().replace(/[.,;!?]+$/,'');
 // A router sometimes appends a description to the query, for example
 // "Chrome profile hey already-open whiteboard". Accept only a prefix that
 // also appears as the explicitly named profile in the original request.
 const first=phrase?.match(/^([\w-]+)/)?.[1];
 const direct=query.trim();
 const names=phrase&&mentioned(phrase)?[phrase]:first&&mentioned(first)?[first]:mentioned(direct)?[direct]:includes.map(s=>s.trim()).filter(mentioned);
 if(names.length!==1||!mentioned(names[0]))return undefined;const name=names[0];
 const channel=/\bchrome\b/i.test(query)?'chrome':/\b(?:edge|msedge)\b/i.test(query)?'msedge':undefined;
 return {name,channel};
}

export async function resolveResources(task:Task,tools:ToolHost,store:Store,signal:AbortSignal){
 const context:ToolContext={taskId:task.id,signal,source:'agent',facts:{context:task.context},userAnswers:task.context.userAnswers||{},request:task.request};
 task.resources||=[];task.context.resources||={};
 for(const request of task.intent?.goal?.resources||[]){
  if(request.kind==='browser'){
   // Site/account selection stays deferred, but an explicitly named profile is
   // a user constraint and must be resolved before any browser action.
   const named=explicitBrowserProfile(request.query,task.request,request.include);if(!named)continue;
   const profiles=(await tools.run('browser.profiles',{},context,true)).profiles as any[];
   const matches=profiles.filter(p=>String(p.name||'').trim().toLowerCase()===named.name.toLowerCase()&&(!named.channel||p.channel===named.channel));
   const connected=matches.filter(p=>p.connected),selected=task.context.resourceSelections?.[request.id];
   const value=matches.find(p=>p.id===selected?.id)||(connected.length===1?connected[0]:matches.length===1?matches[0]:undefined);
   if(!value)throw Object.assign(new Error(matches.length?`Which ${named.name} browser profile should I use?`:`The browser profile ${named.name} is unavailable.`),{code:'RESOURCE_REQUIRED',resource:request,choices:matches.map(p=>({label:`${p.name} · ${p.channel}${p.connected?' · connected':''}`,value:p})),notDispatched:true});
   const binding:ResourceBinding={id:request.id,kind:request.kind,query:request.query,value,source:selected?'user':'observed',observedAt:Date.now()};
   task.resources=task.resources.filter(v=>v.id!==binding.id).concat(binding);task.context.resources[binding.id]=binding;
   const existing=task.context.resolvedBrowserProfileId;if(existing&&existing!==value.id)throw new Error('Multiple named browser profiles require explicit per-action selection.');
   task.context.resolvedBrowserProfileId=value.id;continue;
  }
  const entity=preferenceEntity(request.kind,request.query),preference=request.kind==='window'?{status:'unresolved'}:await store.call('memoryResolve',{entityId:entity.id,predicate:'default',taskId:task.id});
  let options:any[]=[];
  if(request.kind==='application')options=(await tools.run('apps.find',{query:request.query},context,true)).apps.map((v:any)=>({...v,id:v.id||v.target.toLowerCase()}));
  else if(request.kind==='window'){
   const observed=await tools.run('environment.observe',{},context,true),query=request.query.trim().toLowerCase();
   options=(observed.windows||[]).filter((v:any)=>typeof v.title==='string'&&v.title.toLowerCase().includes(query)).map((v:any)=>({...v,name:v.title,id:`window:${v.pid}:${v.handle}`}));
  }
  else {
   const known=await tools.run('environment.folders',{},context,true),match=Object.entries<any>(known.folders).find(([name])=>name.toLowerCase()===request.query.toLowerCase());
   if(match)options=[{id:'folder:'+match[0].toLowerCase(),name:match[0],...match[1]}];
   else if(path.isAbsolute(request.query)){const info=await tools.run('files.inspect',{path:request.query},context,true);if(info.exists&&!info.isFile)options=[{id:'folder:'+info.path.toLowerCase(),name:request.query,path:info.path}];}
  }
  const selected=task.context.resourceSelections?.[request.id];
  if(request.kind==='folder'&&selected?.manual&&path.isAbsolute(selected.path)){const info=await tools.run('files.inspect',{path:selected.path},context,true);if(info.exists&&!info.isFile){selected.id='folder:'+info.path.toLowerCase();options=[{id:selected.id,name:request.query,path:info.path}];}}
  const includes=request.kind==='application'?appIdentityTerms(request.include):folderIdentityTerms(request,task.intent?.goal?.outcomes||[]);
  const matching=options.filter(v=>includes.every(s=>v.name.toLowerCase().includes(s.toLowerCase()))&&request.exclude.every(s=>!v.name.toLowerCase().includes(s.toLowerCase())));
  let value=matching.find(v=>v.id===selected?.id);
  let source:ResourceBinding['source']=value&&selected?.source!=='trainer'?'user':'observed';
  if(!value&&preference.status==='resolved'){value=matching.find(v=>v.id===preference.value.id);if(value)source='preference';}
  if(!value&&request.kind==='application')value=exactAppMatch(matching,request.query);
  if(!value&&matching.length===1)value=matching[0];
  if(!value){
   const message=matching.length?`Which ${request.query} should I use?${request.kind==='window'?'':' I will remember your choice.'}`:`I could not identify ${request.query} from the current machine. ${request.kind==='folder'?'Select its folder.':request.kind==='window'?'Open the intended window, then tell me what changed.':'Open or install the intended application, then tell me what changed.'}`;
   throw Object.assign(new Error(message),{code:'RESOURCE_REQUIRED',resource:request,choices:matching.map(v=>({label:v.name,value:v})),notDispatched:true});
  }
  const correction=task.intent?.corrections.find(c=>c.resourceId===request.id);
  if(request.kind!=='window'&&(correction&&!task.context.training&&!correction.temporary&&!task.context.savedCorrections?.includes(request.id)||selected?.remember)&&source!=='preference'){
   await store.call('remember',{entity,predicate:'default',value,source:'user',taskId:task.id,evidence:{userMessage:task.context.originalMessage||task.request,resourceId:request.id},replaceCurrent:true});
   task.context.savedCorrections=[...(task.context.savedCorrections||[]),request.id];
   task.context.preferenceNotice=`I will use ${value.name} for “${request.query}” unless you request another version.`;
   if(selected)selected.remember=false;
  }
  const binding:ResourceBinding={id:request.id,kind:request.kind,query:request.query,value,source,observedAt:Date.now(),...(source==='preference'?{factId:preference.factId}:{})};
  task.resources=task.resources.filter(v=>v.id!==binding.id).concat(binding);task.context.resources[binding.id]=binding;
 }
}
