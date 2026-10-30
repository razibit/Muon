import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import path from 'node:path';
export class BrowserAdapter {
 private client:Client|null=null;private codeTool='';private session='';
 get connected(){return !!this.client&&!!this.session;}
 async connect(profile:string,channel='chrome',signal?:AbortSignal){
  if(!profile||!/^(Default|Profile \d+)$/.test(profile))throw new Error('Choose a browser profile directory in Settings, or answer which profile to use.');
  if(!['chrome','msedge'].includes(channel))throw new Error('Choose Chrome or Edge');
  const session=channel+':'+profile;if(this.client&&this.session===session)return {connected:true,session,verified:true};await this.close();
  const env:Record<string,string>={ELECTRON_RUN_AS_NODE:'1'};for(const k of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k]!;
  const client=new Client({name:'muon',version:'0.2.0'});
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(path.dirname(require.resolve('@playwright/mcp/package.json')),'cli.js'),'--extension','--browser',channel,'--profile-dir-name',profile,'--caps','vision'],env,stderr:'pipe'});
  transport.stderr?.on('data',()=>{});
  this.client=client;
  try{await client.connect(transport,{signal,timeout:45000});signal?.throwIfAborted();const list=await client.listTools({}, {signal,timeout:45000});this.codeTool=list.tools.some(t=>t.name==='browser_run_code_unsafe')?'browser_run_code_unsafe':'browser_run_code';this.session=session;const tabs=await this.call('browser_tabs',{action:'list'},signal);return {connected:true,session,tabs,verified:true};}catch(e){await client.close().catch(()=>{});if(this.client===client){this.client=null;this.session='';}throw e;}
 }
 private async call(name:string,args:any,signal?:AbortSignal){if(!this.client)throw Object.assign(new Error('Connect your existing browser profile first. Install the Playwright extension in that profile and approve its connection.'),{notDispatched:true});const r=await this.client.callTool({name,arguments:args},undefined,{signal,timeout:45000});if(r.isError){const error=Object.assign(new Error((r.content as any[])?.filter(x=>x.type==='text').map(x=>x.text).join('\n')||'Browser operation failed'),{notDispatched:false});error.notDispatched=/MUON_TARGET_MISSING|MUON_PASSWORD_FIELD/.test(error.message);throw error;}return r;}
 private async code(body:string,signal:AbortSignal){const r=await this.call(this.codeTool,{code:`async (page) => { ${body} }`},signal);const text=(r.content as any[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');const result=text.match(/### Result\s*\n([\s\S]*?)(?=\n### |$)/);if(result){try{return JSON.parse(result[1]);}catch{}}return {text};}
 async observe(args:any,signal:AbortSignal){return this.code(`return {url:page.url(),title:await page.title(),text:(await page.locator('body').innerText()).slice(0,30000),snapshot:await page.locator('body').ariaSnapshot(),observedAt:Date.now()};`,signal);}
 async tabs(signal:AbortSignal){return this.call('browser_tabs',{action:'list'},signal);}
 async select(index:number,signal:AbortSignal){await this.call('browser_tabs',{action:'select',index},signal);return {selected:index,verified:false};}
 async navigate(url:string,signal:AbortSignal){const u=new URL(url);if(!['http:','https:'].includes(u.protocol))throw new Error('Use an HTTP(S) URL');return this.code(`await page.goto(${JSON.stringify(u.href)},{waitUntil:'domcontentloaded',timeout:30000}); return {url:page.url(),verified:page.url()===${JSON.stringify(u.href)}};`,signal);}
 async act(a:any,signal:AbortSignal){
  const role=String(a.role||''),name=String(a.name||'');if(!role||!name)throw new Error('Use an observed accessible role and name');
  let action='';const value=JSON.stringify(a.value??'');
  switch(a.action){case 'click':action='await target.click();';break;case 'fill':action=`await target.fill(${value}); return {value:await target.inputValue(),verified:(await target.inputValue())===${value}};`;break;case 'press':action=`await target.press(${value});`;break;case 'select':action=`await target.selectOption(${value});`;break;case 'check':action=`await target.setChecked(${a.value===true}); return {checked:await target.isChecked(),verified:(await target.isChecked())===${a.value===true}};`;break;case 'upload':action=`await target.setInputFiles(${value});`;break;default:throw new Error('Unsupported browser action');}
  return this.code(`const target=page.getByRole(${JSON.stringify(role)},{name:${JSON.stringify(name)},exact:true});if(await target.count()!==1)throw new Error('MUON_TARGET_MISSING: Target missing or ambiguous');if(await target.getAttribute('type')==='password')throw new Error('MUON_PASSWORD_FIELD: Enter passwords yourself');${action}return {dispatched:true,verified:false};`,signal);
 }
 async close(){const c=this.client;this.client=null;this.session='';await c?.close().catch(()=>{});}
}
