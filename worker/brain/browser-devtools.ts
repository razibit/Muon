import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
import type {BrowserChannel} from './browser';

const before=(message:string)=>Object.assign(new Error(message),{notDispatched:true});
type Page={id:number;url:string;title:string;selected:boolean};

// Chrome DevTools MCP owns the browser-approved debugging session. It connects
// to the browser's default profile, whose account identity is not inferred.
export class DevtoolsBrowser {
 private client:Client|null=null;private pageId:number|null=null;private intentional=false;
 onDisconnect:(()=>void)|null=null;
 constructor(private testEndpoint?:string){}
 async connect(channel:BrowserChannel,userDataDir:string,signal?:AbortSignal){
  const cli=path.join(path.dirname(require.resolve('chrome-devtools-mcp/package.json')),'build','src','bin','chrome-devtools-mcp.js');
  if(this.testEndpoint){const u=new URL(this.testEndpoint);if(u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname))throw before('Use a local test endpoint.');}
  const args=[cli,...(this.testEndpoint?[`--browser-url=${this.testEndpoint}`]:['--auto-connect',`--user-data-dir=${userDataDir}`]),'--no-usage-statistics','--no-performance-crux'];
  const env:Record<string,string>={ELECTRON_RUN_AS_NODE:'1',CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS:'1'};for(const k of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k]!;
  const client=new Client({name:'muon',version:'0.3.0'}),transport=new StdioClientTransport({command:process.execPath,args,env,stderr:'pipe'});transport.stderr?.on('data',()=>{});this.client=client;this.intentional=false;
  transport.onclose=()=>{if(!this.intentional&&this.client===client){this.client=null;this.onDisconnect?.();}};
  try{await client.connect(transport,{signal,timeout:45000});const result=await this.call('list_pages',{},signal,120000);return {connected:true,mode:'devtools',tabs:this.pages(result),verified:true,profileIdentity:'browser-default-unverified'};}
  catch(e:any){await this.close();signal?.throwIfAborted();throw before(`Could not connect to ${channel==='chrome'?'Chrome':'Edge'} debugging. Enable remote debugging in the browser and allow its connection prompt. ${String(e?.message||e)}`);}
 }
 private async call(name:string,args:any,signal?:AbortSignal,timeout=45000):Promise<any>{
  if(!this.client)throw before('The browser debugging connection is unavailable.');const result=await this.client.callTool({name,arguments:args},undefined,{signal,timeout});
  if(result.isError)throw new Error((result.content as any[])?.filter(x=>x.type==='text').map(x=>x.text).join('\n')||'Browser debugging operation failed.');return result;
 }
 private pages(result:any):Page[]{
  if(Array.isArray(result.structuredContent?.pages))return result.structuredContent.pages;
  const text=(result.content||[]).filter((x:any)=>x.type==='text').map((x:any)=>x.text).join('\n');const section=text.split('## Pages\n')[1]?.split('\n## ')[0]||'';
  return section.split('\n').flatMap((line:string)=>{const m=line.match(/^(\d+):\s+(.+?)(\s+\[selected\])?(?:\s+isolatedContext=\S+)?$/);if(!m)return [];let label=m[2],url=label,title='';const at=label.lastIndexOf(' (');if(at>=0&&label.endsWith(')')){url=label.slice(at+2,-1);title=label.slice(0,at);}return [{id:Number(m[1]),url,title,selected:!!m[3]}];});
 }
 private target(){if(this.pageId===null)throw before('Open or select a browser tab first.');return this.pageId;}
 clearTarget(){this.pageId=null;}
 private async evaluate(fn:string,signal:AbortSignal,args?:string[]){
  const result=await this.call('evaluate_script',{pageId:this.target(),function:fn,...(args?{args}:{}),waitForStableDom:false},signal);const text=(result.content||[]).filter((x:any)=>x.type==='text').map((x:any)=>x.text).join('\n');const match=text.match(/```json\s*\n([\s\S]*?)\n```/);if(!match)throw new Error('The browser did not return a readable script result.');return match[1].trim()==='undefined'?null:JSON.parse(match[1]);
 }
 async tabs(signal:AbortSignal){const result=await this.call('list_pages',{},signal);return {tabs:this.pages(result).map((p,index)=>({...p,index,active:null})),selectedTabId:this.pageId};}
 async open(url:string,signal:AbortSignal){
  const beforePages=this.pages(await this.call('list_pages',{},signal));const r=await this.call('new_page',{url,background:true},signal);const pages=this.pages(r),created=pages.filter(p=>!beforePages.some(old=>old.id===p.id));if(created.length!==1)throw new Error('A background tab may have opened; inspect tabs before retrying.');this.pageId=created[0].id;return {tabId:this.pageId,url:created[0].url,reused:false,verified:true};
 }
 async select(index:number|undefined,tabId:number|undefined,signal:AbortSignal){const pages=this.pages(await this.call('list_pages',{},signal)),page=Number.isInteger(tabId)?pages.find(p=>p.id===tabId):pages[index!];if(!page)throw before('That tab is unavailable; list tabs again.');await this.call('select_page',{pageId:page.id,bringToFront:false},signal);this.pageId=page.id;return {tabId:page.id,verified:true};}
 async observe(signal:AbortSignal){const pageId=this.target(),snapshot=await this.call('take_snapshot',{pageId},signal),data=await this.evaluate('() => ({url:location.href,title:document.title,text:(document.body?.innerText||"").slice(0,30000)})',signal);return {...data,snapshot:(snapshot.content||[]).filter((x:any)=>x.type==='text').map((x:any)=>x.text).join('\n').slice(0,30000),observedAt:Date.now()};}
 async navigate(url:string,signal:AbortSignal){await this.call('navigate_page',{pageId:this.target(),type:'url',url},signal);return {url,verified:false};}
 async run(source:string,signal:AbortSignal){return {value:await this.evaluate(`async () => {${source}\n}`,signal),verified:false};}
 async act(a:any,signal:AbortSignal){
  const snapshot=await this.call('take_snapshot',{pageId:this.target()},signal),text=(snapshot.content||[]).filter((x:any)=>x.type==='text').map((x:any)=>x.text).join('\n');
  const matches=text.split('\n').map((line:string)=>line.trim().match(/^uid=([^ ]+)\s+([^ ]+)\s+("(?:[^"\\]|\\.)*")/)).filter((m:any)=>{if(!m||m[2]!==a.role)return false;try{return JSON.parse(m[3])===a.name;}catch{return false;}});
  if(matches.length!==1)throw before('MUON_TARGET_MISSING: Target missing or ambiguous.');const uid=matches[0]![1];
  const check='if(el.type==="password")throw new Error("MUON_PASSWORD_FIELD: Enter passwords yourself");if(el.disabled)throw new Error("The target is disabled");';
  if(a.action==='click')return this.evaluate(`(el)=>{${check}el.click();return {dispatched:true,verified:false}}`,signal,[uid]);
  if(a.action==='fill'){const value=JSON.stringify(String(a.value??''));return this.evaluate(`(el)=>{${check}el.focus();let p=el;while(p&&!Object.getOwnPropertyDescriptor(p,"value")?.set)p=Object.getPrototypeOf(p);const s=p&&Object.getOwnPropertyDescriptor(p,"value").set;if(s)s.call(el,${value});else el.value=${value};el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));return {value:el.value,verified:el.value===${value}}}`,signal,[uid]);}
  if(a.action==='select'){const value=JSON.stringify(String(a.value??''));return this.evaluate(`(el)=>{${check}el.value=${value};el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));return {dispatched:true,verified:false}}`,signal,[uid]);}
  if(a.action==='check')return this.evaluate(`(el)=>{${check}if(el.checked!==${a.value===true})el.click();return {checked:!!el.checked,verified:!!el.checked===${a.value===true}}}`,signal,[uid]);
  if(a.action==='press'){await this.evaluate(`(el)=>{${check}el.focus();return true}`,signal,[uid]);await this.call('press_key',{pageId:this.target(),key:String(a.value||'')},signal);return {dispatched:true,verified:false};}
  if(a.action==='upload'){await this.evaluate(`(el)=>{${check}return true}`,signal,[uid]);await this.call('upload_file',{pageId:this.target(),uid,filePath:a.value},signal);return {dispatched:true,verified:false};}
  throw before('Unsupported browser action.');
 }
 async close(){this.intentional=true;const client=this.client;this.client=null;this.pageId=null;await client?.close().catch(()=>{});}
}
