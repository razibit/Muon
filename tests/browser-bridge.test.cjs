const {Store}=require('../dist/worker/brain/store.cjs');
async function sharedStore(t,dir){const store=new Store(path.join(dir,'brain.sqlite'));await store.ready;t.after(()=>store.close());return store;}
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {randomUUID}=require('node:crypto');
const {BrowserAdapter,browserOperationTimeout}=require('../dist/worker/brain/browser.cjs');
const {BrowserCoordinator}=require('../dist/worker/brain/browser-coordinator.cjs');
const {Tools}=require('../dist/worker/brain/tools.cjs');

test('a stalled capture has a shorter timeout without shortening effectful pointer operations',()=>{
 assert.equal(browserOperationTimeout('capture'),15000);assert.equal(browserOperationTimeout('pointer'),45000);assert.equal(browserOperationTimeout('navigate'),45000);
});

test('listing tabs before connection reports unknown rather than an empty browser',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-tabs-offline-')),adapter=new BrowserAdapter(dir);t.after(async()=>{await adapter.shutdown();fs.rmSync(dir,{recursive:true,force:true});});
 const result=await adapter.tabs(AbortSignal.timeout(3000));assert.equal(result.connected,false);assert.equal(result.complete,false);assert.deepEqual(result.tabs,[]);
});

async function waitFor(predicate,ms=5000){const until=Date.now()+ms;while(Date.now()<until){const value=predicate();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw new Error('Timed out waiting for bridge state');}
async function fakeExtension(dataDir,{label,channel='chrome',tabs=[],id=randomUUID()}){
 const endpoint=JSON.parse(fs.readFileSync(path.join(dataDir,'browser-bridge-endpoint.json'),'utf8'));
 const socket=net.createConnection({host:'127.0.0.1',port:endpoint.port});let buffer='',paired=false;const requests=[];
 const send=m=>socket.write(JSON.stringify(m)+'\n');
 socket.on('data',chunk=>{buffer+=chunk.toString();let i;while((i=buffer.indexOf('\n'))>=0){const m=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);
  if(m.type==='identify')send({type:'hello',id,channel});
  if(m.type==='status'&&!m.paired)send({type:'pair',label,channel});
  if(m.type==='status'&&m.paired)paired=true;
  if(m.type==='pair-result')paired=!!m.ok;
  if(m.type==='request'){requests.push(m);let result;if(m.method==='tabs')result=tabs;else if(m.method==='open'){const tab={id:1000+tabs.length,url:m.params.url,title:'New',active:false};tabs.push(tab);result={tabId:tab.id,verified:true};}else if(m.method==='release')result={released:true};else result={ok:true};send({type:'response',id:m.id,result});}
 }});
 await new Promise(r=>socket.once('connect',r));send({type:'host',secret:endpoint.secret});await waitFor(()=>paired);return {id,socket,tabs,requests,send};
}

test('paired profiles route tabs without changing the default or guessing an account',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-bridge-test-'));const adapter=new BrowserAdapter(dir);await adapter.initializeBridge();
 assert.deepEqual(adapter.bridge.health(),{hosts:0,authenticated:0,identified:0,paired:0});
 const personal=await fakeExtension(dir,{label:'Personal',tabs:[{id:1,url:'https://example.test/work',title:'Work',active:false}]});
 const work=await fakeExtension(dir,{label:'Work',channel:'msedge',tabs:[{id:2,url:'https://other.test/',title:'Other',active:true}]});
 assert.deepEqual(adapter.bridge.health(),{hosts:2,authenticated:2,identified:2,paired:2});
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

test('site routing asks when ambiguous, remembers a confirmed profile, and avoids active tabs',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-route-test-')),adapter=new BrowserAdapter(dir,{discover:async()=>[]});await adapter.initializeBridge();
 const personal=await fakeExtension(dir,{label:'Personal',tabs:[{id:1,url:'https://classroom.test/',active:true}]});
 const work=await fakeExtension(dir,{label:'Work',channel:'msedge',tabs:[{id:2,url:'https://classroom.test/course',active:false}]});
 const store=await sharedStore(t,dir);const coordinator=new BrowserCoordinator(adapter,store),signal=AbortSignal.timeout(10000);
 t.after(async()=>{await adapter.shutdown();personal.socket.destroy();work.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(coordinator.open('https://classroom.test/',{request:'open classroom',requireExisting:true},signal),e=>e.code==='INPUT_REQUIRED'&&e.notDispatched&&e.choices.length===2);
 await coordinator.remember('https://classroom.test/',personal.id);
 const opened=await coordinator.open('https://classroom.test/',{request:'open classroom',requireExisting:true},signal);assert.equal(opened.profileId,personal.id);assert.equal(opened.reused,false);assert.equal(personal.tabs.at(-1).active,false);assert.equal(personal.tabs[0].active,true);
 const named=await coordinator.open('https://classroom.test/course',{profileId:work.id,requireExisting:true},signal);assert.equal(named.profileId,work.id);assert.equal(named.reused,true);
 await coordinator.forget('https://classroom.test/');assert.deepEqual(await coordinator.associations(),{});
});

test('a paired mapped offline profile is launched once and waits for its own connection',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-launch-test-'));let launches=0,reconnected;
 const discover=async()=>[{channel:'chrome',profile:'Profile 3',name:'Personal',userDataDir:'fixture',running:false,debuggable:false,cdpEndpoint:null,available:true}];
 const adapter=new BrowserAdapter(dir,{discover,connectionTimeoutMs:2000,launch:async()=>{launches++;reconnected=await fakeExtension(dir,{id:ext.id,label:'Personal'});}});await adapter.initializeBridge();
 const ext=await fakeExtension(dir,{label:'Personal'});adapter.bridge.updateProfile(ext.id,'Personal','Profile 3');ext.socket.destroy();await waitFor(()=>!adapter.bridge.has(ext.id));
 t.after(async()=>{await adapter.shutdown();reconnected?.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 const connected=await adapter.connect('','chrome',AbortSignal.timeout(5000),{mode:'existing',profileId:ext.id});assert.equal(connected.profile.id,ext.id);assert.equal(launches,1);
});

test('offline connection errors before page actions are marked not dispatched',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-offline-test-')),adapter=new BrowserAdapter(dir);await adapter.initializeBridge();const ext=await fakeExtension(dir,{label:'Personal'});ext.socket.destroy();await waitFor(()=>!adapter.bridge.has(ext.id));
 t.after(async()=>{await adapter.shutdown();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(adapter.connect('','chrome',AbortSignal.timeout(5000),{mode:'existing',profileId:ext.id}),e=>e.notDispatched&&/link it/i.test(e.message));
});

test('opening a mapped profile times out or cancels without launching it repeatedly',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-launch-timeout-'));let launches=0;
 const discover=async()=>[{channel:'chrome',profile:'Profile 3',name:'Personal',userDataDir:'fixture',running:false,debuggable:false,cdpEndpoint:null,available:true}];
 const adapter=new BrowserAdapter(dir,{discover,connectionTimeoutMs:180,launch:async()=>{launches++;}});await adapter.initializeBridge();const ext=await fakeExtension(dir,{label:'Personal'});adapter.bridge.updateProfile(ext.id,'Personal','Profile 3');ext.socket.destroy();await waitFor(()=>!adapter.bridge.has(ext.id));
 t.after(async()=>{await adapter.shutdown();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(adapter.connect('','chrome',AbortSignal.timeout(3000),{mode:'existing',profileId:ext.id}),e=>e.notDispatched&&/extension did not connect/i.test(e.message));assert.equal(launches,1);
 const controller=new AbortController();const pending=adapter.connect('','chrome',controller.signal,{mode:'existing',profileId:ext.id});setTimeout(()=>controller.abort(),30);await assert.rejects(pending,/abort/i);assert.equal(launches,2);
});

test('an explicitly named unpaired profile cannot fall through to a different signed-in account',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-unpaired-test-'));
 const discover=async()=>[{channel:'chrome',profile:'Profile 2',name:'School',userDataDir:'fixture',running:null,debuggable:false,cdpEndpoint:null,available:true}];
 const adapter=new BrowserAdapter(dir,{discover});await adapter.initializeBridge();const ext=await fakeExtension(dir,{label:'Personal',tabs:[{id:1,url:'https://classroom.test/',active:false}]});const store=await sharedStore(t,dir),coordinator=new BrowserCoordinator(adapter,store);
 t.after(async()=>{await adapter.shutdown();ext.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(coordinator.open('https://classroom.test/',{profileId:'unpaired-profile',requireExisting:true},AbortSignal.timeout(5000)),e=>e.notDispatched&&/unavailable/i.test(e.message));assert.equal(ext.requests.filter(r=>r.method==='open').length,0);
});

test('pairing alone does not create a personal resource preference',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-pair-memory-'));const adapter=new BrowserAdapter(dir);await adapter.initializeBridge();const store=await sharedStore(t,dir),ext=await fakeExtension(dir,{label:'School'}),coordinator=new BrowserCoordinator(adapter,store);
 t.after(async()=>{await adapter.shutdown();ext.socket.destroy();});
 const result=await coordinator.open('https://school.test/',{profileId:ext.id,requireExisting:true},AbortSignal.timeout(5000));assert.equal(result.profileId,ext.id);
 assert.equal((await store.call('memoryResolve',{entityId:'resource:https://school.test',predicate:'access.context'})).status,'missing');
});

test('public work can use a fresh browser without choosing a signed-in profile',async()=>{
 const calls=[],browser={bridge:{start:async()=>{},list:()=>[]},connected:false,sessionInfo:{mode:''},connect:async(_p,_c,_s,o)=>{calls.push(o.mode);},open:async url=>({url,verified:true})};
 const coordinator=new BrowserCoordinator(browser,{call:async()=>null});const result=await coordinator.open('https://public.test/',{request:'Read a public page',requireExisting:false},AbortSignal.timeout(5000));assert.equal(result.url,'https://public.test/');assert.deepEqual(calls,['fresh']);
});

test('a legacy mode cannot select an unverified account through automatic routing',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-debug-memory-'));const adapter=new BrowserAdapter(dir,{discover:async()=>[]});await adapter.initializeBridge();const store=await sharedStore(t,dir),coordinator=new BrowserCoordinator(adapter,store);
 t.after(()=>adapter.shutdown());await assert.rejects(coordinator.open('https://site.test/',{mode:'devtools',requireExisting:true},AbortSignal.timeout(5000)),e=>e.notDispatched&&/No installed/.test(e.message));
});

test('an unmapped saved profile does not fall back to a different account',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-mapping-test-'));const adapter=new BrowserAdapter(dir);await adapter.initializeBridge();const ext=await fakeExtension(dir,{label:'Personal'});
 t.after(async()=>{await adapter.shutdown();ext.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(adapter.connect('Profile 3','chrome',AbortSignal.timeout(5000),{mode:'auto'}),/Map the saved/);
 adapter.bridge.updateProfile(ext.id,'Personal','Profile 3');const connected=await adapter.connect('Profile 3','chrome',AbortSignal.timeout(5000),{mode:'existing'});assert.equal(connected.profile.id,ext.id);
});

test('an explicitly named paired profile takes precedence over a saved legacy endpoint',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-legacy-route-')),adapter=new BrowserAdapter(dir,{discover:async()=>[]});await adapter.initializeBridge();const ext=await fakeExtension(dir,{label:'hi'}),coordinator=new BrowserCoordinator(adapter,await sharedStore(t,dir));
 t.after(async()=>{await adapter.shutdown();ext.socket.destroy();fs.rmSync(dir,{recursive:true,force:true});});
 const result=await coordinator.open('https://example.test/',{profileId:ext.id,mode:'cdp',cdpEndpoint:'http://127.0.0.1:1',requireExisting:true},AbortSignal.timeout(5000));assert.equal(result.profileId,ext.id);assert.equal(adapter.sessionInfo.mode,'muon');
});

test('an unverified legacy connection requires confirmation and an unavailable endpoint is not a page action',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-legacy-offline-')),adapter=new BrowserAdapter(dir,{discover:async()=>[]}),coordinator=new BrowserCoordinator(adapter,await sharedStore(t,dir)),signal=AbortSignal.timeout(5000);t.after(async()=>{await adapter.shutdown();fs.rmSync(dir,{recursive:true,force:true});});
 await assert.rejects(coordinator.open('https://example.test/',{request:'Open my account',mode:'cdp',requireExisting:true},signal),e=>e.notDispatched&&/No installed/.test(e.message));
 await assert.rejects(adapter.connect('','chrome',signal,{mode:'cdp',cdpEndpoint:'http://127.0.0.1:1'}),e=>e.notDispatched&&/not responding/.test(e.message));
});

test('a model cannot silently choose a legacy debugging mode that was not configured',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-configured-mode-'));let config={mode:'auto'},calls=0;const store={call:async op=>op==='config'?config:null};const tools=new Tools(process.cwd(),dir,store,async()=>({}),async()=>{},()=>{});let mode;
 tools.browser.connect=async(_profile,_channel,_signal,options)=>{calls++;mode=options.mode;return {verified:true};};t.after(async()=>{await tools.close();fs.rmSync(dir,{recursive:true,force:true});});
 const context={taskId:'fixture',signal:AbortSignal.timeout(5000),source:'agent',facts:{},userAnswers:{},request:'open my site'};await tools.run('browser.connect',{mode:'cdp'},context,false);assert.equal(calls,0);
 config={mode:'cdp'};const result=await tools.run('browser.connect',{mode:'cdp'},context,false);assert.equal(result.connected,false);assert.equal(result.deferred,true);assert.equal(calls,0);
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
