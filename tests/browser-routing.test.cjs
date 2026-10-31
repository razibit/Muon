const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {BrowserAdapter,installedProfileId}=require('../dist/worker/brain/browser.cjs');
const {BrowserCoordinator}=require('../dist/worker/brain/browser-coordinator.cjs');
const {Store}=require('../dist/worker/brain/store.cjs');

async function fixture(t,{ready=false,mismatch=false,connectError=null}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-route-fixture-'));
 const item={channel:'chrome',profile:'Profile 2',name:'School',userDataDir:path.join(dir,'profile-root'),running:false,debuggable:false,cdpEndpoint:null,available:true};
 const calls={launch:[],navigate:[],debugOpen:[],connect:0,closed:0};let challenge='';
 const debug={onDisconnect:null,clearTarget:()=>{},connect:async()=>{calls.connect++;if(connectError)throw connectError;return {connected:true};},tabs:async()=>({tabs:[{id:1,url:mismatch?'http://127.0.0.1:1/other':challenge}]}),open:async url=>{calls.debugOpen.push(url);return {url,tabId:2,verified:true};},close:async()=>{calls.closed++;}};
 const native=async(op,args)=>{if(op==='browserChallenge')return {handle:123,pid:456};if(op==='browserNavigate'){calls.navigate.push(args);return {dispatched:true,verified:false};}if(op==='inspect')return {title:'Fixture',controls:[{name:'Ready',type:'Text'}]};if(op==='control')return {dispatched:true,verified:false};throw new Error('Unexpected native call '+op);};
 const adapter=new BrowserAdapter(dir,{discover:async()=>[item],launch:async(channel,profile,url,newWindow)=>{calls.launch.push({channel,profile,url,newWindow});if(url?.startsWith('http:'))challenge=url;},native,debugReady:async()=>ready,createDebug:()=>debug,connectionTimeoutMs:1000});
 const store=new Store(path.join(dir,'brain.sqlite'));await store.ready;const coordinator=new BrowserCoordinator(adapter,store);
 t.after(async()=>{await adapter.shutdown();await store.close();const target=fs.realpathSync(dir),base=fs.realpathSync(os.tmpdir());assert.ok(path.dirname(target).toLowerCase()===base.toLowerCase()&&path.basename(target).startsWith('muon-route-fixture-'));fs.rmSync(target,{recursive:true,force:true});});
 const profile=(await adapter.listProfiles())[0];return {adapter,store,coordinator,profile,item,calls,debug};
}

test('installed profile references are stable and distinguish browser, directory and data root',()=>{
 const item={channel:'chrome',profile:'Profile 2',userDataDir:'C:/example/user-data'};
 const id=installedProfileId(item);assert.match(id,/^installed:chrome:[a-f0-9]{32}$/);
 assert.equal(id,installedProfileId({...item}));assert.notEqual(id,installedProfileId({...item,profile:'Profile 3'}));
 assert.notEqual(id,installedProfileId({...item,channel:'msedge'}));assert.notEqual(id,installedProfileId({...item,userDataDir:'C:/other'}));
});

test('an unpaired closed profile asks for debugging setup then verifies the profile and reuses its connection',async t=>{
 const f=await fixture(t),signal=AbortSignal.timeout(10000);f.adapter.beginTask('task-one');
 assert.equal(f.profile.paired,false);assert.equal(f.profile.id,f.profile.installationId);
 await assert.rejects(f.coordinator.open('https://example.test/',{profileId:f.profile.id,requireExisting:true,taskId:'task-one'},signal),e=>e.code==='BROWSER_DEBUG_SETUP'&&e.profileId===f.profile.id&&e.notDispatched);
 assert.equal(f.calls.launch.length,2);assert.equal(f.calls.launch[0].profile,'Profile 2');assert.equal(f.calls.launch[0].newWindow,true);assert.match(f.calls.launch[1].url,/^chrome:\/\/inspect/);
 await f.adapter.finishTask('waiting');f.adapter.beginTask('task-one');
 const result=await f.coordinator.open('https://example.test/',{profileId:f.profile.id,requireExisting:true,taskId:'task-one',debugDecision:{profileId:f.profile.id,action:'continue'}},signal);
 assert.equal(result.url,'https://example.test/');assert.equal(f.calls.connect,1);assert.equal(f.adapter.sessionInfo.profileId,f.profile.id);
 await f.adapter.finishTask('completed');assert.equal(f.adapter.connected,true);f.adapter.beginTask('task-two');
 await f.coordinator.open('https://example.test/second',{profileId:f.profile.id,requireExisting:true,taskId:'task-two'},signal);
 assert.equal(f.calls.connect,1);assert.equal(f.calls.launch.length,2);assert.deepEqual(f.calls.debugOpen,['https://example.test/','https://example.test/second']);
});

test('a debugging connection to a different profile never opens the requested website',async t=>{
 const f=await fixture(t,{ready:true,mismatch:true}),signal=AbortSignal.timeout(10000);let watching=0;f.adapter.onDesktopActivity=async()=>{watching++;};
 const result=await f.coordinator.open('https://example.test/private',{profileId:f.profile.id,requireExisting:true},signal);
 assert.equal(result.mode,'desktop');assert.deepEqual(f.calls.debugOpen,[]);assert.equal(f.calls.closed,1);assert.equal(f.calls.navigate.length,1);assert.equal(watching,1);
 assert.match((await f.adapter.observe({},signal)).text,/Ready/);await assert.rejects(f.adapter.run('return 1',signal),/scripts are unavailable/i);
});

test('explicit desktop selection skips the debugger and targets only the checked window',async t=>{
 const f=await fixture(t),signal=AbortSignal.timeout(10000);
 await assert.rejects(f.adapter.openProfile(f.profile,'https://example.test/',signal),e=>e.code==='BROWSER_DEBUG_SETUP');
 const result=await f.adapter.openProfile(f.profile,'https://example.test/',signal,'desktop');
 assert.equal(result.mode,'desktop');assert.equal(f.calls.connect,0);assert.deepEqual(f.calls.navigate[0],{handle:123,pid:456,url:'https://example.test/'});
 assert.equal((await f.adapter.tabs(signal)).tabs[0].profileId,f.profile.id);await assert.rejects(f.adapter.select(1,signal),/selected browser window/);
});

test('a cancelled debugging connection never falls back to desktop',async t=>{
 const controller=new AbortController();const denied=Object.assign(new Error('aborted'),{notDispatched:true});
 const f=await fixture(t,{ready:true,connectError:denied});f.debug.connect=async()=>{controller.abort();throw denied;};
 await assert.rejects(f.adapter.openProfile(f.profile,'https://example.test/',controller.signal));assert.equal(f.calls.navigate.length,0);assert.equal(f.calls.debugOpen.length,0);
});

test('debugging denial or connection failure before dispatch can use the verified visible window',async t=>{
 const unavailable=Object.assign(new Error('Browser declined the connection'),{notDispatched:true});const f=await fixture(t,{ready:true,connectError:unavailable});
 const result=await f.adapter.openProfile(f.profile,'https://example.test/',AbortSignal.timeout(10000));assert.equal(result.mode,'desktop');assert.equal(f.calls.connect,1);assert.equal(f.calls.navigate.length,1);assert.equal(f.calls.debugOpen.length,0);
});

test('a debugger is never reused by an unrelated task without selecting its profile',async t=>{
 const f=await fixture(t,{ready:true});const signal=AbortSignal.timeout(10000);f.adapter.beginTask('first');await f.adapter.openProfile(f.profile,'https://example.test/',signal);
 await f.adapter.finishTask('completed');f.adapter.beginTask('second');assert.equal(f.adapter.sessionInfo.taskActive,false);
 await assert.rejects(f.adapter.tabs(signal),e=>e.notDispatched&&/Select the browser profile/.test(e.message));
 await assert.rejects(f.adapter.open('https://example.test/other',signal),e=>e.notDispatched&&/Select the browser profile/.test(e.message));
 assert.equal(f.calls.debugOpen.length,1);
});

test('unexpected debugger dismissal cancels an active task and does not retain a connection',async t=>{
 const f=await fixture(t,{ready:true});let stops=0;f.adapter.onUserStop=()=>{stops++;};f.adapter.beginTask('one');
 await f.adapter.openProfile(f.profile,'https://example.test/',AbortSignal.timeout(10000));f.debug.onDisconnect();
 assert.equal(stops,1);assert.equal(f.adapter.connected,false);assert.equal(f.calls.navigate.length,0);
});

test('route selection offers unpaired installed profiles and stores an explicit choice in shared memory',async t=>{
 const f=await fixture(t);const signal=AbortSignal.timeout(10000);
 await assert.rejects(f.coordinator.open('https://example.test/',{requireExisting:true,taskId:'one'},signal),e=>e.code==='INPUT_REQUIRED'&&e.choices.some(c=>c.value.entityRef===f.profile.id));
 await f.coordinator.remember('https://example.test/',f.profile.id);
 const memory=await f.store.call('memoryResolve',{entityId:'resource:https://example.test',predicate:'access.context'});assert.equal(memory.value.entityRef,f.profile.id);
 await assert.rejects(f.coordinator.open('https://example.test/',{requireExisting:true,taskId:'two'},signal),e=>e.code==='BROWSER_DEBUG_SETUP'&&e.profileId===f.profile.id);
});

test('repeated verified routes reuse one debugger without opening extra browser windows',async t=>{
 const f=await fixture(t,{ready:true});const signal=AbortSignal.timeout(15000);
 for(let i=0;i<40;i++){f.adapter.beginTask(`task-${i}`);const result=await f.adapter.openProfile(f.profile,`https://example.test/${i}`,signal);assert.equal(result.verified,true);await f.adapter.finishTask('completed');}
 assert.equal(f.calls.connect,1);assert.equal(f.calls.launch.length,1);assert.equal(f.calls.debugOpen.length,40);
});

test('development traces contain bounded metadata rather than addresses or profile labels',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-trace-test-')),old=process.env.MUON_BROWSER_TRACE_DIR;process.env.MUON_BROWSER_TRACE_DIR=dir;
 const f=await fixture(t,{ready:true});t.after(()=>{if(old===undefined)delete process.env.MUON_BROWSER_TRACE_DIR;else process.env.MUON_BROWSER_TRACE_DIR=old;const target=fs.realpathSync(dir),base=fs.realpathSync(os.tmpdir());assert.ok(path.dirname(target).toLowerCase()===base.toLowerCase()&&path.basename(target).startsWith('muon-trace-test-'));fs.rmSync(target,{recursive:true,force:true});});
 f.adapter.beginTask('sensitive-task');await f.adapter.openProfile(f.profile,'https://example.test/private?token=secret',AbortSignal.timeout(10000));
 const text=fs.readFileSync(path.join(dir,'browser.jsonl'),'utf8');assert.match(text,/MUON_BROWSER_TRACE_V1/);assert.doesNotMatch(text,/example\.test|secret|School|Profile 2|sensitive-task/);
 for(const line of text.trim().split('\n'))assert.doesNotThrow(()=>JSON.parse(line));
});
