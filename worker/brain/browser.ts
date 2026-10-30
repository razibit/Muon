import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {BrowserBridge} from './browser-bridge';

export type BrowserChannel='chrome'|'msedge';
export type BrowserMode='auto'|'existing'|'fresh'|'extension'|'cdp';
export interface BrowserConnectOptions {mode?:BrowserMode|string;cdpEndpoint?:string;headless?:boolean;profileId?:string;requireExisting?:boolean;scopeProfile?:boolean;scopeChannel?:boolean;}
export interface BrowserProfileInfo {channel:BrowserChannel;profile:string;name:string;userDataDir:string;running:boolean;debuggable:boolean;cdpEndpoint:string|null;}

const CHANNELS:BrowserChannel[]=['chrome','msedge'];
function assertChannel(channel:string):BrowserChannel{if(channel==='chrome'||channel==='msedge')return channel;throw new Error('Choose Chrome or Edge');}
function assertProfile(profile:string){if(profile&&!/^(Default|Profile \d+)$/.test(profile))throw new Error('Use a profile directory such as Default or Profile 1, or leave it empty for the last used profile.');}
function localAppData(){return process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local');}
export function browserUserDataDir(channel:BrowserChannel){return channel==='chrome'?path.join(localAppData(),'Google','Chrome','User Data'):path.join(localAppData(),'Microsoft','Edge','User Data');}
export function browserExecutable(channel:BrowserChannel):string|null{
 const pf=process.env.ProgramFiles||'C:\\Program Files',pfx=process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)';
 const rel=channel==='chrome'?['Google','Chrome','Application','chrome.exe']:['Microsoft','Edge','Application','msedge.exe'];
 for(const base of [pf,pfx,localAppData()]){const candidate=path.join(base,...rel);if(fs.existsSync(candidate))return candidate;}
 return null;
}
export function readDevToolsEndpoint(channel:BrowserChannel):string|null{
 try{const raw=fs.readFileSync(path.join(browserUserDataDir(channel),'DevToolsActivePort'),'utf8');const port=Number(raw.split(/\r?\n/)[0]);if(Number.isInteger(port)&&port>0&&port<65536)return `http://127.0.0.1:${port}`;}catch{}
 return null;
}
export function normalizeCdpEndpoint(endpoint:string):string{
 const u=new URL(endpoint);if(u.protocol!=='http:'||!['127.0.0.1','localhost','[::1]','::1'].includes(u.hostname))throw new Error('Use a local debugging endpoint such as http://127.0.0.1:9222.');
 return `http://127.0.0.1:${u.port||'9222'}`;
}
export async function probeCdpEndpoint(endpoint:string,timeoutMs=2000,signal?:AbortSignal):Promise<any>{
 const response=await fetch(normalizeCdpEndpoint(endpoint)+'/json/version',{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)});
 if(!response.ok)throw new Error(`Debugging endpoint returned HTTP ${response.status}`);
 return response.json();
}
async function probeOk(endpoint:string,timeoutMs:number,signal?:AbortSignal){try{await probeCdpEndpoint(endpoint,timeoutMs,signal);return true;}catch{return false;}}
function imageName(channel:BrowserChannel){return channel==='chrome'?'chrome.exe':'msedge.exe';}
export function browserRunning(channel:BrowserChannel):Promise<boolean>{
 if(process.platform!=='win32')return Promise.resolve(false);
 return new Promise(resolve=>{execFile('tasklist.exe',['/FI',`IMAGENAME eq ${imageName(channel)}`,'/NH'],{timeout:10000,windowsHide:true},(error,stdout)=>resolve(!error&&stdout.toLowerCase().includes(imageName(channel))));});
}
export async function listBrowserProfiles():Promise<BrowserProfileInfo[]>{
 const out:BrowserProfileInfo[]=[];
 for(const channel of CHANNELS){
  const userDataDir=browserUserDataDir(channel),running=false,debuggable=false,discovered=null;
  const names=new Map<string,string>();
  try{const state=JSON.parse(await fsp.readFile(path.join(userDataDir,'Local State'),'utf8'));for(const [dir,info] of Object.entries<any>(state?.profile?.info_cache||{}))if(info?.name)names.set(dir,String(info.name));}catch{}
  let dirs=[...names.keys()];
  if(!dirs.length){try{dirs=(await fsp.readdir(userDataDir,{withFileTypes:true})).filter(e=>e.isDirectory()&&/^(Default|Profile \d+)$/.test(e.name)).map(e=>e.name);}catch{}}
  dirs.sort((a,b)=>a==='Default'?-1:b==='Default'?1:a.localeCompare(b,undefined,{numeric:true}));
  for(const profile of dirs)out.push({channel,profile,name:names.get(profile)||profile,userDataDir,running,debuggable,cdpEndpoint:debuggable?discovered:null});
 }
 return out;
}

export class BrowserAdapter {
 private client:Client|null=null;private codeTool='';private session='';private mode='';private profileId='';private defaultProfileId='';private scopeProfile=false;private scopeChannel:BrowserChannel|null=null;private tabId:number|null=null;private tabSnapshot:{profileId:string;id:number}[]=[];private usedProfiles=new Set<string>();private stopped=false;
 readonly bridge:BrowserBridge|null;onUserStop:(()=>void)|null=null;
 constructor(dataDir?:string){this.bridge=dataDir?new BrowserBridge(dataDir):null;if(this.bridge)this.bridge.onStop=(profileId)=>{if(this.mode==='muon'&&this.usedProfiles.has(profileId)){this.stopped=true;this.onUserStop?.();}};}
 async initializeBridge(){await this.bridge?.start();}
 beginTask(){this.stopped=false;}
 get connected(){return this.mode==='muon'?!!this.profileId&&!!this.bridge?.has(this.profileId):!!this.client&&!!this.session;}
 get sessionInfo(){return {connected:this.connected,session:this.session,mode:this.mode,profileId:this.profileId,tabId:this.tabId};}
 async listProfiles(){
  const installed=await listBrowserProfiles(),paired=this.bridge?.list()||[];
  return [...paired.map(p=>({id:p.id,channel:p.channel,profile:p.legacyProfile||'',name:p.label,paired:true,connected:p.connected,running:p.connected})),...installed.filter(p=>!paired.some(q=>q.channel===p.channel&&q.legacyProfile===p.profile)).map(p=>({id:'',channel:p.channel,profile:p.profile,name:p.name,paired:false,connected:false,running:null}))];
 }
 private resolveProfile(profile:string,channel:BrowserChannel,profileId?:string){
  const all=this.bridge?.list()||[];const requested=profileId||(/^[0-9a-f-]{36}$/.test(profile)?profile:'');
  if(requested){const found=all.find(p=>p.id===requested);if(!found)throw new Error('The selected browser profile is not paired. Pair it in the Muon extension.');if(!found.connected)throw new Error(`The ${found.label} browser profile is not connected. Open that profile and check the Muon extension.`);return found;}
  if(profile){const found=all.filter(p=>p.channel===channel&&p.legacyProfile===profile);if(found.length!==1)throw new Error(`Map the saved ${profile} profile to a paired Muon profile in Browser settings.`);if(!found[0].connected)throw new Error(`The ${found[0].label} browser profile is not connected.`);return found[0];}
  const available=all.filter(p=>p.connected&&p.channel===channel);if(available.length===1)return available[0];if(available.length>1)throw new Error('Choose a default paired browser profile in Browser settings.');
  throw new Error('No paired browser profile is connected. Set up the Muon extension in the browser profile you want to use.');
 }
 async connect(profile='',channel='chrome',signal?:AbortSignal,options:BrowserConnectOptions={}){
  const chan=assertChannel(channel),mode=(options.mode||'auto') as BrowserMode,requestedScoped=options.scopeProfile??!!(profile||options.profileId);
  if(!['auto','existing','fresh','extension','cdp'].includes(mode))throw new Error('Choose browser mode auto, existing, fresh or extension.');
  signal?.throwIfAborted();
  if(mode==='fresh')return this.startMcp(`fresh:${chan}`,['--browser',chan,'--caps','vision','--isolated',...(options.headless?['--headless']:[])],signal,'fresh');
  if(mode==='extension'){assertProfile(profile);return this.startMcp(`extension:${chan}:${profile||'last-used'}`,[path.join(path.dirname(require.resolve('@playwright/mcp/package.json')),'cli.js'),'--extension','--browser',chan,...(profile?['--profile-dir-name',profile]:[]),'--caps','vision'],signal,'extension',true);}
  if(mode==='cdp'){
   const endpoint=options.cdpEndpoint?normalizeCdpEndpoint(options.cdpEndpoint):readDevToolsEndpoint(chan);
   if(!endpoint)throw new Error('No local debugging endpoint was found. Launch Chrome/Edge with remote debugging, or use mode existing.');
   if(!await probeOk(endpoint,3000,signal))throw new Error(`The debugging endpoint ${endpoint} is not responding. The browser may have been closed, or its debugging banner was dismissed.`);
   return this.startCdp(endpoint,chan,profile,signal);
  }
  try{
   if(!this.bridge)throw new Error('The Muon browser bridge is unavailable.');await this.bridge.start();const chosen=this.resolveProfile(profile,chan,options.profileId);
   if(this.mode!=='muon'||this.profileId!==chosen.id)await this.close();this.profileId=chosen.id;this.defaultProfileId=chosen.id;this.scopeProfile=requestedScoped;this.scopeChannel=options.scopeChannel?chan:null;this.mode='muon';this.session=`muon:${chosen.id}`;this.usedProfiles.add(chosen.id);this.stopped=false;
   return {connected:true,session:this.session,mode:'muon',profile:chosen,tabs:await this.tabs(signal||new AbortController().signal),verified:true};
  }catch(e){
   if(mode==='existing'||options.requireExisting||requestedScoped||options.scopeChannel||this.stopped||this.bridge?.list().some(p=>p.connected))throw e;
   return this.startMcp(`fresh:${chan}`,['--browser',chan,'--caps','vision','--isolated',...(options.headless?['--headless']:[])],signal,'fresh');
  }
 }
 private startCdp(endpoint:string,channel:BrowserChannel,profile:string,signal?:AbortSignal){
  return this.startMcp(`cdp:${channel}:${profile||'last-used'}@${endpoint}`,['--cdp-endpoint',endpoint,'--caps','vision'],signal,'cdp');
 }
 private async startMcp(session:string,args:string[],signal:AbortSignal|undefined,mode:string,isCliPath=false){
  if(this.client&&this.session===session)return {connected:true,session,mode:this.mode,verified:true};await this.close();
  const env:Record<string,string>={ELECTRON_RUN_AS_NODE:'1'};for(const k of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k]!;
  const client=new Client({name:'muon',version:'0.3.0'});
  const cli=path.join(path.dirname(require.resolve('@playwright/mcp/package.json')),'cli.js');
  const transport=new StdioClientTransport({command:process.execPath,args:isCliPath?args:[cli,...args],env,stderr:'pipe'});
  transport.stderr?.on('data',()=>{});
  this.client=client;
  try{await client.connect(transport,{signal,timeout:45000});signal?.throwIfAborted();const list=await client.listTools({}, {signal,timeout:45000});this.codeTool=list.tools.some(t=>t.name==='browser_run_code_unsafe')?'browser_run_code_unsafe':'browser_run_code';this.session=session;this.mode=mode;const tabs=await this.call('browser_tabs',{action:'list'},signal);return {connected:true,session,mode,tabs,verified:true};}catch(e){await client.close().catch(()=>{});if(this.client===client){this.client=null;this.session='';this.mode='';}throw e;}
 }
 private async call(name:string,args:any,signal?:AbortSignal){if(!this.client)throw Object.assign(new Error('Connect a browser first. Existing profiles use the Muon extension; fresh mode opens an isolated browser.'),{notDispatched:true});const r=await this.client.callTool({name,arguments:args},undefined,{signal,timeout:45000});if(r.isError){const error=Object.assign(new Error((r.content as any[])?.filter(x=>x.type==='text').map(x=>x.text).join('\n')||'Browser operation failed'),{notDispatched:false});error.notDispatched=/MUON_TARGET_MISSING|MUON_PASSWORD_FIELD/.test(error.message);throw error;}return r;}
 private async code(body:string,signal:AbortSignal){const r=await this.call(this.codeTool,{code:`async (page) => { ${body} }`},signal);const text=(r.content as any[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');const result=text.match(/### Result\s*\n([\s\S]*?)(?=\n### |$)/);if(result){try{return JSON.parse(result[1]);}catch{}}return {text};}
 private async extensionCall(method:string,args:any,signal?:AbortSignal,profileId=this.profileId){if(this.stopped)throw Object.assign(new Error('Browser access was stopped by the user.'),{notDispatched:true});if(!this.bridge||!profileId)throw Object.assign(new Error('Connect a paired browser profile first.'),{notDispatched:true});this.usedProfiles.add(profileId);return this.bridge.request(profileId,method,args,signal);}
 private target(){if(this.tabId===null)throw Object.assign(new Error('Open or select a tab first.'),{notDispatched:true});return this.tabId;}
 async observe(args:any,signal:AbortSignal){if(this.mode==='muon')return this.extensionCall('observe',{tabId:this.target()},signal);return this.code(`return {url:page.url(),title:await page.title(),text:(await page.locator('body').innerText()).slice(0,30000),snapshot:await page.locator('body').ariaSnapshot(),observedAt:Date.now()};`,signal);}
 async tabs(signal:AbortSignal,allProfiles=false){
  if(this.mode!=='muon')return this.call('browser_tabs',{action:'list'},signal);
  const profiles=allProfiles?(this.bridge?.list().filter(p=>p.connected)||[]):(this.bridge?.list().filter(p=>p.id===this.profileId)||[]);const results=await Promise.all(profiles.map(async p=>(await this.extensionCall('tabs',{},signal,p.id)).map((t:any)=>({...t,profileId:p.id,profileName:p.label,channel:p.channel}))));const tabs=results.flat().map((t:any,index:number)=>({...t,windowIndex:t.index,index}));this.tabSnapshot=tabs.map((t:any)=>({profileId:t.profileId,id:t.id}));return {tabs,selectedTabId:this.tabId,selectedProfileId:this.profileId};
 }
 async select(index:number|undefined,signal:AbortSignal,tabId?:number,profileId?:string){
  if(this.mode!=='muon'){if(!Number.isInteger(index))throw new Error('Select a tab index.');await this.call('browser_tabs',{action:'select',index},signal);return {selected:index,verified:false};}
  const entry=Number.isInteger(tabId)?{id:tabId!,profileId:profileId||this.profileId}:this.tabSnapshot[index!];if(!entry)throw Object.assign(new Error('List tabs again before selecting one.'),{notDispatched:true});
  const tabs=await this.extensionCall('tabs',{},signal,entry.profileId);if(!tabs.some((t:any)=>t.id===entry.id))throw Object.assign(new Error('That tab was closed; list tabs again.'),{notDispatched:true});this.profileId=entry.profileId;this.tabId=entry.id;return {profileId:this.profileId,tabId:this.tabId,verified:true};
 }
 async open(url:string,signal:AbortSignal,profileId?:string){
  const u=new URL(url);if(!['http:','https:'].includes(u.protocol))throw new Error('Use an HTTP(S) URL');
  if(this.mode!=='muon'){const result=await this.call('browser_tabs',{action:'new',url:u.href},signal);return {result,verified:false};}
  const candidates=profileId?[profileId]:this.scopeProfile?[this.defaultProfileId]:(this.bridge?.list().filter(p=>p.connected&&(!this.scopeChannel||p.channel===this.scopeChannel)).map(p=>p.id)||[]);let matches:{profileId:string;tab:any}[]=[];
  for(const id of candidates){const tabs=await this.extensionCall('tabs',{},signal,id);for(const tab of tabs){try{const current=new URL(tab.url);const exact=current.origin===u.origin&&current.pathname===u.pathname&&current.search===u.search&&current.hash===u.hash;if(exact)matches.push({profileId:id,tab});}catch{}}}
  if(matches.length===1){this.profileId=matches[0].profileId;this.tabId=matches[0].tab.id;return {profileId:this.profileId,tabId:this.tabId,url:matches[0].tab.url,reused:true,verified:true};}
  const destination=profileId||this.defaultProfileId;const opened=await this.extensionCall('open',{url:u.href},signal,destination);this.profileId=destination;this.tabId=opened.tabId;return {...opened,profileId:destination,url:u.href,reused:false};
 }
 async navigate(url:string,signal:AbortSignal){const u=new URL(url);if(!['http:','https:'].includes(u.protocol))throw new Error('Use an HTTP(S) URL');if(this.mode==='muon'){if(this.tabId===null)return this.open(u.href,signal);return this.extensionCall('navigate',{tabId:this.tabId,url:u.href},signal);}return this.code(`await page.goto(${JSON.stringify(u.href)},{waitUntil:'domcontentloaded',timeout:30000}); return {url:page.url(),verified:page.url()===${JSON.stringify(u.href)}};`,signal);}
 async run(source:string,signal:AbortSignal){if(typeof source!=='string'||source.length>50000)throw new Error('Provide a page script of at most 50,000 characters.');if(this.mode==='muon')return this.extensionCall('run',{tabId:this.target(),source},signal);const script=`(async()=>{${source}\n})()`;return this.code(`return {value:await page.evaluate(${JSON.stringify(script)}),verified:false};`,signal);}
 async act(a:any,signal:AbortSignal){
  const role=String(a.role||''),name=String(a.name||'');if(!role||!name)throw new Error('Use an observed accessible role and name');
  if(this.mode==='muon')return this.extensionCall('act',{tabId:this.target(),...a},signal);
  let action='';const value=JSON.stringify(a.value??'');
  switch(a.action){case 'click':action='await target.click();';break;case 'fill':action=`await target.fill(${value}); return {value:await target.inputValue(),verified:(await target.inputValue())===${value}};`;break;case 'press':action=`await target.press(${value});`;break;case 'select':action=`await target.selectOption(${value});`;break;case 'check':action=`await target.setChecked(${a.value===true}); return {checked:await target.isChecked(),verified:(await target.isChecked())===${a.value===true}};`;break;case 'upload':action=`await target.setInputFiles(${value});`;break;default:throw new Error('Unsupported browser action');}
  return this.code(`const target=page.getByRole(${JSON.stringify(role)},{name:${JSON.stringify(name)},exact:true});if(await target.count()!==1)throw new Error('MUON_TARGET_MISSING: Target missing or ambiguous');if(await target.getAttribute('type')==='password')throw new Error('MUON_PASSWORD_FIELD: Enter passwords yourself');${action}return {dispatched:true,verified:false};`,signal);
 }
 async close(){const c=this.client;const wasMuon=this.mode==='muon';this.client=null;this.session='';this.mode='';this.profileId='';this.defaultProfileId='';this.scopeProfile=false;this.scopeChannel=null;this.tabId=null;this.tabSnapshot=[];this.usedProfiles.clear();if(wasMuon)await this.bridge?.release();await c?.close().catch(()=>{});}
 async finishTask(){if(this.mode==='muon')await this.close();}
 async shutdown(){await this.close();await this.bridge?.close();}
}
