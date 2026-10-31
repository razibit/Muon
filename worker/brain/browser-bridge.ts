import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {execFile} from 'node:child_process';

export const MUON_EXTENSION_ID='nkapadopkogghenfllkphbphnjcnjkih';
export const MUON_HOST_NAME='com.muon.browser';
type Channel='chrome'|'msedge';
export type PairedBrowser={id:string;label:string;channel:Channel;legacyProfile?:string};
type Connection={socket:net.Socket;authenticated:boolean;profileId:string;buffer:string};
type Pending={profileId:string;connection:Connection;resolve:(value:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout;cleanup:()=>void};

// The browser starts a native host for each extension instance. Each host connects
// to this loopback-only server using the random, local rendezvous credential.
export class BrowserBridge {
 private server:net.Server|null=null;private connections=new Set<Connection>();private profiles=new Map<string,Connection>();private pending=new Map<string,Pending>();
 private pairs:PairedBrowser[]=[];private secret='';private started:Promise<void>|null=null;
 onStop:((profileId:string,tabId:number|null)=>void)|null=null;
 constructor(readonly dataDir:string){try{const value=JSON.parse(fs.readFileSync(path.join(dataDir,'browser-pairs.json'),'utf8'));if(Array.isArray(value))this.pairs=value.filter(x=>x&&typeof x.id==='string'&&typeof x.label==='string'&&['chrome','msedge'].includes(x.channel));}catch{}}
 private savePairs(){fs.mkdirSync(this.dataDir,{recursive:true});const file=path.join(this.dataDir,'browser-pairs.json'),tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(this.pairs),{mode:0o600});fs.renameSync(tmp,file);}
 async start(){if(this.started)return this.started;this.started=this.startServer().catch(e=>{this.started=null;throw e;});return this.started;}
 private async startServer(){
  fs.mkdirSync(this.dataDir,{recursive:true});this.secret=randomBytes(32).toString('hex');const server=net.createServer(socket=>this.accept(socket));this.server=server;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address=server.address() as net.AddressInfo;const file=path.join(this.dataDir,'browser-bridge-endpoint.json'),tmp=file+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify({port:address.port,secret:this.secret}),{mode:0o600});fs.renameSync(tmp,file);
 }
 private accept(socket:net.Socket){
  const c:Connection={socket,authenticated:false,profileId:'',buffer:''};this.connections.add(c);socket.setNoDelay(true);
  const authTimer=setTimeout(()=>{if(!c.authenticated)socket.destroy();},5000);
  socket.on('data',chunk=>{c.buffer+=chunk.toString('utf8');if(c.buffer.length>4_000_000){socket.destroy();return;}let i;while((i=c.buffer.indexOf('\n'))>=0){const line=c.buffer.slice(0,i);c.buffer=c.buffer.slice(i+1);try{this.message(c,JSON.parse(line));}catch{socket.destroy();return;}}});
  socket.on('error',()=>{});socket.on('close',()=>{clearTimeout(authTimer);this.connections.delete(c);if(c.profileId&&this.profiles.get(c.profileId)===c)this.profiles.delete(c.profileId);for(const [id,p] of this.pending)if(p.connection===c){clearTimeout(p.timer);p.cleanup();this.pending.delete(id);p.reject(new Error('The Muon browser extension disconnected.'));}});
 }
 private send(c:Connection,message:any){if(!c.socket.destroyed)c.socket.write(JSON.stringify(message)+'\n');}
 private message(c:Connection,m:any){
  if(!c.authenticated){const a=Buffer.from(String(m?.secret||'')),b=Buffer.from(this.secret);if(m?.type!=='host'||a.length!==b.length||!timingSafeEqual(a,b)){c.socket.destroy();return;}c.authenticated=true;this.send(c,{type:'identify'});return;}
  if(m?.type==='hello'){
   if(typeof m.id!=='string'||!/^[-a-f0-9]{36}$/.test(m.id)||!['chrome','msedge'].includes(m.channel)){c.socket.destroy();return;}
   if(c.profileId&&c.profileId!==m.id){c.socket.destroy();return;}const previous=this.profiles.get(m.id);if(previous&&previous!==c)previous.socket.destroy();c.profileId=m.id;this.profiles.set(m.id,c);
   const pair=this.pairs.find(p=>p.id===m.id);this.send(c,{type:'status',paired:!!pair,label:pair?.label||''});return;
  }
  if(!c.profileId)return;
  if(m?.type==='pair'){
   const label=String(m.label||'').trim().slice(0,80);if(!label){this.send(c,{type:'pair-result',ok:false,error:'Enter a name for this profile.'});return;}
   const existing=this.pairs.find(p=>p.id===c.profileId);const channel=m.channel==='msedge'?'msedge':'chrome';
   if(existing){existing.label=label;existing.channel=channel;}else this.pairs.push({id:c.profileId,label,channel});this.savePairs();this.send(c,{type:'pair-result',ok:true,label});return;
  }
  if(!this.pairs.some(p=>p.id===c.profileId))return;
  if(m?.type==='event'&&(m.event==='stopped'||(m.event==='detached'&&m.reason==='canceled_by_user')))this.onStop?.(c.profileId,Number.isInteger(m.tabId)?m.tabId:null);
  if(m?.type==='response'&&typeof m.id==='string'){const p=this.pending.get(m.id);if(!p||p.connection!==c)return;this.pending.delete(m.id);clearTimeout(p.timer);p.cleanup();m.error?p.reject(Object.assign(new Error(String(m.error)),{notDispatched:!!m.notDispatched})):p.resolve(m.result);}
 }
 list(){return this.pairs.map(p=>({...p,connected:!!this.profiles.get(p.id)}));}
 health(){const active=[...this.connections].filter(c=>!c.socket.destroyed);return {hosts:active.length,authenticated:active.filter(c=>c.authenticated).length,identified:active.filter(c=>!!c.profileId).length,paired:active.filter(c=>!!c.profileId&&this.pairs.some(p=>p.id===c.profileId)).length};}
 has(id:string){return this.pairs.some(p=>p.id===id)&&!!this.profiles.get(id);}
 updateProfile(id:string,label:string,legacyProfile=''){const pair=this.pairs.find(p=>p.id===id);if(!pair)throw new Error('That browser profile is not paired.');if(!label.trim())throw new Error('Enter a profile name.');if(legacyProfile&&this.pairs.some(p=>p.id!==id&&p.channel===pair.channel&&p.legacyProfile===legacyProfile))throw new Error('That older profile is already linked to another paired profile.');pair.label=label.trim().slice(0,80);pair.legacyProfile=legacyProfile||undefined;this.savePairs();return {...pair,connected:this.has(id)};}
 async request(id:string,method:string,params:any={},signal?:AbortSignal,timeoutMs=45000):Promise<any>{
  await this.start();signal?.throwIfAborted();const c=this.profiles.get(id);if(!c||!this.has(id))throw Object.assign(new Error('That browser profile is not connected. Open the paired profile and check the Muon extension.'),{notDispatched:true});
  const requestId=randomUUID();return new Promise((resolve,reject)=>{
   const abort=()=>{const p=this.pending.get(requestId);if(!p)return;this.pending.delete(requestId);clearTimeout(p.timer);p.cleanup();this.send(c,{type:'cancel',id:requestId});reject(Object.assign(new Error('Browser operation cancelled.'),{notDispatched:false}));};
   const cleanup=()=>signal?.removeEventListener('abort',abort);const timer=setTimeout(()=>{this.pending.delete(requestId);cleanup();this.send(c,{type:'cancel',id:requestId});reject(Object.assign(new Error('Browser operation timed out.'),{notDispatched:false}));},timeoutMs);
   this.pending.set(requestId,{profileId:id,connection:c,resolve,reject,timer,cleanup});signal?.addEventListener('abort',abort,{once:true});this.send(c,{type:'request',id:requestId,method,params});if(signal?.aborted)abort();
  });
 }
 async release(){await Promise.allSettled(this.list().filter(p=>p.connected).map(p=>this.request(p.id,'release',{},undefined,5000)));}
 async close(){await this.release();for(const c of this.connections)c.socket.destroy();this.connections.clear();this.profiles.clear();const server=this.server;this.server=null;if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));try{const f=path.join(this.dataDir,'browser-bridge-endpoint.json');const current=JSON.parse(fs.readFileSync(f,'utf8'));if(current.secret===this.secret)fs.unlinkSync(f);}catch{}this.started=null;}
}

// Registers only the current Windows user. Chrome still requires the user to
// load the extension in each profile and click Pair in its popup.
export async function installBrowserHost(root:string,dataDir:string){
 if(process.platform!=='win32')throw new Error('The browser bridge installer currently supports Windows only.');
 const dir=path.join(dataDir,'browser-host');fs.mkdirSync(dir,{recursive:true});const script=path.join(root,'dist','worker','brain','native-browser-host.cjs');
 if(!fs.existsSync(script))throw new Error('Build Muon before setting up the browser bridge.');
 const escape=(v:string)=>v.replace(/%/g,'%%');const cmd=path.join(dir,'muon-browser-host.cmd');
 fs.writeFileSync(cmd,`@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${escape(process.execPath)}" "${escape(script)}" "${escape(dataDir)}" %*\r\n`);
 const manifest=path.join(dir,'host.json');fs.writeFileSync(manifest,JSON.stringify({name:MUON_HOST_NAME,description:'Muon browser bridge',path:cmd,type:'stdio',allowed_origins:[`chrome-extension://${MUON_EXTENSION_ID}/`]},null,2));
 for(const browser of ['Google\\Chrome','Microsoft\\Edge'])await new Promise<void>((resolve,reject)=>execFile('reg.exe',['ADD',`HKCU\\Software\\${browser}\\NativeMessagingHosts\\${MUON_HOST_NAME}`,'/ve','/t','REG_SZ','/d',manifest,'/f'],{windowsHide:true,timeout:10000},error=>error?reject(error):resolve()));
 return {extensionPath:path.join(root,'browser-extension'),extensionId:MUON_EXTENSION_ID};
}
