/** Read only tabs for the explicitly requested origin from paired profiles. */
export async function trainingBrowserTabs(browser:any,rawOrigin:string,includeSubdomains=false){
 let requested:URL;try{requested=new URL(rawOrigin);}catch{throw new Error('Provide a valid website origin.');}
 if(!['http:','https:'].includes(requested.protocol)||requested.username||requested.password||requested.pathname!=='/'||requested.search||requested.hash)throw new Error('Provide only an HTTP(S) website origin.');
 const bridge=browser.bridge;if(!bridge)throw new Error('The browser bridge is unavailable.');
 const profiles=(await browser.listProfiles()).filter((profile:any)=>profile.paired&&profile.connected);
 const inspected=await Promise.all(profiles.map(async(profile:any)=>{
  try{
   const tabs=await bridge.request(profile.id,'tabs',{},AbortSignal.timeout(10000));
   const matched=(Array.isArray(tabs)?tabs:[]).filter((tab:any)=>{try{const url=new URL(tab.url),host=url.hostname.toLowerCase(),target=requested.hostname.toLowerCase();return url.protocol===requested.protocol&&url.port===requested.port&&(host===target||includeSubdomains&&host.endsWith('.'+target));}catch{return false;}}).map((tab:any)=>({id:tab.id,url:tab.url,title:tab.title||'',active:!!tab.active}));
   return {profileId:profile.id,name:profile.name,channel:profile.channel,tabs:matched,complete:true};
  }catch{return {profileId:profile.id,name:profile.name,channel:profile.channel,tabs:[],complete:false};}
 }));
 return {origin:requested.origin,profiles:inspected,complete:inspected.every((p:any)=>p.complete)};
}

/** Wait only for the editor opened by the guarded creation exercise. */
export async function waitForCreatedCanvaTab(browser:any,training:any,signal:AbortSignal,timeoutMs=8000){
 const started=Date.now(),baseline=new Set<number>(training.baselineTabIds);
 for(;;){
  signal.throwIfAborted();const result=await browser.tabs(signal,false);if(!Array.isArray(result.tabs)||result.complete===false)throw new Error('The selected browser profile is unavailable.');
  const candidates=result.tabs.filter((t:any)=>{try{const u=new URL(t.url);return !baseline.has(t.id)&&t.profileId===training.profileId&&u.origin==='https://www.canva.com'&&/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(u.pathname);}catch{return false;}});
  if(candidates.length===1)return result;if(candidates.length>1)throw new Error('More than one new Canva editor appeared; inspect the tabs before choosing.');
  if(Date.now()-started>=timeoutMs)throw new Error('The new Canva editor did not finish loading; inspect the existing tabs before retrying.');
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,150);function done(){signal.removeEventListener('abort',abort);resolve();}function abort(){clearTimeout(timer);reject(signal.reason||new Error('Cancelled'));}signal.addEventListener('abort',abort,{once:true});});
 }
}
