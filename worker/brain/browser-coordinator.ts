import {BrowserAdapter,BrowserChannel,BrowserMode} from './browser';

type ConfigStore={call<T=any>(op:string,args?:any):Promise<T>};
type Profile={id:string;label:string;channel:BrowserChannel;connected:boolean;legacyProfile?:string;aliases?:string[]};
type OpenOptions={taskId?:string;scope?:"user"|"task";request?:string;profileId?:string;defaultProfileId?:string;legacyProfile?:string;channel?:BrowserChannel;defaultChannel?:BrowserChannel;mode?:BrowserMode;requireExisting?:boolean;confirmedProfile?:string;pendingSetup?:{origin:string;channel:BrowserChannel;profile:string};cdpEndpoint?:string};

export function siteOrigin(value:string){let u:URL;try{u=new URL(value);}catch{throw before('Use a valid HTTP(S) website address.');}if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw before('Use an HTTP(S) website address.');return u.origin;}
const before=(message:string)=>Object.assign(new Error(message),{notDispatched:true});
export class BrowserCoordinator {
 constructor(readonly browser:BrowserAdapter,private store:ConfigStore){}
 async associations():Promise<Record<string,string>>{return {};}
 async remember(origin:string,profileId:string){
  const pair=this.browser.bridge?.list().find(p=>p.id===profileId);if(!pair)throw before('That profile is no longer paired.');
  const entity={id:'resource:'+siteOrigin(origin),type:'resource',name:siteOrigin(origin),aliases:[new URL(origin).hostname]};
  await this.store.call('ensureEntity',{entity:{id:pair.id,type:'browserProfile',name:pair.label,aliases:[]}});
  return this.store.call('remember',{entity,predicate:'access.context',value:{entityRef:pair.id},source:'user'});
 }
 async forget(origin:string){const found=await this.store.call<any>('memoryFind',{entityId:'resource:'+siteOrigin(origin),predicate:'access.context'});for(const f of found.facts)await this.store.call('memoryForget',{id:f.id});return {origin};}
 async open(url:string,options:OpenOptions,signal:AbortSignal){
  const origin=siteOrigin(url);signal.throwIfAborted();
  if(options.requireExisting===false&&!options.profileId){await this.browser.connect('',options.channel||'chrome',signal,{mode:'fresh'});return this.browser.open(url,signal);}
  const bridge=this.browser.bridge;if(!bridge)throw before('Browser connection helper is unavailable. Open Diagnostics to repair it.');await bridge.start();
  const profiles=bridge.list().filter(p=>!options.channel||p.channel===options.channel);
  for(const p of profiles)await this.store.call('ensureEntity',{entity:{id:p.id,type:'browserProfile',name:p.label,aliases:p.legacyProfile?[p.legacyProfile]:[]}});
  const entity={id:'resource:'+origin,type:'resource',name:origin,aliases:[new URL(origin).hostname]};
  await this.store.call('ensureEntity',{entity});
  const remembered=await this.store.call<any>('memoryResolve',{entityId:entity.id,predicate:'access.context',taskId:options.taskId});
  let id=options.profileId||options.confirmedProfile||(remembered.status==='resolved'?remembered.value?.entityRef:undefined);
  if(!id){
   const matches=[];
   for(const p of profiles.filter(p=>p.connected)){const tabs=await bridge.request(p.id,'tabs',{},signal);if(tabs.some((t:any)=>{try{return siteOrigin(t.url)===origin;}catch{return false;}}))matches.push(p.id);}
   if(matches.length===1)id=matches[0];
  }
  if(!id){
   if(!profiles.length)throw before('No background browser connection is available. Use visible browser controls or repair access in Diagnostics.');
   throw Object.assign(before(`Which profile do you use for ${origin}?`),{code:'INPUT_REQUIRED',choices:profiles.map(p=>({label:p.label,value:{entityRef:p.id}})),memoryBinding:{entity,predicate:'access.context',scope:options.scope||'user'}});
  }
  const chosen=profiles.find(p=>p.id===id);if(!chosen)throw before('The requested profile is unavailable. Check access in Diagnostics; Muon will not substitute another account.');
  await this.browser.connect('',chosen.channel,signal,{mode:'existing',profileId:chosen.id,scopeProfile:true,requireExisting:true});return this.browser.open(url,signal,chosen.id);
 }
}
