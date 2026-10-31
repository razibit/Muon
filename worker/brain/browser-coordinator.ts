import {BrowserAdapter,BrowserChannel,BrowserMode,BrowserProfile} from './browser';

type ConfigStore={call<T=any>(op:string,args?:any):Promise<T>};
type Profile={id:string;label:string;channel:BrowserChannel;connected:boolean;legacyProfile?:string;aliases?:string[]};
type OpenOptions={taskId?:string;scope?:"user"|"task";request?:string;profileId?:string;defaultProfileId?:string;legacyProfile?:string;channel?:BrowserChannel;defaultChannel?:BrowserChannel;mode?:BrowserMode;requireExisting?:boolean;headless?:boolean;confirmedProfile?:string;pendingSetup?:{origin:string;channel:BrowserChannel;profile:string};cdpEndpoint?:string;debugDecision?:{profileId:string;action:'continue'|'desktop'}};

export function siteOrigin(value:string){let u:URL;try{u=new URL(value);}catch{throw before('Use a valid HTTP(S) website address.');}if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw before('Use an HTTP(S) website address.');return u.origin;}
const before=(message:string)=>Object.assign(new Error(message),{notDispatched:true});
export class BrowserCoordinator {
 constructor(readonly browser:BrowserAdapter,private store:ConfigStore){}
 async associations():Promise<Record<string,string>>{return {};}
 async remember(origin:string,profileId:string){
  const pair=(await this.browser.listProfiles()).find(p=>p.id===profileId||p.installationId===profileId);if(!pair)throw before('That profile is no longer available.');
  const entity={id:'resource:'+siteOrigin(origin),type:'resource',name:siteOrigin(origin),aliases:[new URL(origin).hostname]};
  await this.store.call('ensureEntity',{entity:{id:profileId,type:'browserProfile',name:pair.name,aliases:[pair.installedName,pair.profile].filter(Boolean)}});
  return this.store.call('remember',{entity,predicate:'access.context',value:{entityRef:pair.id},source:'user'});
 }
 async forget(origin:string){const found=await this.store.call<any>('memoryFind',{entityId:'resource:'+siteOrigin(origin),predicate:'access.context'});for(const f of found.facts)await this.store.call('memoryForget',{id:f.id});return {origin};}
 async open(url:string,options:OpenOptions,signal:AbortSignal){
  const origin=siteOrigin(url);signal.throwIfAborted();
  if(options.requireExisting===false&&!options.profileId){await this.browser.connect('',options.channel||'chrome',signal,{mode:'fresh',...(options.headless?{headless:true}:{})});return this.browser.open(url,signal);}
  const bridge=this.browser.bridge;if(bridge)await bridge.start();
  const profiles:BrowserProfile[]=(await this.browser.listProfiles()).filter(p=>!options.channel||p.channel===options.channel);
  for(const p of profiles){await this.store.call('ensureEntity',{entity:{id:p.id,type:'browserProfile',name:p.name,aliases:[p.installedName,p.profile].filter(Boolean)}});if(p.installationId&&p.installationId!==p.id)await this.store.call('ensureEntity',{entity:{id:p.installationId,type:'browserProfile',name:p.name,aliases:[p.installedName,p.profile].filter(Boolean)}});}
  const entity={id:'resource:'+origin,type:'resource',name:origin,aliases:[new URL(origin).hostname]};
  await this.store.call('ensureEntity',{entity});
  const remembered=await this.store.call<any>('memoryResolve',{entityId:entity.id,predicate:'access.context',taskId:options.taskId});
  let id=options.profileId||options.confirmedProfile||(remembered.status==='resolved'?remembered.value?.entityRef:undefined);
  if(!id){
   const matches=[];
   for(const p of profiles.filter(p=>p.connected)){const tabs=await bridge!.request(p.id,'tabs',{},signal);if(tabs.some((t:any)=>{try{return siteOrigin(t.url)===origin;}catch{return false;}}))matches.push(p.id);}
   if(matches.length===1)id=matches[0];
  }
  if(!id){
   if(!profiles.length)throw before('No installed Chrome or Edge profiles were found. Use visible browser controls or check Diagnostics.');
   throw Object.assign(before(`Which profile do you use for ${origin}?`),{code:'INPUT_REQUIRED',choices:profiles.map(p=>({label:`${p.name} · ${p.channel==='chrome'?'Chrome':'Edge'}${p.profile?` (${p.profile})`:''}`,value:{entityRef:p.id}})),memoryBinding:{entity,predicate:'access.context',scope:options.scope||'user'}});
  }
  const chosen=profiles.find(p=>p.id===id||p.installationId===id);if(!chosen)throw before('The requested profile is unavailable. Check access in Diagnostics; Muon will not substitute another account.');
  return this.browser.openProfile(chosen,url,signal,options.debugDecision?.profileId===chosen.id?options.debugDecision.action:undefined);
 }
}
