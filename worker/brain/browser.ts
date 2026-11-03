import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import {execFile,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import http from 'node:http';
import {BrowserBridge} from './browser-bridge';
import {DevtoolsBrowser} from './browser-devtools';
import {traceBrowser} from './browser-trace';

export type BrowserChannel='chrome'|'msedge';
export type BrowserMode='auto'|'existing'|'fresh'|'extension'|'cdp'|'devtools';
export interface BrowserConnectOptions {mode?:BrowserMode|string;cdpEndpoint?:string;headless?:boolean;profileId?:string;requireExisting?:boolean;scopeProfile?:boolean;scopeChannel?:boolean;}
export interface BrowserProfileInfo {channel:BrowserChannel;profile:string;name:string;userDataDir:string;running:boolean|null;debuggable:boolean;cdpEndpoint:string|null;available:boolean;}
export type BrowserProfile={id:string;installationId:string;channel:BrowserChannel;profile:string;name:string;installedName:string;paired:boolean;connected:boolean;running:boolean|null;available:boolean|null;mapped:boolean};
type NativeCall=(op:string,args?:any,timeout?:number)=>Promise<any>;
type BrowserAdapterOptions={discover?:()=>Promise<BrowserProfileInfo[]>;launch?:(channel:BrowserChannel,profile:string,url?:string,newWindow?:boolean)=>Promise<void>;connectionTimeoutMs?:number;native?:NativeCall;debugReady?:(channel:BrowserChannel,signal:AbortSignal)=>Promise<boolean>;createDebug?:()=>DevtoolsBrowser};
function before(message:string){return Object.assign(new Error(message),{notDispatched:true});}
function offline(message:string){return Object.assign(before(message),{code:'BROWSER_PROFILE_OFFLINE'});}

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
function installedPlaywrightChromium(){
 if(process.platform!=='win32')return null;
 const configured=process.env.PLAYWRIGHT_BROWSERS_PATH;const roots=[...(configured&&configured!=='0'?[configured]:[]),path.join(localAppData(),'ms-playwright')];
 for(const root of roots){let dirs:string[];try{dirs=fs.readdirSync(root).filter(name=>/^chromium-\d+$/.test(name)).sort((a,b)=>Number(b.slice(9))-Number(a.slice(9)));}catch{continue;}
  for(const dir of dirs)for(const executable of ['chrome-win64','chrome-win']){const candidate=path.join(root,dir,executable,'chrome.exe');if(fs.existsSync(candidate))return candidate;}
 }
 return null;
}
function freshArguments(headless?:boolean){const executable=installedPlaywrightChromium();return ['--browser','chromium','--caps','vision','--isolated',...(executable?['--executable-path',executable]:[]),...(headless?['--headless']:[])];}
export function browserRunning(channel:BrowserChannel):Promise<boolean>{
 if(process.platform!=='win32')return Promise.resolve(false);
 return new Promise(resolve=>{execFile('tasklist.exe',['/FI',`IMAGENAME eq ${imageName(channel)}`,'/NH'],{timeout:10000,windowsHide:true},(error,stdout)=>resolve(!error&&stdout.toLowerCase().includes(imageName(channel))));});
}
export async function listBrowserProfiles():Promise<BrowserProfileInfo[]>{
 const out:BrowserProfileInfo[]=[];
 for(const channel of CHANNELS){
  const userDataDir=browserUserDataDir(channel),running=await browserRunning(channel)?null:false,debuggable=false,discovered=null,available=!!browserExecutable(channel);
  const names=new Map<string,string>();
  try{const state=JSON.parse(await fsp.readFile(path.join(userDataDir,'Local State'),'utf8'));for(const [dir,info] of Object.entries<any>(state?.profile?.info_cache||{}))if(info?.name)names.set(dir,String(info.name));}catch{}
  let dirs=[...names.keys()];
  if(!dirs.length){try{dirs=(await fsp.readdir(userDataDir,{withFileTypes:true})).filter(e=>e.isDirectory()&&/^(Default|Profile \d+)$/.test(e.name)).map(e=>e.name);}catch{}}
  dirs.sort((a,b)=>a==='Default'?-1:b==='Default'?1:a.localeCompare(b,undefined,{numeric:true}));
  for(const profile of dirs)if(profile!=='.'&&profile!=='..'&&path.basename(profile)===profile&&!/[\\/]/.test(profile))out.push({channel,profile,name:names.get(profile)||profile,userDataDir,running,debuggable,cdpEndpoint:debuggable?discovered:null,available});
 }
 return out;
}
export function installedProfileId(profile:Pick<BrowserProfileInfo,'channel'|'profile'|'userDataDir'>){
 const key=[profile.channel,path.resolve(profile.userDataDir).toLowerCase(),profile.profile.toLowerCase()].join('\0');
 return `installed:${profile.channel}:${createHash('sha256').update(key).digest('hex').slice(0,32)}`;
}
export async function launchBrowserProfile(channel:BrowserChannel,profile:string,url?:string,newWindow=false){
 const exe=browserExecutable(channel);if(!exe)throw before(`Install ${channel==='chrome'?'Chrome':'Edge'} before opening this profile.`);
 if(!profile||profile==='.'||profile==='..'||path.basename(profile)!==profile||/[\\/]/.test(profile))throw before('Choose an installed browser profile.');
 if(url){const allowed=url.startsWith('http://127.0.0.1:')||url===(channel==='chrome'?'chrome://inspect/#remote-debugging':'edge://inspect/#remote-debugging');if(!allowed)throw before('Unsupported browser setup address.');}
 await new Promise<void>((resolve,reject)=>{const child=spawn(exe,[`--profile-directory=${profile}`,...(newWindow?['--new-window']:[]),...(url?[url]:[])],{detached:true,windowsHide:true,stdio:'ignore'});child.once('error',()=>reject(before('The browser profile could not be opened.')));child.once('spawn',()=>{child.unref();resolve();});});
}

/** Screen capture is read-only and should not stall recovery for 45 seconds. */
export const browserOperationTimeout=(method:string)=>method==='capture'?15000:45000;

/** Compatibility for an already-loaded bridge which cannot fill rich text. */
export function contentEditableProgram(role:string,name:string,value?:string,expectedUrl?:string){
 const editing=value!==undefined;
 return `if(${JSON.stringify(expectedUrl??'')}&&location.href!==${JSON.stringify(expectedUrl??'')})throw new Error('MUON_RICH_TARGET_MISSING: Editable page changed');const role=${JSON.stringify(role)},name=${JSON.stringify(name)};const label=el=>el.getAttribute('aria-label')||(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim()||el.getAttribute('title')||'';const found=[...document.querySelectorAll('[role]')].filter(el=>el.getAttribute('role')===role&&el.isContentEditable&&label(el)===name&&el.getClientRects().length&&el.getAttribute('aria-disabled')!=='true'&&el.getAttribute('aria-readonly')!=='true');if(found.length!==1)${editing?"throw new Error('MUON_RICH_TARGET_MISSING: Editable target missing or ambiguous');":"return null;"}const el=found[0];${editing?`el.focus();const range=document.createRange();range.selectNodeContents(el);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);if(!document.execCommand('insertText',false,${JSON.stringify(value)}))throw new Error('Rich text insertion was not confirmed.');return {dispatched:true};`:'return el.innerText;'}`;
}
/** Use browser text input for controlled fields on an older loaded bridge. */
export function plainEditableProgram(role:string,name:string,value:string,expectedUrl:string,bounds?:any){
 const box=bounds&&[bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)?{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height}:null;
 return `if(location.href!==${JSON.stringify(expectedUrl)})throw new Error('MUON_PLAIN_TARGET_MISSING: Editable page changed');const role=${JSON.stringify(role)},name=${JSON.stringify(name)},box=${JSON.stringify(box)};const label=el=>el.getAttribute('aria-label')||(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim()||[...(el.labels||[])].map(x=>x.innerText?.trim()||'').join(' ').trim()||el.getAttribute('placeholder')||el.getAttribute('title')||'';const actualRole=el=>el.getAttribute('role')||(el.tagName==='TEXTAREA'?'textbox':el.type==='search'?'searchbox':el.type==='number'?'spinbutton':['text','email','url','tel'].includes(el.type)?'textbox':'');const sameBox=el=>{if(!box)return false;const b=el.getBoundingClientRect(),cx=b.x+b.width/2,cy=b.y+b.height/2;return Math.abs(cx-(box.x+box.width/2))<=4&&Math.abs(cy-(box.y+box.height/2))<=4&&box.x>=b.x-1&&box.y>=b.y-1&&box.x+box.width<=b.right+1&&box.y+box.height<=b.bottom+1&&b.width-box.width<=32&&b.height-box.height<=32};const found=[...document.querySelectorAll('input,textarea')].filter(el=>(actualRole(el)===role||role==='combobox'&&el.tagName==='INPUT'&&sameBox(el))&&label(el)===name&&el.getClientRects().length&&!el.disabled&&!el.readOnly&&el.type!=='password'&&el.getAttribute('aria-disabled')!=='true'&&el.getAttribute('aria-readonly')!=='true');if(found.length!==1)throw new Error('MUON_PLAIN_TARGET_MISSING: Editable target missing or ambiguous');const el=found[0];el.focus();el.select();if(!document.execCommand('insertText',false,${JSON.stringify(value)}))throw new Error('Text insertion was not confirmed.');return {dispatched:true};`;
}
/** Read selection from a uniquely identified tab on an older loaded bridge. */
export function tabSelectionProgram(name:string,expectedUrl:string){
 return `if(location.href!==${JSON.stringify(expectedUrl)})throw new Error('MUON_RICH_TARGET_MISSING: Tab page changed');const name=${JSON.stringify(name)};const label=el=>el.getAttribute('aria-label')||(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim()||el.innerText?.trim()||'';const found=[...document.querySelectorAll('[role="tab"]')].filter(el=>label(el)===name&&el.getClientRects().length);if(found.length!==1)return null;const value=found[0].getAttribute('aria-selected');return value==='true'?true:value==='false'?false:null;`;
}
/** Inspect a disabled control on a previously loaded bridge that rejects it. */
export function disabledElementProgram(role:string,name:string,expectedUrl:string){
 return `if(location.href!==${JSON.stringify(expectedUrl)})throw new Error('MUON_DISABLED_TARGET_MISSING: Page changed');const role=${JSON.stringify(role)},name=${JSON.stringify(name)};const label=el=>el.getAttribute('aria-label')||(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim()||[...(el.labels||[])].map(x=>x.innerText?.trim()||'').join(' ').trim()||el.getAttribute('placeholder')||el.getAttribute('title')||el.innerText?.trim()||'';const actualRole=el=>el.getAttribute('role')||(el.tagName==='BUTTON'?'button':el.tagName==='TEXTAREA'?'textbox':el.tagName==='SELECT'?'combobox':el.type==='search'?'searchbox':el.type==='number'?'spinbutton':['text','email','url','tel'].includes(el.type)?'textbox':'');const found=[...document.querySelectorAll('input,textarea,select,button,[role]')].filter(el=>actualRole(el)===role&&label(el)===name&&el.getClientRects().length&&(el.disabled||el.getAttribute('aria-disabled')==='true'));if(found.length!==1)throw new Error('MUON_DISABLED_TARGET_MISSING: Disabled target missing or ambiguous');const el=found[0];if(el.type==='password')throw new Error('MUON_PASSWORD_FIELD: Enter passwords yourself.');const b=el.getBoundingClientRect();if(b.width<=0||b.height<=0)throw new Error('MUON_DISABLED_TARGET_MISSING: Disabled target is not visible');return {role,name,value:el.isContentEditable?el.innerText:typeof el.value==='string'?el.value:null,disabled:true,bounds:{x:b.x,y:b.y,width:b.width,height:b.height},url:location.href,observedAt:Date.now()};`;
}
/** Inspect only input metadata near an already observed accessible target. */
export function inputCandidatesProgram(expectedUrl:string,bounds:any){
 if(!bounds||![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)||bounds.width<=0||bounds.height<=0)throw new Error('A current input target is required.');
 return `if(location.href!==${JSON.stringify(expectedUrl)})throw new Error('MUON_INPUT_TARGET_MISSING: Page changed');const box=${JSON.stringify({x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height})},cx=box.x+box.width/2,cy=box.y+box.height/2;const result=[...document.querySelectorAll('input,textarea,[contenteditable="true"]')].flatMap(el=>{const b=el.getBoundingClientRect();if(!b.width||!b.height||Math.abs(b.x+b.width/2-cx)>Math.max(24,(b.width+box.width)/2)||Math.abs(b.y+b.height/2-cy)>Math.max(24,(b.height+box.height)/2)||el.type==='password')return [];const labelled=(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim();return [{tag:el.tagName.toLowerCase(),type:String(el.type||''),role:el.getAttribute('role')||'',ariaLabel:el.getAttribute('aria-label')||'',labelledBy:labelled.slice(0,120),placeholder:el.getAttribute('placeholder')||'',disabled:!!el.disabled||el.getAttribute('aria-disabled')==='true',readOnly:!!el.readOnly||el.getAttribute('aria-readonly')==='true',focused:el===document.activeElement,contentEditable:!!el.isContentEditable,bounds:{x:b.x,y:b.y,width:b.width,height:b.height}}];});return {candidates:result.slice(0,16),truncated:result.length>16,url:location.href};`;
}
/** Read only the toggle state of one uniquely observed semantic control. */
export function controlStateProgram(expectedUrl:string,role:string,name:string,bounds:any){
 if(!['button','tab','combobox'].includes(role)||!name||!bounds||![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)||bounds.width<=0||bounds.height<=0)throw new Error('A current semantic control is required.');
 return `if(location.href!==${JSON.stringify(expectedUrl)})throw new Error('MUON_CONTROL_STATE_MISSING: Page changed');const expected=${JSON.stringify(bounds)},role=${JSON.stringify(role)},name=${JSON.stringify(name)};const matches=[...document.querySelectorAll('button,[role]')].filter(el=>{const b=el.getBoundingClientRect(),actual=el.getAttribute('role')||(el.tagName==='BUTTON'?'button':''),ids=(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean),label=el.getAttribute('aria-label')||ids.map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim()||el.getAttribute('title')||el.textContent?.trim()||'';return actual===role&&label===name&&el.getAttribute('aria-hidden')!=='true'&&b.left<=expected.x+3&&b.top<=expected.y+3&&b.right>=expected.x+expected.width-3&&b.bottom>=expected.y+expected.height-3&&b.width<=Math.max(expected.width*6,120)&&b.height<=Math.max(expected.height*6,120)});if(matches.length!==1)throw new Error('MUON_CONTROL_STATE_MISSING: Target missing or ambiguous');const el=matches[0],state=key=>el.getAttribute(key)==='true'?true:el.getAttribute(key)==='false'?false:null;return {expanded:state('aria-expanded'),pressed:state('aria-pressed'),selected:state('aria-selected'),url:location.href};`;
}

export class BrowserAdapter {
 private client:Client|null=null;private devtools:DevtoolsBrowser|null=null;private codeTool='';private session='';private sessionArgs='';private mode='';private profileId='';private defaultProfileId='';private scopeProfile=false;private scopeChannel:BrowserChannel|null=null;private tabId:number|null=null;private tabSnapshot:{profileId:string;id:number}[]=[];private usedProfiles=new Set<string>();private newlyLaunched=new Set<string>();private stopped=false;
 private pendingProbe:{profile:BrowserProfile;url:string;title:string;server:http.Server;handle:number;pid:number;setupOpened:boolean}|null=null;
 private desktopTarget:{profile:BrowserProfile;handle:number;pid:number}|null=null;private debugUsed=false;private taskId='';
 readonly bridge:BrowserBridge|null;onUserStop:(()=>void)|null=null;onProgress:((message:string)=>void)|null=null;onDesktopActivity:(()=>Promise<void>)|null=null;
 constructor(private dataDir?:string,private options:BrowserAdapterOptions={}){this.bridge=dataDir?new BrowserBridge(dataDir):null;if(this.bridge)this.bridge.onStop=(profileId)=>{if(this.mode==='muon'&&this.usedProfiles.has(profileId)){this.stopped=true;this.onUserStop?.();}};}
 async initializeBridge(){await this.bridge?.start();}
 async discoverProfiles(){return (this.options.discover||listBrowserProfiles)();}
 beginTask(taskId=''){this.stopped=false;this.debugUsed=false;this.taskId=taskId;}
 private trace(event:string,fields:{profileId?:string;driver?:string;phase?:string;reason?:string;durationMs?:number}={}){traceBrowser(this.dataDir,{event,taskId:this.taskId,...fields});}
 get connected(){return this.mode==='desktop'?!!this.desktopTarget:this.mode==='muon'?!!this.profileId&&!!this.bridge?.has(this.profileId):this.mode==='devtools'?!!this.devtools&&!!this.session:!!this.client&&!!this.session;}
 get sessionInfo(){return {connected:this.connected,session:this.session,mode:this.mode,profileId:this.profileId,tabId:this.tabId,taskActive:this.mode!=='devtools'||this.debugUsed};}
 private activeDebug(){if(!this.devtools||!this.debugUsed)throw before('Select the browser profile for this task before using its tabs.');return this.devtools;}
 async listProfiles(){
  const installed=await this.discoverProfiles(),paired=this.bridge?.list()||[];
  return [...paired.map(p=>{const found=installed.find(i=>i.channel===p.channel&&i.profile===p.legacyProfile);return {id:p.id,installationId:found?installedProfileId(found):'',channel:p.channel,profile:p.legacyProfile||'',name:p.label,installedName:found?.name||'',paired:true,connected:p.connected,running:p.connected?true:found?.running??null,available:p.legacyProfile?!!found?.available:null,mapped:!!found};}),...installed.filter(p=>!paired.some(q=>q.channel===p.channel&&q.legacyProfile===p.profile)).map(p=>({id:installedProfileId(p),installationId:installedProfileId(p),channel:p.channel,profile:p.profile,name:p.name,installedName:p.name,paired:false,connected:false,running:p.running,available:p.available,mapped:false}))];
 }
 private async closeProbe(){
  const probe=this.pendingProbe;this.pendingProbe=null;if(!probe)return;
  probe.server.closeAllConnections?.();await new Promise<void>(resolve=>probe.server.close(()=>resolve()));
 }
 private async waitForProbeWindow(title:string,channel:BrowserChannel,signal:AbortSignal){
  if(!this.options.native)throw before('Windows browser controls are unavailable; cannot verify the selected profile.');
  const deadline=Date.now()+(this.options.connectionTimeoutMs||20000);
  while(Date.now()<deadline){signal.throwIfAborted();const result=await this.options.native('browserChallenge',{title,channel});if(result?.handle&&result?.pid)return result;await new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,150);function done(){signal.removeEventListener('abort',abort);resolve();}function abort(){clearTimeout(timer);reject(signal.reason||new Error('Cancelled'));}signal.addEventListener('abort',abort,{once:true});});}
  throw before('The selected profile opened, but Muon could not identify its browser window.');
 }
 private async prepareProbe(profile:BrowserProfile,signal:AbortSignal){
  if(this.pendingProbe?.profile.id===profile.id)return this.pendingProbe;
  await this.closeProbe();signal.throwIfAborted();
  if(!profile.profile||!profile.available)throw before('This browser profile cannot be opened. Check Diagnostics.');
  const token=randomBytes(18).toString('hex'),title=`Muon browser check ${token}`;
  const server=http.createServer((request,response)=>{if(request.url!==`/${token}`){response.writeHead(404);response.end();return;}response.setHeader('Content-Type','text/html; charset=utf-8');response.setHeader('Cache-Control','no-store');response.end(`<!doctype html><title>${title}</title><p>Muon is checking this browser profile.</p>`);});
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw before('Could not start the local browser check.');}
  const url=`http://127.0.0.1:${address.port}/${token}`;const start=Date.now();
  try{
   this.trace('profile.launch',{profileId:profile.id,driver:'desktop',phase:'start'});
   await (this.options.launch||launchBrowserProfile)(profile.channel,profile.profile,url,true);signal.throwIfAborted();
   const window=await this.waitForProbeWindow(title,profile.channel,signal);
   this.pendingProbe={profile,url,title,server,handle:window.handle,pid:window.pid,setupOpened:false};
   this.trace('profile.launch',{profileId:profile.id,driver:'desktop',phase:'verified',durationMs:Date.now()-start});return this.pendingProbe;
  }catch(error){server.closeAllConnections?.();await new Promise<void>(resolve=>server.close(()=>resolve()));throw error;}
 }
 private async debuggingReady(channel:BrowserChannel,signal:AbortSignal){
  if(this.options.debugReady)return this.options.debugReady(channel,signal);
  const endpoint=readDevToolsEndpoint(channel);return !!endpoint&&await probeOk(endpoint,1000,signal);
 }
 private setupRequired(profile:BrowserProfile){
  const browser=profile.channel==='chrome'?'Chrome':'Edge';
  const settings=profile.channel==='chrome'?'chrome://inspect/#remote-debugging':'edge://inspect/#remote-debugging';
  return Object.assign(before(`In the ${browser} window Muon opened for ${profile.name}, open ${settings} and enable remote debugging, then choose Continue. When ${browser} asks, allow the connection. You can use visible controls instead.`),{code:'BROWSER_DEBUG_SETUP',profileId:profile.id});
 }
 private async desktopOpen(profile:BrowserProfile,url:string,signal:AbortSignal){
  const probe=this.pendingProbe;if(!probe||probe.profile.id!==profile.id||!this.options.native)throw before('Muon could not identify the requested profile window.');
  signal.throwIfAborted();await this.close(true);
  this.desktopTarget={profile,handle:probe.handle,pid:probe.pid};this.profileId=profile.id;this.mode='desktop';this.session=`desktop:${profile.id}`;
  await this.onDesktopActivity?.();signal.throwIfAborted();
  this.trace('desktop.navigate',{profileId:profile.id,driver:'desktop',phase:'dispatch'});
  try{const result=await this.options.native('browserNavigate',{handle:probe.handle,pid:probe.pid,url});return {...result,profileId:profile.id,mode:'desktop',verified:false};}
  finally{await this.closeProbe();}
 }
 async openProfile(profile:BrowserProfile,url:string,signal:AbortSignal,decision?:'continue'|'desktop'){
  signal.throwIfAborted();this.trace('route.start',{profileId:profile.id,phase:'start'});
  if(decision!=='desktop'&&this.mode==='devtools'&&this.connected&&this.profileId===profile.id){this.debugUsed=true;this.trace('route.reuse',{profileId:profile.id,driver:'debugging'});return this.open(url,signal);}
  if(profile.paired&&profile.connected){await this.connect('',profile.channel,signal,{mode:'existing',profileId:profile.id,scopeProfile:true,requireExisting:true});return this.open(url,signal,profile.id);}
  if(profile.paired&&profile.mapped&&!this.pendingProbe){
   try{await this.connect('',profile.channel,signal,{mode:'existing',profileId:profile.id,scopeProfile:true,requireExisting:true});return this.open(url,signal,profile.id);}
   catch(error:any){signal.throwIfAborted();if(this.stopped||!error.notDispatched)throw error;this.trace('route.fallback',{profileId:profile.id,driver:'extension',reason:'not-connected'});}
  }
  const probe=await this.prepareProbe(profile,signal);
  if(decision==='desktop')return this.desktopOpen(profile,url,signal);
  if(decision!=='continue'&&!await this.debuggingReady(profile.channel,signal)){
   if(!probe.setupOpened){const settings=profile.channel==='chrome'?'chrome://inspect/#remote-debugging':'edge://inspect/#remote-debugging';await (this.options.launch||launchBrowserProfile)(profile.channel,profile.profile,settings,false);probe.setupOpened=true;}
   this.trace('debug.setup',{profileId:profile.id,driver:'debugging',phase:'waiting'});throw this.setupRequired(profile);
  }
  signal.throwIfAborted();this.onProgress?.('Allow Muon’s connection in the browser if it asks.');
  const debug=this.options.createDebug?.()||new DevtoolsBrowser();await this.close(true);this.devtools=debug;this.mode='devtools';this.session=`devtools:${profile.channel}`;this.debugUsed=true;
  debug.onDisconnect=()=>{if(this.devtools===debug){const inUse=this.debugUsed;this.stopped=true;this.devtools=null;this.mode='';this.session='';this.profileId='';this.trace('debug.stopped',{profileId:profile.id,driver:'debugging'});if(inUse)this.onUserStop?.();}};
  try{
   const installed=(await this.discoverProfiles()).find(p=>p.channel===profile.channel&&p.profile===profile.profile);if(!installed)throw before('The selected browser profile is no longer available.');
   const started=Date.now();await debug.connect(profile.channel,installed.userDataDir,signal);signal.throwIfAborted();if(this.stopped)throw before('Browser access was stopped.');
   const tabs=await debug.tabs(signal);const matches=tabs.tabs.filter((tab:any)=>tab.url===probe.url);
   if(matches.length!==1){this.trace('identity.mismatch',{profileId:profile.id,driver:'debugging'});await debug.close();this.devtools=null;this.mode='';this.session='';return this.desktopOpen(profile,url,signal);}
   this.profileId=profile.id;this.trace('identity.verified',{profileId:profile.id,driver:'debugging',durationMs:Date.now()-started});
   await this.closeProbe();return this.open(url,signal);
  }catch(error:any){
   if(signal.aborted||this.stopped)throw error;
   if(this.devtools===debug){await debug.close();this.devtools=null;this.mode='';this.session='';}
   if(!error.notDispatched)throw error;
   this.trace('route.fallback',{profileId:profile.id,driver:'debugging',reason:'unavailable'});return this.desktopOpen(profile,url,signal);
  }
 }
 private resolveProfile(profile:string,channel:BrowserChannel,profileId?:string){
  const all=this.bridge?.list()||[];const requested=profileId||(/^[0-9a-f-]{36}$/.test(profile)?profile:'');
  if(requested){const found=all.find(p=>p.id===requested);if(!found)throw before('The selected browser profile is not paired. Pair it in the Muon extension.');return found;}
  if(profile){const found=all.filter(p=>p.channel===channel&&p.legacyProfile===profile);if(found.length!==1)throw before(`Map the saved ${profile} profile to a paired Muon profile in Diagnostics.`);return found[0];}
  const available=all.filter(p=>p.connected&&p.channel===channel);if(available.length===1)return available[0];if(available.length>1)throw before('Resolve which paired browser profile this task should use.');
  throw before('No paired browser profile is connected. Set up the Muon extension in the browser profile you want to use.');
 }
 private async ensureConnected(chosen:{id:string;label:string;channel:BrowserChannel;legacyProfile?:string;connected:boolean},signal?:AbortSignal){
  if(chosen.connected)return;signal?.throwIfAborted();
  if(!chosen.legacyProfile)throw offline(`The ${chosen.label} profile is offline. Use Diagnostics to link it to the correct installed profile so Muon can open it.`);
  const installed=await this.discoverProfiles();const profile=installed.find(p=>p.channel===chosen.channel&&p.profile===chosen.legacyProfile);
  if(!profile||!profile.available)throw offline(`The ${chosen.label} browser profile is not available on this computer.`);
  if(profile.running===true)throw offline(`The ${chosen.label} browser profile is open but its Muon extension is not connected. Check the extension in that profile.`);
  const launch=this.options.launch||launchBrowserProfile;await launch(chosen.channel,chosen.legacyProfile);this.newlyLaunched.add(chosen.id);const deadline=Date.now()+(this.options.connectionTimeoutMs||20000);
  while(Date.now()<deadline){signal?.throwIfAborted();if(this.bridge?.has(chosen.id))return;await new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,150);function done(){signal?.removeEventListener('abort',abort);resolve();}function abort(){clearTimeout(timer);reject(signal?.reason||new Error('Cancelled'));}signal?.addEventListener('abort',abort,{once:true});});}
  throw offline(`Muon opened the ${chosen.label} profile, but its extension did not connect. Check that the extension is enabled and paired in that profile.`);
 }
 async connect(profile='',channel='chrome',signal?:AbortSignal,options:BrowserConnectOptions={}){
  const chan=assertChannel(channel),mode=(options.mode||'auto') as BrowserMode,requestedScoped=options.scopeProfile??!!(profile||options.profileId);
  if(!['auto','existing','fresh','extension','cdp','devtools'].includes(mode))throw before('Choose a supported browser mode.');
  signal?.throwIfAborted();
  if(mode==='fresh'){
   if(options.requireExisting===true)throw before('A fresh browser has no saved login. Choose a paired profile for this task.');
   // The bundled Chromium does not inherit Edge's Windows account sign-in.
   return this.startMcp('fresh:chromium',freshArguments(options.headless),signal,'fresh');
  }
  if(mode==='extension'){assertProfile(profile);return this.startMcp(`extension:${chan}:${profile||'last-used'}`,[path.join(path.dirname(require.resolve('@playwright/mcp/package.json')),'cli.js'),'--extension','--browser',chan,...(profile?['--profile-dir-name',profile]:[]),'--caps','vision'],signal,'extension',true);}
  if(mode==='devtools'){
   if(profile||options.profileId)throw before('Browser debugging cannot verify a named profile. Use the paired extension for that profile.');
   await this.close();const debug=new DevtoolsBrowser();this.devtools=debug;debug.onDisconnect=()=>{if(this.devtools===debug&&this.mode==='devtools'){this.stopped=true;this.onUserStop?.();}};
   try{const result=await debug.connect(chan,browserUserDataDir(chan),signal);this.mode='devtools';this.session=`devtools:${chan}`;this.debugUsed=true;this.stopped=false;return {...result,session:this.session};}catch(e){if(this.devtools===debug)this.devtools=null;throw e;}
  }
  if(mode==='cdp'){
   const endpoint=options.cdpEndpoint?normalizeCdpEndpoint(options.cdpEndpoint):readDevToolsEndpoint(chan);
   if(!endpoint)throw before('No local debugging endpoint was found. Launch Chrome/Edge with remote debugging, or use a paired profile.');
   if(!await probeOk(endpoint,3000,signal)){signal?.throwIfAborted();throw before(`The debugging endpoint ${endpoint} is not responding. The browser may have been closed, or its debugging banner was dismissed.`);}
   return this.startCdp(endpoint,chan,profile,signal);
  }
  try{
   if(!this.bridge)throw before('The Muon browser bridge is unavailable.');await this.bridge.start();const chosen=this.resolveProfile(profile,chan,options.profileId);await this.ensureConnected(chosen,signal);
   if(this.mode!=='muon'||this.profileId!==chosen.id)await this.close();this.profileId=chosen.id;this.defaultProfileId=chosen.id;this.scopeProfile=requestedScoped;this.scopeChannel=options.scopeChannel?chan:null;this.mode='muon';this.session=`muon:${chosen.id}`;this.usedProfiles.add(chosen.id);this.stopped=false;
   return {connected:true,session:this.session,mode:'muon',profile:{...chosen,connected:true},tabs:await this.tabs(signal||new AbortController().signal),verified:true};
  }catch(e){
   signal?.throwIfAborted();
   if(mode==='existing'||options.requireExisting||requestedScoped||options.scopeChannel||this.stopped||this.bridge?.list().some(p=>p.connected))throw e;
   return this.startMcp('fresh:chromium',freshArguments(options.headless),signal,'fresh');
  }
 }
 private startCdp(endpoint:string,channel:BrowserChannel,profile:string,signal?:AbortSignal){
  return this.startMcp(`cdp:${channel}:${profile||'last-used'}@${endpoint}`,['--cdp-endpoint',endpoint,'--caps','vision'],signal,'cdp');
 }
 private async startMcp(session:string,args:string[],signal:AbortSignal|undefined,mode:string,isCliPath=false){
  const sessionArgs=JSON.stringify(args);if(this.client&&this.session===session&&this.sessionArgs===sessionArgs)return {connected:true,session,mode:this.mode,verified:true};await this.close();
  const env:Record<string,string>={ELECTRON_RUN_AS_NODE:'1'};for(const k of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k]!;
  const client=new Client({name:'muon',version:'0.3.0'});
  const cli=path.join(path.dirname(require.resolve('@playwright/mcp/package.json')),'cli.js');
  const transport=new StdioClientTransport({command:process.execPath,args:isCliPath?args:[cli,...args],env,stderr:'pipe'});
  transport.stderr?.on('data',()=>{});
  this.client=client;
  try{await client.connect(transport,{signal,timeout:45000});signal?.throwIfAborted();const list=await client.listTools({}, {signal,timeout:45000});this.codeTool=list.tools.some(t=>t.name==='browser_run_code_unsafe')?'browser_run_code_unsafe':'browser_run_code';this.session=session;this.sessionArgs=sessionArgs;this.mode=mode;const tabs=await this.call('browser_tabs',{action:'list'},signal);return {connected:true,session,mode,tabs,verified:true};}catch(e){await client.close().catch(()=>{});if(this.client===client){this.client=null;this.session='';this.sessionArgs='';this.mode='';}throw e;}
 }
 private async call(name:string,args:any,signal?:AbortSignal){if(!this.client)throw Object.assign(new Error('Connect a browser first. Existing profiles use the Muon extension; fresh mode opens an isolated browser.'),{notDispatched:true});const r=await this.client.callTool({name,arguments:args},undefined,{signal,timeout:45000});if(r.isError){const error=Object.assign(new Error((r.content as any[])?.filter(x=>x.type==='text').map(x=>x.text).join('\n')||'Browser operation failed'),{notDispatched:false});error.notDispatched=/MUON_TARGET_MISSING|MUON_PASSWORD_FIELD/.test(error.message);throw error;}return r;}
 private async code(body:string,signal:AbortSignal){const r=await this.call(this.codeTool,{code:`async (page) => { ${body} }`},signal);const text=(r.content as any[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');const result=text.match(/### Result\s*\n([\s\S]*?)(?=\n### |$)/);if(result){try{return JSON.parse(result[1]);}catch{}}return {text};}
 private async extensionCall(method:string,args:any,signal?:AbortSignal,profileId=this.profileId){if(this.stopped)throw Object.assign(new Error('Browser access was stopped by the user.'),{notDispatched:true});if(!this.bridge||!profileId)throw Object.assign(new Error('Connect a paired browser profile first.'),{notDispatched:true});this.usedProfiles.add(profileId);return this.bridge.request(profileId,method,args,signal,browserOperationTimeout(method));}
 private target(){if(this.tabId===null)throw Object.assign(new Error('Open or select a tab first.'),{notDispatched:true});return this.tabId;}
 async observe(args:any,signal:AbortSignal){let result:any;if(this.mode==='desktop'){
  signal.throwIfAborted();const target=this.desktopTarget;if(!target||!this.options.native)throw before('The selected browser window is unavailable.');await this.onDesktopActivity?.();
  const view=await this.options.native('inspect',{handle:target.handle,pid:target.pid});const controls=Array.isArray(view.controls)?view.controls:[];
  result={title:view.title,text:controls.map((c:any)=>c.name).filter(Boolean).join('\n').slice(0,30000),snapshot:controls,handle:target.handle,profileId:target.profile.id,observedAt:Date.now(),route:'desktop'};
 }else if(this.mode==='muon'){const tabId=this.target();result={...await this.extensionCall('observe',{tabId},signal),profileId:this.profileId,tabId};}else if(this.mode==='devtools')result=await this.activeDebug().observe(signal);else result=await this.code(`return {url:page.url(),title:await page.title(),text:(await page.locator('body').innerText()).slice(0,30000),snapshot:await page.locator('body').ariaSnapshot(),observedAt:Date.now()};`,signal);
 const title=String(result?.title||''),text=String(result?.text||'');return {...result,securityChallenge:/^just a moment[.!…\s]*$/i.test(title)&&/security|verification|verify you are human/i.test(text)};}
 private visualCall(method:string,args:any,signal:AbortSignal){if(this.mode!=='muon')throw before('This browser observation or pointer operation requires the paired Muon extension.');return this.extensionCall(method,{tabId:this.target(),...args},signal);}
 async capture(signal:AbortSignal){return this.visualCall('capture',{},signal);}
 async pointer(args:any,signal:AbortSignal){return this.visualCall('pointer',args,signal);}
 async media(args:any,signal:AbortSignal){if(this.mode==='muon')return this.visualCall('media',args,signal);if(!['fresh','extension','cdp','devtools'].includes(this.mode))throw before('Media inspection requires a connected browser route.');const sampleMs=Math.max(0,Math.min(3000,Number(args.sampleMs)||0));const source=`const read=()=>{const v=[...document.querySelectorAll('video')].sort((a,b)=>b.getBoundingClientRect().width*b.getBoundingClientRect().height-a.getBoundingClientRect().width*a.getBoundingClientRect().height)[0];const youtube=/(^|\\.)youtube\\.com$/.test(location.hostname);return {url:location.href,title:document.querySelector('ytd-watch-metadata h1')?.innerText?.trim()||document.title,channel:document.querySelector('ytd-video-owner-renderer #channel-name a, ytd-watch-metadata #channel-name a')?.textContent?.trim()||'',videoId:new URL(location.href).searchParams.get('v')||'',present:!!v,muted:v?.muted??null,paused:v?.paused??true,currentTime:v?.currentTime??0,readyState:v?.readyState??0,error:v?.error?.code??null,adPlaying:youtube?!!document.querySelector('.ad-showing,.ad-interrupting,.ytp-ad-player-overlay'):null}};const first=read();if(${sampleMs})await new Promise(r=>setTimeout(r,${sampleMs}));const second=read(),advancedBy=Math.max(0,second.currentTime-first.currentTime);return {...second,advancedBy,playing:${sampleMs}>=1000&&advancedBy>=1&&!first.paused&&!second.paused&&first.readyState>=2&&second.readyState>=2&&first.error===null&&second.error===null&&first.adPlaying===false&&second.adPlaying===false&&!!first.videoId&&first.videoId===second.videoId&&first.url===second.url,observedAt:Date.now()};`;if(this.mode==='devtools')return (await this.activeDebug().run(source,signal)).value;const script=`(async()=>{${source}})()`;return this.code(`return await page.evaluate(${JSON.stringify(script)});`,signal);}
 async mediaControl(args:any,signal:AbortSignal){if(!['playMuted','pause'].includes(args.action))throw before('Unsupported media control.');if(this.mode==='muon')return this.visualCall('mediaControl',args,signal);if(!['fresh','extension','cdp','devtools'].includes(this.mode))throw before('Media control requires a connected browser route.');const source=`const v=[...document.querySelectorAll('video')].sort((a,b)=>b.getBoundingClientRect().width*b.getBoundingClientRect().height-a.getBoundingClientRect().width*a.getBoundingClientRect().height)[0];if(!v)throw new Error('No video element found');if(${JSON.stringify(args.action)}==='pause')v.pause();else{v.muted=true;await v.play();}return {dispatched:true,verified:false};`;if(this.mode==='devtools')return (await this.activeDebug().run(source,signal)).value;const script=`(async()=>{${source}})()`;return this.code(`return await page.evaluate(${JSON.stringify(script)});`,signal);}
 async element(args:any,signal:AbortSignal){
  if(this.mode==='muon'){let result:any;try{result=await this.visualCall('element',args,signal);}catch(e:any){if(!/The target is disabled\./.test(String(e?.message||''))||!['button','textbox','spinbutton','searchbox','combobox'].includes(args.role))throw e;const page=await this.observe({},signal),fallback=await this.extensionCall('run',{tabId:this.target(),source:disabledElementProgram(args.role,args.name,page.url)},signal);if(!fallback?.value||fallback.value.disabled!==true||fallback.value.url!==page.url)throw e;result=fallback.value;}if(args.role==='textbox'&&result.value===null&&!result.disabled){const rich=await this.extensionCall('run',{tabId:this.target(),source:contentEditableProgram(args.role,args.name,undefined,result.url)},signal);if(typeof rich?.value==='string')result={...result,value:rich.value};}if(args.role==='tab'&&result.selected===undefined){const tab=await this.extensionCall('run',{tabId:this.target(),source:tabSelectionProgram(args.name,result.url)},signal);result={...result,selected:typeof tab?.value==='boolean'?tab.value:null};}if(args.role==='spinbutton'&&!result.disabled&&result.bounds){const info=await this.extensionCall('run',{tabId:this.target(),source:inputCandidatesProgram(result.url,result.bounds)},signal),b=result.bounds,candidates=info?.value?.candidates||[],matching=candidates.filter((c:any)=>{const v=c.bounds;return (c.ariaLabel||c.labelledBy||c.placeholder)===args.name&&v&&Math.abs((v.x+v.width/2)-(b.x+b.width/2))<=4&&Math.abs((v.y+v.height/2)-(b.y+b.height/2))<=4;});result={...result,focused:info?.value?.url===result.url&&!info.value.truncated&&matching.length===1?matching[0].focused:null};}return result;}
  if(!['fresh','extension','cdp'].includes(this.mode))throw before('Element inspection is unavailable on this browser route; inspect the page with the available browser controls.');
  const role=String(args.role||''),name=String(args.name||'');if(!role||!name)throw before('Use an observed accessible role and name.');
  return this.code(`const target=page.getByRole(${JSON.stringify(role)},{name:${JSON.stringify(name)},exact:true});if(await target.count()!==1)throw new Error('MUON_TARGET_MISSING: Target missing or ambiguous');if(!await target.isVisible())throw new Error('MUON_TARGET_MISSING: Target is not visible');if(await target.getAttribute('type')==='password')throw new Error('MUON_PASSWORD_FIELD: Enter passwords yourself');const bounds=await target.boundingBox();if(!bounds||bounds.width<=0||bounds.height<=0)throw new Error('MUON_TARGET_MISSING: Target has no visible position');return {role:${JSON.stringify(role)},name:${JSON.stringify(name)},value:await target.evaluate(el=>el.isContentEditable?el.innerText:typeof el.value==='string'?el.value:null),disabled:await target.isDisabled(),selected:await target.evaluate(el=>el.getAttribute('aria-selected')==='true'?true:el.getAttribute('aria-selected')==='false'?false:null),bounds,url:page.url(),observedAt:Date.now()};`,signal);
 }
 async inputDetail(args:any,signal:AbortSignal){
  if(this.mode!=='muon')throw before('Input detail requires a paired browser.');const target=await this.element(args,signal),result=await this.extensionCall('run',{tabId:this.target(),source:inputCandidatesProgram(target.url,target.bounds)},signal);if(!result?.value||result.value.url!==target.url||!Array.isArray(result.value.candidates))throw before('The input target changed during inspection.');return {role:target.role,name:target.name,targetBounds:target.bounds,...result.value,observedAt:Date.now()};
 }
 async controlState(args:any,signal:AbortSignal){
  if(this.mode!=='muon')throw before('Control state requires a paired browser.');const profileId=this.profileId,tabId=this.target(),target=await this.element(args,signal),result=await this.extensionCall('run',{tabId,source:controlStateProgram(target.url,target.role,target.name,target.bounds)},signal);if(!result?.value||result.value.url!==target.url||this.profileId!==profileId||this.target()!==tabId)throw before('The control changed during inspection.');return {role:target.role,name:target.name,disabled:target.disabled,...result.value,profileId,tabId,observedAt:Date.now()};
 }
 async tabs(signal:AbortSignal,allProfiles=false){
  if(!this.mode&&!this.client)return {tabs:[],connected:false,complete:false,reason:'No browser is connected. Open or connect the intended browser before inspecting its tabs.'};
  if(this.mode==='desktop')return {tabs:this.desktopTarget?[{id:this.desktopTarget.handle,profileId:this.desktopTarget.profile.id,active:true}]:[],selectedTabId:this.desktopTarget?.handle,route:'desktop'};
  if(this.mode==='devtools')return this.activeDebug().tabs(signal);if(this.mode!=='muon')return this.call('browser_tabs',{action:'list'},signal);
  const profiles=allProfiles?(this.bridge?.list().filter(p=>p.connected)||[]):(this.bridge?.list().filter(p=>p.id===this.profileId)||[]);const results=await Promise.all(profiles.map(async p=>(await this.extensionCall('tabs',{},signal,p.id)).map((t:any)=>({...t,profileId:p.id,profileName:p.label,channel:p.channel}))));const tabs=results.flat().map((t:any,index:number)=>({...t,windowIndex:t.index,index}));this.tabSnapshot=tabs.map((t:any)=>({profileId:t.profileId,id:t.id}));return {tabs,selectedTabId:this.tabId,selectedProfileId:this.profileId};
 }
 async select(index:number|undefined,signal:AbortSignal,tabId?:number,profileId?:string){
  if(this.mode==='desktop'){if((tabId!==undefined&&tabId!==this.desktopTarget?.handle)||(index!==undefined&&index!==0))throw before('Desktop access only supports the selected browser window.');return {tabId:this.desktopTarget?.handle,verified:true};}
  if(this.mode==='devtools')return this.activeDebug().select(index,tabId,signal);if(this.mode!=='muon'){if(!Number.isInteger(index))throw new Error('Select a tab index.');await this.call('browser_tabs',{action:'select',index},signal);return {selected:index,verified:false};}
  const entry=Number.isInteger(tabId)?{id:tabId!,profileId:profileId||this.profileId}:this.tabSnapshot[index!];if(!entry)throw Object.assign(new Error('List tabs again before selecting one.'),{notDispatched:true});
  const tabs=await this.extensionCall('tabs',{},signal,entry.profileId);if(!tabs.some((t:any)=>t.id===entry.id))throw Object.assign(new Error('That tab was closed; list tabs again.'),{notDispatched:true});this.profileId=entry.profileId;this.tabId=entry.id;return {profileId:this.profileId,tabId:this.tabId,verified:true};
 }
 async open(url:string,signal:AbortSignal,profileId?:string):Promise<any>{
  const u=new URL(url);if(!['http:','https:'].includes(u.protocol))throw new Error('Use an HTTP(S) URL');
  if(this.mode==='desktop')return this.navigate(u.href,signal);
  if(this.mode==='devtools')return this.activeDebug().open(u.href,signal);if(this.mode!=='muon'){const result=await this.call('browser_tabs',{action:'new',url:u.href},signal);return {result,verified:false};}
  const candidates=profileId?[profileId]:this.scopeProfile?[this.defaultProfileId]:(this.bridge?.list().filter(p=>p.connected&&(!this.scopeChannel||p.channel===this.scopeChannel)).map(p=>p.id)||[]);let matches:{profileId:string;tab:any}[]=[];
  for(const id of candidates){const tabs=await this.extensionCall('tabs',{},signal,id);for(const tab of tabs){try{const current=new URL(tab.url);const exact=current.origin===u.origin&&current.pathname===u.pathname&&current.search===u.search&&current.hash===u.hash;if(exact)matches.push({profileId:id,tab});}catch{}}}
  if(matches.length===1&&!matches[0].tab.active&&!this.newlyLaunched.has(matches[0].profileId)){this.profileId=matches[0].profileId;this.tabId=matches[0].tab.id;return {profileId:this.profileId,tabId:this.tabId,url:matches[0].tab.url,reused:true,verified:true};}
  const matchingProfiles=[...new Set(matches.map(m=>m.profileId))];if(matchingProfiles.length>1&&!profileId)throw before('Matching tabs are open in more than one profile. Choose the profile to use.');
  const destination=profileId||matchingProfiles[0]||this.defaultProfileId;const opened=await this.extensionCall('open',{url:u.href},signal,destination);this.newlyLaunched.delete(destination);this.profileId=destination;this.tabId=opened.tabId;return {...opened,profileId:destination,url:u.href,reused:false};
 }
 async navigate(url:string,signal:AbortSignal):Promise<any>{const u=new URL(url);if(!['http:','https:'].includes(u.protocol))throw new Error('Use an HTTP(S) URL');if(this.mode==='desktop'){const t=this.desktopTarget;if(!t||!this.options.native)throw before('The selected browser window is unavailable.');await this.onDesktopActivity?.();signal.throwIfAborted();return this.options.native('browserNavigate',{handle:t.handle,pid:t.pid,url:u.href});}if(this.mode==='devtools')return this.activeDebug().navigate(u.href,signal);if(this.mode==='muon'){if(this.tabId===null)return this.open(u.href,signal);return this.extensionCall('navigate',{tabId:this.tabId,url:u.href},signal);}return this.code(`await page.goto(${JSON.stringify(u.href)},{waitUntil:'domcontentloaded',timeout:30000}); return {url:page.url(),verified:page.url()===${JSON.stringify(u.href)}};`,signal);}
 async run(source:string,signal:AbortSignal){if(typeof source!=='string'||source.length>50000)throw new Error('Provide a page script of at most 50,000 characters.');if(this.mode==='desktop')throw before('Page scripts are unavailable through visible Windows controls.');if(this.mode==='devtools')return this.activeDebug().run(source,signal);if(this.mode==='muon')return this.extensionCall('run',{tabId:this.target(),source},signal);const script=`(async()=>{${source}\n})()`;return this.code(`return {value:await page.evaluate(${JSON.stringify(script)}),verified:false};`,signal);}
 private async trustedClick(role:string,name:string,signal:AbortSignal){
  if(this.mode!=='muon')throw before('A trusted background click requires a paired browser.');
  const target=await this.element({role,name},signal),b=target.bounds;if(target.disabled||!b||![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0)throw before('The target is disabled or has no visible bounds.');
  const x=b.x+b.width/2,y=b.y+b.height/2,source=`if(location.href!==${JSON.stringify(target.url)})throw new Error('Target page changed');const expected=${JSON.stringify(b)},role=${JSON.stringify(role)},name=${JSON.stringify(name)},x=${JSON.stringify(x)},y=${JSON.stringify(y)};let el=document.elementFromPoint(x,y);for(let i=0;el&&i<20;i++,el=el.parentElement){const r=el.getBoundingClientRect(),tag=el.tagName,implicit=tag==='BUTTON'?'button':tag==='A'&&el.hasAttribute('href')?'link':tag==='INPUT'&&el.hasAttribute('list')?'combobox':tag==='INPUT'||tag==='TEXTAREA'?'textbox':'';const actualRole=el.getAttribute('role')||implicit,ids=(el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean),label=el.getAttribute('aria-label')||ids.map(id=>document.getElementById(id)?.textContent?.trim()||'').join(' ').trim()||[...(el.labels||[])].map(label=>label.textContent?.trim()||'').join(' ').trim()||el.textContent?.trim()||'';const contains=r.left<=expected.x+3&&r.top<=expected.y+3&&r.right>=expected.x+expected.width-3&&r.bottom>=expected.y+expected.height-3&&r.width<=Math.max(expected.width*6,120)&&r.height<=Math.max(expected.height*6,120);if(actualRole===role&&label===name&&el.getAttribute('aria-hidden')!=='true'&&contains)return {hit:true,url:location.href};}return {hit:false,url:location.href};`;
  const hit=await this.extensionCall('run',{tabId:this.target(),source},signal);if(hit?.value?.hit!==true||hit.value.url!==target.url)throw before('The observed target is covered or changed; inspect it again.');
  const shot=await this.capture(signal),fresh=await this.element({role,name},signal),v=fresh.bounds;if(shot.url!==target.url||fresh.url!==target.url||fresh.disabled||!v||!['x','y','width','height'].every(k=>Number.isFinite(v[k])&&Math.abs(v[k]-b[k])<=1)||!Number.isFinite(shot.width)||!Number.isFinite(shot.height)||shot.width<=1||shot.height<=1||x<0||y<0||x>=shot.width||y>=shot.height)throw before('The target moved or the page changed; inspect it again.');
  await this.pointer({captureId:shot.captureId,action:'click',points:[{x:x/(shot.width-1)*1000,y:y/(shot.height-1)*1000}]},signal);return {dispatched:true,verified:false,method:'trusted-pointer'};
 }
 async act(a:any,signal:AbortSignal){
  const role=String(a.role||''),name=String(a.name||'');if(!role||!name)throw new Error('Use an observed accessible role and name');
  if(a.action==='click'&&a.value&&typeof a.value==='object'&&a.value.method==='trusted')return this.trustedClick(role,name,signal);
  if(this.mode==='desktop'){
   const target=this.desktopTarget;if(!target||!this.options.native)throw before('The selected browser window is unavailable.');
   const types:Record<string,string>={button:'Button',link:'Hyperlink',textbox:'Edit',checkbox:'CheckBox',combobox:'ComboBox',radio:'RadioButton'};
   const actions:Record<string,string>={click:'invoke',fill:'fill',select:'select',check:'toggle'};
   if(!types[role]||!actions[a.action])throw before('This browser action is unavailable through visible controls; inspect the page and use screen controls.');
   await this.onDesktopActivity?.();signal.throwIfAborted();return this.options.native('control',{handle:target.handle,pid:target.pid,name,controlType:types[role],action:actions[a.action],value:a.value,strict:true});
  }
  if(this.mode==='muon'){
   if(a.action==='fill'&&['textbox','searchbox','combobox','spinbutton'].includes(role)){const target=await this.visualCall('element',{role,name},signal);if(target.disabled)throw before('The target is disabled.');if(target.value===null&&role!=='spinbutton'){try{await this.extensionCall('run',{tabId:this.target(),source:contentEditableProgram(role,name,String(a.value??''),target.url)},signal);return {dispatched:true,verified:false,method:'contenteditable-compatibility'};}catch(e:any){if(String(e.message).includes('MUON_RICH_TARGET_MISSING'))e.notDispatched=true;throw e;}}try{await this.extensionCall('run',{tabId:this.target(),source:plainEditableProgram(role,name,String(a.value??''),target.url,target.bounds)},signal);return {dispatched:true,verified:false,method:'text-input-compatibility'};}catch(e:any){if(!String(e.message).includes('MUON_PLAIN_TARGET_MISSING'))throw e;if(role==='combobox'||String(e.message).includes('Editable page changed')){e.notDispatched=true;throw e;}}}
   const result=await this.extensionCall('act',{tabId:this.target(),...a},signal);return a.action==='fill'?{...result,verified:false}:result;
  }if(this.mode==='devtools')return this.activeDebug().act(a,signal);
  let action='';const value=JSON.stringify(a.value??'');
  switch(a.action){case 'click':action='await target.click();';break;case 'fill':action=`await target.fill(${value}); return {value:await target.inputValue(),verified:(await target.inputValue())===${value}};`;break;case 'press':action=`await target.press(${value});`;break;case 'select':action=`await target.selectOption(${value});`;break;case 'check':action=`await target.setChecked(${a.value===true}); return {checked:await target.isChecked(),verified:(await target.isChecked())===${a.value===true}};`;break;case 'upload':action=`await target.setInputFiles(${value});`;break;default:throw new Error('Unsupported browser action');}
  return this.code(`const target=page.getByRole(${JSON.stringify(role)},{name:${JSON.stringify(name)},exact:true});if(await target.count()!==1)throw new Error('MUON_TARGET_MISSING: Target missing or ambiguous');if(await target.getAttribute('type')==='password')throw new Error('MUON_PASSWORD_FIELD: Enter passwords yourself');${action}return {dispatched:true,verified:false};`,signal);
 }
 async close(preserveProbe=false){const c=this.client,debug=this.devtools;const wasMuon=this.mode==='muon';this.trace('route.disconnect',{profileId:this.profileId,driver:this.mode||undefined});this.client=null;this.devtools=null;this.desktopTarget=null;this.session='';this.sessionArgs='';this.mode='';this.profileId='';this.defaultProfileId='';this.scopeProfile=false;this.scopeChannel=null;this.tabId=null;this.tabSnapshot=[];this.usedProfiles.clear();this.debugUsed=false;if(wasMuon)await this.bridge?.release();await debug?.close();await c?.close().catch(()=>{});if(!preserveProbe)await this.closeProbe();}
 async finishTask(status?:string){if(status==='evaluating'){this.taskId='';return;}this.debugUsed=false;this.devtools?.clearTarget();if(status!=='waiting')await this.closeProbe();if(this.mode==='muon'||this.mode==='fresh'||this.mode==='desktop')await this.close(status==='waiting');this.taskId='';}
 async shutdown(){await this.close();await this.bridge?.close();}
}
