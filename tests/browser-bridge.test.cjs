const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {randomUUID}=require('node:crypto');
const {BrowserAdapter}=require('../dist/worker/brain/browser.cjs');
const {Tools}=require('../dist/worker/brain/tools.cjs');

async function waitFor(predicate,ms=5000){const until=Date.now()+ms;while(Date.now()<until){const value=predicate();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw new Error('Timed out waiting for bridge state');}
async function fakeExtension(dataDir,{label,channel='chrome',tabs=[]}){
 const endpoint=JSON.parse(fs.readFileSync(path.join(dataDir,'browser-bridge-endpoint.json'),'utf8'));
 const socket=net.createConnection({host:'127.0.0.1',port:endpoint.port});let buffer='',paired=false;const id=randomUUID(),requests=[];
 const send=m=>socket.write(JSON.stringify(m)+'\n');
 socket.on('data',chunk=>{buffer+=chunk.toString();let i;while((i=buffer.indexOf('\n'))>=0){const m=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);
  if(m.type==='identify')send({type:'hello',id,channel});
  if(m.type==='status'&&!m.paired)send({type:'pair',label,channel});
  if(m.type==='pair-result')paired=!!m.ok;
  if(m.type==='request'){requests.push(m);let result;if(m.method==='tabs')result=tabs;else if(m.method==='open'){const tab={id:1000+tabs.length,url:m.params.url,title:'New',active:false};tabs.push(tab);result={tabId:tab.id,verified:true};}else if(m.method==='release')result={released:true};else result={ok:true};send({type:'response',id:m.id,result});}
 }});
 await new Promise(r=>socket.once('connect',r));send({type:'host',secret:endpoint.secret});await waitFor(()=>paired);return {id,socket,tabs,requests,send};
}

test('paired profiles route tabs without changing the default or guessing an account',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-bridge-test-'));const adapter=new BrowserAdapter(dir);await adapter.initializeBridge();
 const personal=await fakeExtension(dir,{label:'Personal',tabs:[{id:1,url:'https://example.test/work',title:'Work',active:false}]});
 const work=await fakeExtension(dir,{label:'Work',channel:'msedge',tabs:[{id:2,url:'https://other.test/',title:'Other',active:true}]});
 t.after(async()=>{await adapter.shutdown();personal.socket.destroy();work.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 const signal=AbortSignal.timeout(15000);await adapter.connect('','chrome',signal,{mode:'existing',profileId:work.id,scopeProfile:false});
 const match=await adapter.open('https://example.test/work',signal);assert.equal(match.reused,true);assert.equal(match.profileId,personal.id);
 const home=await adapter.open('https://example.test/',signal);assert.equal(home.reused,false);assert.equal(home.profileId,work.id);
 const created=await adapter.open('https://new.test/',signal);assert.equal(created.reused,false);assert.equal(created.profileId,work.id);assert.equal(work.tabs.at(-1).active,false);
 const listed=await adapter.tabs(signal,true);assert.equal(listed.tabs.length,4);await adapter.select(undefined,signal,1,personal.id);assert.equal(adapter.sessionInfo.tabId,1);
 await assert.rejects(adapter.select(undefined,signal,999,personal.id),/closed/);
 let stopped=false;adapter.onUserStop=()=>{stopped=true;};personal.send({type:'event',event:'detached',tabId:1,reason:'canceled_by_user'});await waitFor(()=>stopped);
 await assert.rejects(adapter.open('https://new.test/',signal),/stopped by the user/);
});

test('an unmapped saved profile does not fall back to a different account',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-mapping-test-'));const adapter=new BrowserAdapter(dir);await adapter.initializeBridge();const ext=await fakeExtension(dir,{label:'Personal'});
 t.after(async()=>{await adapter.shutdown();ext.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(adapter.connect('Profile 3','chrome',AbortSignal.timeout(5000),{mode:'auto'}),/Map the saved/);
 adapter.bridge.updateProfile(ext.id,'Personal','Profile 3');const connected=await adapter.connect('Profile 3','chrome',AbortSignal.timeout(5000),{mode:'existing'});assert.equal(connected.profile.id,ext.id);
});

test('browser work does not enable the physical-input watcher',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-watch-test-')),watch=[];
 const store={call:async()=>null},native=async(op,args)=>{if(op==='watch')watch.push(args.enabled);return {};};
 const tools=new Tools(process.cwd(),dir,store,native,async()=>{},()=>{});t.after(async()=>{await tools.close();fs.rmSync(dir,{recursive:true,force:true});});
 const c={taskId:'fixture',signal:AbortSignal.timeout(5000),source:'agent',facts:{},userAnswers:{}};
 await tools.startTask('fixture',()=>{});await tools.run('browser.profiles',{},c,true);assert.deepEqual(watch,[]);
 await tools.run('screen.capture',{},c,true);assert.deepEqual(watch,[true]);
 await tools.run('browser.profiles',{},c,true);assert.deepEqual(watch,[true,false]);
});
