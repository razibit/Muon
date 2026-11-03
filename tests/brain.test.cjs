const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Runtime}=require('../dist/worker/brain/runtime.cjs');
const {Tools,trainingObservationSnapshot}=require('../dist/worker/brain/tools.cjs');
const {validateGraph,validateBindings,bind,testPredicate,parseAnswer,accepts}=require('../dist/worker/brain/graph.cjs');
const port=(name,type='string')=>({name,type,description:name});
const ret=(values={},summary='Verified result')=>({id:'done',kind:'return',label:'Done',values,summary});
const procedure=(nodes,extra={})=>validateGraph({id:randomUUID(),version:1,title:'Fixture procedure',description:'A controlled fixture',inputs:[],outputs:[],entry:nodes[0].id,nodes,origin:'fixture',...extra});
async function storage(t){const folder=fs.mkdtempSync(path.join(os.tmpdir(),'muon-brain-'));const store=new Store(path.join(folder,'brain.sqlite'));await store.ready;t.after(()=>store.close());return {store,folder};}
async function runtime(t,planner,custom={}){
 const {store,folder}=await storage(t),events=[],calls=[];
 const host={catalog:()=>[],run:async(name,args,context,readOnly)=>{calls.push({name,args,readOnly});return custom[name]?custom[name](args,context):{value:'observed',verified:true};},startTask:async()=>{},endTask:async()=>{},cancel:async()=>{},close:async()=>{}};
 if(custom.__confirmBrowserProfile)host.confirmBrowserProfile=custom.__confirmBrowserProfile;
 const retrieval={search:async()=>store.call('procedures'),index:async()=>{},close:async()=>{}};
 const brain=new Runtime(store,retrieval,planner,host,(event,data)=>events.push({event,data:JSON.parse(JSON.stringify(data))}));await brain.initialize();return {brain,store,events,calls,folder};
}
test('training observation snapshots are bounded, remove binary data, and redact secret fields',()=>{
 const snapshot=trainingObservationSnapshot({value:'56',password:'hidden',nested:{access_token:'hidden',imageDataUrl:'data:image/png;base64,YWJj'}});assert.equal(snapshot.complete,true);assert.equal(snapshot.value.value,'56');assert.equal(snapshot.value.password,'[redacted]');assert.equal(snapshot.value.nested.access_token,'[redacted]');assert.equal(snapshot.value.nested.imageDataUrl.omitted,'binary-data-url');assert.ok(!JSON.stringify(snapshot).includes('YWJj'));
 const long=trainingObservationSnapshot({text:'x'.repeat(70000)});assert.equal(long.complete,false);assert.ok(long.bytes>64000);assert.equal(long.preview.length,12000);assert.match(long.sha256,/^[a-f0-9]{64}$/);const circular={};circular.self=circular;assert.deepEqual(trainingObservationSnapshot(circular),{complete:false,reason:'not-json'});
});
test('agent training observations are traceable but cannot stand in for independent evidence',async t=>{
 const {store,folder}=await storage(t),tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});t.after(()=>tools.close());const c={taskId:'trace-test',runId:'run',lessonId:'lesson-09',frameId:'frame',nodeId:'read',procedureId:'procedure',procedureVersion:1,signal:new AbortController().signal,source:'agent',userAnswers:{},facts:{}};
 assert.deepEqual(await tools.run('data.measure',{text:'56 px'},c,true),{raw:'56 px',value:56,unit:'px'});await tools.run('data.measure',{text:'7'}, {...c,runId:undefined},true);const events=await store.call('eventsPage',{taskId:c.taskId,after:0,limit:20}),results=events.events.filter(e=>e.kind==='tool.result');assert.equal(results.length,2);assert.equal(results[0].content.observationClass,'agent');assert.equal(results[0].content.observation.value.value,56);assert.equal(results[0].content.nodeId,'read');assert.equal(results[1].content.observation,undefined);assert.equal(await store.call('trainingEvidenceGet',{id:results[0].content.observationId,taskId:c.taskId}),null);
});
test('the browser element tool preserves independently measured focus state',async t=>{
 const {store,folder}=await storage(t),tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});t.after(()=>tools.close());tools.browser.element=async()=>({role:'spinbutton',name:'Weight',value:'36',disabled:false,focused:false,bounds:{x:1,y:2,width:3,height:4},url:'https://example.test/',observedAt:Date.now()});const c={taskId:'focus-test',signal:new AbortController().signal,source:'agent',userAnswers:{},facts:{}};assert.equal((await tools.run('browser.element',{role:'spinbutton',name:'Weight'},c,true)).focused,false);
});
test('graphs reject dangling edges, unbounded exits, duplicate identities, wrong bindings and prototype traversal',()=>{
 assert.throws(()=>procedure([{id:'a',kind:'observe',label:'read',tool:'read',args:{},output:'x',next:'missing'}]),/Dangling/);
 assert.throws(()=>procedure([{id:'a',kind:'observe',label:'loop',tool:'read',args:{},output:'x',next:'a',maxVisits:3}]),/No reachable/);
 assert.throws(()=>procedure([ret(),ret()]),/Duplicate/);
 assert.throws(()=>validateBindings([port('value','number')],{value:'3'}),/invalid/);
 assert.throws(()=>bind({$ref:'locals.__proto__'},{locals:{}}),/Unbound/);
 assert.equal(testPredicate({ref:'locals.missing',op:'exists'},{locals:{}}),false);
 assert.deepEqual(bind({nested:[{$ref:'inputs.x'}]},{inputs:{x:9}}),{nested:[9]});
});
test('typed answers parse natural replies and reject bad input without raw JSON errors',()=>{
 assert.equal(parseAnswer('string','Yes'),'Yes');assert.equal(parseAnswer('any','C:\\Users\\me\\folder'),'C:\\Users\\me\\folder');
 assert.equal(parseAnswer('boolean','Yes'),true);assert.equal(parseAnswer('boolean','No'),false);assert.equal(parseAnswer('boolean','true'),true);assert.equal(parseAnswer('boolean','false'),false);
 assert.equal(parseAnswer('number','42'),42);assert.equal(parseAnswer('number','-3.5'),-3.5);
 assert.deepEqual(parseAnswer('object','{"a":1}'),{a:1});assert.deepEqual(parseAnswer('array','[1, 2]'),[1,2]);
 for(const type of ['boolean','number','object','array'])for(const raw of ['maybe',''])assert.throws(()=>parseAnswer(type,raw),e=>!/Unexpected token|not valid JSON/.test(e.message),`${type} answer ${JSON.stringify(raw)} must fail with guidance, not a JSON syntax error`);
 for(const type of ['number','object','array'])assert.throws(()=>parseAnswer(type,'Yes'),e=>!/Unexpected token|not valid JSON/.test(e.message));
 assert.throws(()=>parseAnswer('boolean','maybe'),/Yes or No/);assert.throws(()=>parseAnswer('number','abc'),/number/);assert.throws(()=>parseAnswer('array','{"a":1}'),/array/);
 for(const [type,raw] of [['string','x'],['boolean','Yes'],['number','7'],['object','{}'],['array','[]'],['any','x']])assert.ok(accepts(type,parseAnswer(type,raw)),`${type} answer must satisfy the runtime type check`);
});
test('SQLite commits graph revisions and evidence atomically and preserves prior versions',async t=>{
 const {store}=await storage(t),p=procedure([ret()]);await store.call('saveProcedure',{procedure:p,taskId:'test',evidence:['verified fixture']});
 await assert.rejects(store.call('saveProcedure',{procedure:p,taskId:'test'}),/UNIQUE/);
 assert.equal((await store.call('events',{taskId:'test'})).length,1);
 await store.call('saveProcedure',{procedure:{...p,version:2},taskId:'test'});assert.equal((await store.call('procedure',{id:p.id,version:1})).version,1);
 assert.ok((await store.call('search',{query:'Fixture'})).length);
 assert.equal(Object.values(await store.call('integrity'))[0],'ok');
});
test('typed entity corrections retain provenance and supersede only the correct entity',async t=>{
 const {store}=await storage(t),entity={id:'john',type:'person',name:'John',aliases:['colleague']};
 await store.call('remember',{id:'fact1',entity,predicate:'facebookName',value:'John',source:'inferred'});
 await store.call('remember',{id:'fact2',entity,predicate:'facebookName',value:'John Weber',source:'user',supersedes:'fact1'});
 const memory=await store.call('memory');assert.equal(memory.facts.length,1);assert.equal(memory.facts[0].source,'user');assert.equal(memory.facts[0].value,'John Weber');
 await assert.rejects(store.call('remember',{id:'bad',entity:{...entity,id:'another'},predicate:'name',value:'x',source:'user',supersedes:'fact2'}),/Correction/);
 assert.equal((await store.call('memory')).entities.length,1,'failed correction rolls back entity too');
});
test('clarification suspends the exact node, rejects stale replies and composes a pinned subprocedure',async t=>{
 const child=procedure([ret({name:{$ref:'inputs.name'}})],{inputs:[port('name')],outputs:[port('name')]});
 const main=procedure([{id:'ask',kind:'ask',label:'Who?',question:'Which colleague?',output:'name',outputType:'string',next:'call'},{id:'call',kind:'call',label:'Resolve',procedureId:child.id,version:1,args:{name:{$ref:'locals.name'}},output:'person',next:'done'},ret({name:{$ref:'locals.person.name'}})],{outputs:[port('name')]});
 const {brain,store}=await runtime(t,{plan:async()=>({procedure:main,inputs:{}})});await store.call('saveProcedure',{procedure:child});await brain.submit('Find my colleague');await brain.wait();assert.equal(brain.current.status,'waiting');const q=brain.current.question;
 await assert.rejects(brain.submit('other task'),/current task/);await assert.rejects(brain.answer(q.taskId,'stale','John'),/no longer/);
 await brain.answer(q.taskId,q.id,'John');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(brain.current.result.values.name,'John');assert.equal((await store.call('procedure',{id:main.id,version:1})).status,'verified');
});
test('an ambiguous browser profile asks once, remembers the answer, and retries the original action',async t=>{
 const p=procedure([{id:'open',kind:'action',label:'Open site',tool:'browser.open',args:{url:'https://example.test/'},output:'opened',next:'done'},ret()]);let chosen,attempts=0;
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{'browser.open':(_a,c)=>{attempts++;if(!c.facts.context.browserSelection)throw Object.assign(new Error('Which profile?'),{notDispatched:true,code:'BROWSER_PROFILE_CHOICE',origin:'https://example.test',choices:[{label:'Work',value:'work'},{label:'Personal',value:'personal'}]});assert.equal(c.facts.context.browserSelection.profileId,'work');return {verified:true};},__confirmBrowserProfile:async(origin,id)=>{chosen={origin,id};}});
 await brain.submit('open my site');await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(brain.current.pendingAction,null);const q=brain.current.question;assert.equal(q.kind,'browser-profile');
 await brain.answer(q.taskId,q.id,'work');await brain.wait();assert.deepEqual(chosen,{origin:'https://example.test',id:'work'});assert.equal(brain.current.status,'completed');assert.equal(attempts,2);
});
test('choosing an unpaired browser profile pauses for setup without inventing a dispatched action',async t=>{
 const p=procedure([{id:'open',kind:'action',label:'Open site',tool:'browser.open',args:{url:'https://example.test/'},output:'opened',next:'done'},ret()]);let ready=false,confirmed=0;
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{'browser.open':(_a,c)=>{const setup=c.facts.context.browserSetupChoice;if(!setup)throw Object.assign(new Error('Which profile?'),{notDispatched:true,code:'BROWSER_PROFILE_CHOICE',origin:'https://example.test',choices:[{label:'School · needs setup',value:'setup:chrome:Profile%202'}]});assert.deepEqual(setup,{origin:'https://example.test',channel:'chrome',profile:'Profile 2'});if(!ready)throw Object.assign(new Error('Pair and link the profile first.'),{notDispatched:true,code:'BROWSER_PROFILE_SETUP',...setup});return {verified:true};},__confirmBrowserProfile:async()=>{confirmed++;}});
 await brain.submit('open my site');await brain.wait();const q=brain.current.question;await brain.answer(q.taskId,q.id,'setup:chrome:Profile%202');assert.equal(brain.current.status,'waiting');assert.equal(brain.current.pendingAction,null);assert.match(brain.current.error,/pair/i);assert.equal(confirmed,0);
 await brain.resume(brain.current.id);await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(brain.current.pendingAction,null);ready=true;const help=brain.current.question;await brain.answer(brain.current.id,help.id,'done');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(confirmed,0);
});
test('an offline paired profile blocks once rather than repeatedly opening browser windows',async t=>{
 const p=procedure([{id:'open',kind:'action',label:'Open site',tool:'browser.open',args:{url:'https://example.test/'},output:'opened',next:'done'},ret()]);let attempts=0,plans=0;
 const {brain}=await runtime(t,{plan:async()=>{plans++;return {procedure:p,inputs:{}};}},{'browser.open':()=>{attempts++;throw Object.assign(new Error('The paired extension did not connect.'),{notDispatched:true,code:'BROWSER_PROFILE_OFFLINE'});}});
 await brain.submit('open my site');await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(brain.current.pendingAction,null);assert.equal(attempts,1);assert.equal(plans,1);
});
test('successful learned request reuses graph with no new planner call and refreshes observations',async t=>{
 let plans=0,reads=0;const p=procedure([{id:'read',kind:'observe',label:'Read current state',tool:'read',args:{},output:'state',next:'done'},ret({value:{$ref:'locals.state.value'}})],{outputs:[port('value','number')]});
 const {brain}=await runtime(t,{plan:async()=>{plans++;return {procedure:p,inputs:{}};}},{read:()=>({value:++reads})});
 await brain.submit('read state');await brain.wait();assert.equal(brain.current.result.values.value,1);
 await brain.submit('read state');await brain.wait();assert.equal(brain.current.result.values.value,2);assert.equal(plans,1);
});
test('quoted verified parameter is rebound locally only for identical intent and context',async t=>{
 const p=procedure([{id:'read',kind:'observe',label:'Read input',tool:'read',args:{folder:{$ref:'inputs.folder'}},output:'state',next:'done'},ret({value:{$ref:'locals.state.value'}})],{inputs:[port('folder')],outputs:[port('value')]});
 let plans=0;const {brain,events}=await runtime(t,{plan:async()=>{plans++;return {procedure:procedure([ret()]),inputs:{}};}},{read:a=>({value:a.folder})});
 await brain.submit('Inspect folder "first"',{profile:'A'},{procedure:p,inputs:{folder:'first'}});await brain.wait();
 await brain.submit('Inspect folder "second"',{profile:'A'});await brain.wait();assert.equal(brain.current.result.values.value,'second');assert.equal(plans,0);
 await brain.submit('Inspect folder "third"',{profile:'A'});await brain.wait();assert.equal(brain.current.result.values.value,'third');assert.equal(plans,0,'equivalent prior templates do not cause ambiguity');
 assert.ok(events.some(e=>e.event==='task'&&e.data.context?.initial?.inputs?.folder==='second'));
 await brain.submit('Delete folder "fourth"',{profile:'A'});await brain.wait();assert.equal(plans,1,'different action falls back to planning');
 await brain.submit('Inspect folder "fifth"',{profile:'B'});await brain.wait();assert.equal(plans,2,'different profile falls back');
});
test('hardcoded values in verified graphs never qualify for parameter reuse',async t=>{
 const p=procedure([{id:'read',kind:'observe',label:'Read input',tool:'read',args:{folder:{$ref:'inputs.folder'},old:'first'},output:'state',next:'done'},ret()],{inputs:[port('folder')]});let plans=0;
 const {brain}=await runtime(t,{plan:async()=>{plans++;return {procedure:procedure([ret()]),inputs:{}};}});
 await brain.submit('Inspect folder "first"',{},{procedure:p,inputs:{folder:'first'}});await brain.wait();await brain.submit('Inspect folder "second"');await brain.wait();assert.equal(plans,1);
});
test('input values preserve internal whitespace and exact requests do not collapse whitespace',async t=>{
 let plans=0;const p=procedure([{id:'read',kind:'observe',label:'Read',tool:'read',args:{folder:{$ref:'inputs.folder'}},output:'state',next:'done'},ret({folder:{$ref:'inputs.folder'}})],{inputs:[port('folder')],outputs:[port('folder')]});
 const {brain}=await runtime(t,{plan:async()=>{plans++;return {procedure:procedure([ret()]),inputs:{}};}});
 await brain.submit('Inspect folder "first"',{},{procedure:p,inputs:{folder:'first'}});await brain.wait();
 await brain.submit('Inspect folder "two  spaces"');await brain.wait();assert.equal(brain.current.result.values.folder,'two  spaces');assert.equal(plans,0);
 await brain.submit('Inspect  folder "first"');await brain.wait();assert.equal(plans,1,'literal spacing in request framing is significant');
 await brain.submit('Inspect folder "line\nbreak"');await brain.wait();assert.equal(plans,2,'control characters cannot be used as a template capture');
});
test('legacy whitespace-normalized bindings cannot produce an exact or template hit',async t=>{
 const p=procedure([{id:'read',kind:'observe',label:'Read',tool:'read',args:{folder:{$ref:'inputs.folder'}},output:'state',next:'done'},ret()],{inputs:[port('folder')]});let plans=0;
 const {brain,store}=await runtime(t,{plan:async()=>{plans++;return {procedure:procedure([ret()]),inputs:{}};}});
 await brain.submit('seed task',{},{procedure:p,inputs:{folder:'A  B'}});await brain.wait();
 await store.call('saveBinding',{request:'Inspect file "A B"\n{}',procedureId:p.id,version:1,inputs:{folder:'A  B'}});
 await brain.submit('Inspect file "A B"');await brain.wait();assert.equal(plans,1);assert.equal(brain.current.status,'completed');
});
test('repeated literals and pinned child procedures do not qualify for parameter reuse',async t=>{
 let plans=0;const {brain,store}=await runtime(t,{plan:async()=>{plans++;return {procedure:procedure([ret()]),inputs:{}};}});
 const direct=procedure([{id:'read',kind:'observe',label:'Read',tool:'read',args:{folder:{$ref:'inputs.folder'}},output:'state',next:'done'},ret()],{inputs:[port('folder')]});
 await brain.submit('Compare "first" with "first"',{},{procedure:direct,inputs:{folder:'first'}});await brain.wait();
 await brain.submit('Compare "second" with "second"');await brain.wait();assert.equal(plans,1);
 const child=procedure([ret()],{inputs:[port('folder')]});await store.call('saveProcedure',{procedure:child});
 const parent=procedure([{id:'call',kind:'call',label:'Child',procedureId:child.id,version:1,args:{folder:{$ref:'inputs.folder'}},output:'r',next:'done'},ret()],{inputs:[port('folder')]});
 await brain.submit('Inspect folder "first"',{},{procedure:parent,inputs:{folder:'first'}});await brain.wait();await brain.submit('Inspect folder "second"');await brain.wait();assert.equal(plans,2);
});
test('newly discovered subpath rewires a new revision; next run reuses the discovered path',async t=>{
 const gap=procedure([{id:'gap',kind:'learn',label:'Discover',instruction:'Find an operation',output:'discovered',next:'done'},ret()]);const child=procedure([{id:'read',kind:'observe',label:'Read',tool:'read',args:{},output:'state',next:'done'},ret()]);let plans=0;
 const {brain,store}=await runtime(t,{plan:async()=>({procedure:++plans===1?gap:child,inputs:{}})});
 await brain.submit('discover');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(plans,2);assert.equal((await store.call('procedure',{id:gap.id,version:2})).nodes[0].kind,'call');
 await brain.submit('discover');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(plans,2);assert.equal((await store.call('procedure',{id:gap.id,version:1})).nodes[0].kind,'learn');
});

test('a learned gap keeps caller input bindings when reused with a changed folder',async t=>{
 const main=procedure([{id:'gap',kind:'learn',label:'Learn folder step',instruction:'Read the supplied folder',output:'found',next:'done'},ret({folder:{$ref:'locals.found.folder'}})],{inputs:[port('folder')],outputs:[port('folder')]});
 const child=procedure([ret({folder:{$ref:'inputs.folder'}})],{inputs:[port('folder')],outputs:[port('folder')]});const {brain,store}=await runtime(t,{plan:async()=>({procedure:child,inputs:{folder:'first'}})});
 await brain.submit('learn folder',{},{procedure:main,inputs:{folder:'first'}});await brain.wait();assert.equal(brain.current.result.values.folder,'first');const revised=await store.call('procedure',{id:main.id,version:2});assert.deepEqual(revised.nodes[0].args.folder,{$ref:'inputs.folder'});
 const wrapper=procedure([{id:'call',kind:'call',label:'Reuse changed binding',procedureId:revised.id,version:revised.version,args:{folder:'second'},output:'result',next:'done'},ret({folder:{$ref:'locals.result.folder'}})],{outputs:[port('folder')]});await brain.submit('use another folder',{},{procedure:wrapper,inputs:{}});await brain.wait();assert.equal(brain.current.result.values.folder,'second');
});
test('a learned gap unwraps its single same-named output for later nodes',async t=>{
 const main=procedure([{id:'gap',kind:'learn',label:'Learn control',instruction:'Identify the control',output:'control',next:'done'},ret({name:{$ref:'locals.control.name'}})],{outputs:[port('name')]});
 const child=procedure([ret({control:{name:'Whiteboard'}})],{outputs:[port('control','object')]});const {brain,store}=await runtime(t,{plan:async()=>({procedure:child,inputs:{}})});
 await brain.submit('learn control',{},{procedure:main,inputs:{}});await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(brain.current.result.values.name,'Whiteboard');
 const revised=await store.call('procedure',{id:main.id,version:2});assert.equal(revised.nodes[0].resultPath,'control');
});
test('an uncertain action is blocked without replay; cancellation stops later nodes',async t=>{
 const p=procedure([{id:'write',kind:'action',label:'Write',tool:'write',args:{},output:'result',next:'done'},ret()]);let writes=0;
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{write:()=>{writes++;throw new Error('Connection lost after dispatch');}});
 await brain.submit('write');await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(writes,1);assert.equal(brain.current.pendingAction.tool,'write');await brain.cancel();assert.equal(brain.current.status,'cancelled');assert.equal(writes,1);
});
test('runtime blocks completion after an unverified external effect',async t=>{
 const p=procedure([{id:'write',kind:'action',label:'Write',tool:'write',args:{},output:'result',next:'done'},ret()]);
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{write:()=>({verified:false})});await brain.submit('write');await brain.wait();assert.equal(brain.current.status,'waiting');
});
test('restart recovers interrupted task as paused and never dispatches work automatically',async t=>{
 const {brain,store,calls}=await runtime(t,{plan:async()=>{throw new Error('Should not plan on startup');}});
 await store.call('saveTask',{task:{id:'interrupted',status:'running',updatedAt:new Date().toISOString(),frames:[],pendingAction:{tool:'write'},question:null}});await brain.initialize();assert.equal((await brain.get('interrupted')).status,'paused');assert.equal(calls.length,0);
 await brain.submit('second task');await brain.wait();assert.equal((await store.call('task',{id:'interrupted'})).status,'paused');
});
test('restart clears the old offline-profile connection warning without replaying page actions',async t=>{
 const {brain,store,calls}=await runtime(t,{plan:async()=>{throw new Error('No planning expected');}});
 const task={id:'offline-connect',request:'open a site',status:'blocked',updatedAt:new Date().toISOString(),frames:[],pendingAction:{nodeId:'connect',tool:'browser.connect',args:{},at:new Date().toISOString()},question:null,error:'The hi browser profile is not connected. Open that profile and check the Muon extension.',context:{},result:null};
 await store.call('saveTask',{task});await brain.initialize();const recovered=await brain.get(task.id);assert.equal(recovered.status,'paused');assert.equal(recovered.pendingAction,null);assert.doesNotMatch(recovered.error,/action dispatch/);assert.equal(calls.length,0);
});
test('resuming an old offline connection defers selection until the website is opened',async t=>{
 const p=procedure([{id:'connect',kind:'action',label:'Connect',tool:'browser.connect',args:{},output:'connection',next:'open'},{id:'open',kind:'action',label:'Open',tool:'browser.open',args:{url:'https://example.test/'},output:'opened',next:'done'},ret()]);let opens=0;
 const {brain,store,calls}=await runtime(t,{plan:async()=>{throw new Error('No replanning expected');}},{'browser.open':()=>{opens++;return {verified:true};}});
 const task={id:'offline-resume',request:'open my site',status:'blocked',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),frames:[{id:'frame',procedure:p,nodeId:'connect',inputs:{},locals:{},visits:{},evidence:{}}],pendingAction:{nodeId:'connect',tool:'browser.connect',args:{},at:new Date().toISOString()},question:null,error:'The hi browser profile is not connected. Open that profile and check the Muon extension.',context:{},result:null,steps:0,repairs:0,planRevision:1,timings:{}};
 await store.call('saveTask',{task});await brain.initialize();await brain.resume(task.id);await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(opens,1);assert.equal(calls.some(c=>c.name==='browser.connect'),false);assert.equal(brain.current.pendingAction,null);
});

test('an old observation cannot verify a later effect',async t=>{
 const p=procedure([{id:'read',kind:'observe',label:'Before',tool:'read',args:{},output:'state',next:'write'},{id:'write',kind:'action',label:'Change',tool:'write',args:{},output:'effect',next:'check'},{id:'check',kind:'verify',label:'Check',condition:{ref:'locals.state.ok',op:'truthy'},message:'Not proven',next:'done'},ret()]);
 let plans=0;const {brain}=await runtime(t,{plan:async()=>{if(plans++)throw new Error('No repair fixture');return {procedure:p,inputs:{}};}},{read:()=>({ok:true}),write:()=>({verified:false})});
 await brain.submit('change');await brain.wait();assert.equal(brain.current.status,'waiting');assert.ok(brain.current.context.unverified.length);
});

test('a fresh observation verifies a dispatched effect',async t=>{
 const p=procedure([{id:'write',kind:'action',label:'Change',tool:'write',args:{},output:'effect',next:'read'},{id:'read',kind:'observe',label:'After',tool:'read',args:{},output:'state',next:'check'},{id:'check',kind:'verify',label:'Check',condition:{ref:'locals.state.ok',op:'truthy'},message:'Not proven',next:'done'},ret()]);
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{read:()=>({ok:true}),write:()=>({verified:false})});await brain.submit('change');await brain.wait();assert.equal(brain.current.status,'completed');
});

test('browser text verification must select the text field of the page observation',async t=>{
 const nodes=[{id:'click',kind:'action',label:'Click',tool:'browser.act',args:{},output:'clicked',next:'read'},{id:'read',kind:'observe',label:'Read result',tool:'browser.observe',args:{},output:'page',next:'check'},{id:'check',kind:'verify',label:'Check result',condition:{ref:'locals.page',op:'contains',value:'background check'},message:'Expected result missing',next:'done'},ret()];
 assert.throws(()=>procedure(nodes),/locals\.page\.text/);
 const valid=nodes.map(n=>n.id==='check'?{...n,condition:{...n.condition,ref:'locals.page.text'}}:n),p=procedure(valid);
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{'browser.act':()=>({verified:false}),'browser.observe':()=>({text:'Result: background check'})});
 await brain.submit('check page text');await brain.wait();assert.equal(brain.current.status,'completed');
});

test('a failed browser verification cannot be replaced by a generated success',async t=>{
 const p=procedure([{id:'click',kind:'action',label:'Click',tool:'browser.act',args:{},output:'clicked',next:'read'},{id:'read',kind:'observe',label:'Read result',tool:'browser.observe',args:{},output:'page',next:'check'},{id:'check',kind:'verify',label:'Check result',condition:{ref:'locals.page.text',op:'contains',value:'background check'},message:'Expected result missing',next:'done'},ret()]);
 let plans=0;const {brain}=await runtime(t,{plan:async()=>{plans++;return {procedure:p,inputs:{}};}},{'browser.act':()=>({verified:false}),'browser.observe':()=>({text:'Waiting'})});
 await brain.submit('check browser result');await brain.wait();assert.equal(brain.current.status,'waiting');assert.match(brain.current.error,/Expected result missing/);assert.equal(brain.current.result,null);assert.equal(plans,1);
});

test('model interpretation alone cannot verify an unverified browser action',async t=>{
 const p=procedure([{id:'click',kind:'action',label:'Click',tool:'browser.act',args:{},output:'clicked',next:'read'},{id:'read',kind:'observe',label:'Read result',tool:'browser.observe',args:{},output:'page',next:'interpret'},{id:'interpret',kind:'reason',label:'Interpret',instruction:'Extract result',context:{page:{$ref:'locals.page'}},output:'result',outputType:'string',next:'check'},{id:'check',kind:'verify',label:'Check result',condition:{ref:'locals.result',op:'equals',value:'background check'},message:'Expected result missing',next:'done'},ret()]);
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}}),reason:async()=> 'background check'},{'browser.act':()=>({verified:false}),'browser.observe':()=>({text:'Waiting'})});
 await brain.submit('check browser interpretation');await brain.wait();assert.equal(brain.current.status,'waiting');assert.match(brain.current.error,/directly against a fresh page or tab observation/);assert.equal(brain.current.result,null);
});

test('a tab listing alone cannot verify a page action',async t=>{
 const p=procedure([{id:'click',kind:'action',label:'Click',tool:'browser.act',args:{},output:'clicked',next:'read'},{id:'read',kind:'observe',label:'List tabs',tool:'browser.tabs',args:{},output:'tabs',next:'check'},{id:'check',kind:'verify',label:'Check result',condition:{ref:'locals.tabs.open',op:'truthy'},message:'Expected result missing',next:'done'},ret()]);
 const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{'browser.act':()=>({verified:false}),'browser.tabs':()=>({open:true})});
 await brain.submit('check page action');await brain.wait();assert.equal(brain.current.status,'waiting');assert.match(brain.current.error,/current page/);assert.equal(brain.current.result,null);
});

test('answering a paused question refreshes dependent observations without replaying writes',async t=>{
 const p=procedure([{id:'read',kind:'observe',label:'Read',tool:'read',args:{},output:'state',next:'ask'},{id:'ask',kind:'ask',label:'Clarify',question:'Which value?',output:'answer',outputType:'string',next:'write'},{id:'write',kind:'action',label:'Use current value',tool:'write',args:{value:{$ref:'locals.state.value'}},output:'effect',next:'done'},ret()]);
 let value=1,writes=[];const {brain}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{read:()=>({value}),write:a=>{writes.push(a.value);return {verified:true};}});await brain.submit('read then clarify');await brain.wait();const question=brain.current.question;value=2;await brain.pause(question.taskId);await brain.resume(question.taskId);await brain.answer(question.taskId,question.id,'Proceed');await brain.wait();assert.equal(brain.current.status,'completed');assert.deepEqual(writes,[2]);
});

test('repair preserves an output shape and reuses the replacement revision',async t=>{
 const p=procedure([{id:'read',kind:'observe',label:'Read old control',tool:'old',args:{},output:'state',next:'done'},ret({value:{$ref:'locals.state.value'}})],{outputs:[port('value','number')]});
 const repair=procedure([{id:'new',kind:'observe',label:'Read new control',tool:'new',args:{},output:'actual',next:'done'},ret({replacement:{$ref:'locals.actual'}})],{outputs:[port('replacement','object')]});let plans=0;
 const {brain}=await runtime(t,{plan:async()=>({procedure:++plans===1?p:repair,inputs:{}})},{old:()=>{throw new Error('Control changed');},new:()=>({value:7})});
 await brain.submit('read control');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(brain.current.result.values.value,7);await brain.submit('read control');await brain.wait();assert.equal(brain.current.result.values.value,7);assert.equal(plans,2);
});

test('cancellation aborts a pending model call and never runs its proposed action',async t=>{
 let started;const ready=new Promise(r=>started=r);const {brain,calls}=await runtime(t,{plan:async(task,candidates,tools,signal)=>{started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));}});
 await brain.submit('wait for planning');await ready;await brain.cancel();assert.equal(brain.current.status,'cancelled');assert.equal(calls.length,0);
});

test('runtime dependency installation requires a matching task answer',async t=>{
 const {store,folder}=await storage(t),tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});t.after(()=>tools.close());const c={taskId:'install-test',signal:new AbortController().signal,source:'agent',userAnswers:{approval:'yes'},facts:{}};
 await assert.rejects(tools.run('dependency.install',{package:'some-package',version:'1.0.0',approvalKey:'approval'},c,false),/Ask the user/);
 await assert.rejects(tools.run('dependency.install',{package:'some-package',version:'latest',approvalKey:'approval'},c,false),/exact package/);
});

test('exact request reuse is scoped to the supplied folder or other task context',async t=>{
 let plans=0;const {brain}=await runtime(t,{plan:async task=>{plans++;return {procedure:procedure([ret({folder:{$ref:'inputs.folder'}})],{inputs:[port('folder')],outputs:[port('folder')]}),inputs:{folder:task.context.folder}};}});
 await brain.submit('Inspect my folder',{folder:'first'});await brain.wait();await brain.submit('Inspect my folder',{folder:'second'});await brain.wait();assert.equal(plans,2);assert.equal(brain.current.result.values.folder,'second');
});

test('cancellation during task creation prevents delayed work from starting',async t=>{
 const {brain,store,calls}=await runtime(t,{plan:async()=>({procedure:procedure([ret()]),inputs:{}})});const original=store.call.bind(store);let release;const gate=new Promise(r=>release=r);let intercepted=false;store.call=async(op,args)=>{if(op==='tasks'&&!intercepted){intercepted=true;await gate;}return original(op,args);};
 const creating=brain.submit('cancel before created');const cancelled=brain.cancel();release();await assert.rejects(creating,/cancelled/);await cancelled;assert.equal(calls.length,0);await brain.submit('new task');await brain.wait();assert.equal(brain.current.status,'completed');
});

test('cancellation while answering prevents the continuation from dispatching',async t=>{
 const p=procedure([{id:'ask',kind:'ask',label:'Wait',question:'Continue?',output:'answer',outputType:'string',next:'write'},{id:'write',kind:'action',label:'Write',tool:'write',args:{},output:'result',next:'done'},ret()]);
 const {brain,store,calls}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})});await brain.submit('ask then write');await brain.wait();const q=brain.current.question,original=store.call.bind(store);let release;const gate=new Promise(r=>release=r);store.call=async(op,args)=>{if(op==='saveTask'&&args.event?.kind==='question.answered')await gate;return original(op,args);};
 const answering=brain.answer(q.taskId,q.id,'yes'),cancelled=brain.cancel();release();await assert.rejects(answering,/cancelled/);await cancelled;assert.equal(calls.length,0);assert.equal(brain.current.status,'cancelled');
});

test('storage close is idempotent and later requests reject without hanging',async t=>{
 const {store}=await storage(t);await Promise.all([store.close(),store.close()]);await assert.rejects(store.call('tasks'),/closed/);
});

test('documented API observations use only configured origins and methods',async t=>{
 const http=require('node:http');let requests=0;const server=http.createServer((_,res)=>{requests++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const {store,folder}=await storage(t),tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});t.after(()=>tools.close());const c={taskId:'api-test',signal:new AbortController().signal,source:'agent',userAnswers:{},facts:{}};
 const baseUrl=`http://127.0.0.1:${server.address().port}/`;await store.call('setConfig',{key:'services',value:[{id:'fixture',baseUrl,documentationUrl:baseUrl+'docs',methods:['GET']}]});
 const read=await tools.run('api.read',{service:'fixture',path:'status'},c,true);assert.equal(read.json.ok,true);assert.equal(read.verified,true);
 await assert.rejects(tools.run('api.request',{service:'fixture',path:'status',method:'DELETE'},c,false),/Method/);await assert.rejects(tools.run('api.read',{service:'fixture',path:'https://example.invalid/'},c,true),/origin/);assert.equal(requests,1);
});
test('file tool rejects stale identity and extension conversion, then verifies a real rename',async t=>{
 const {store,folder}=await storage(t),tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});t.after(()=>tools.close());
 const file=path.join(folder,'report.pdf');fs.writeFileSync(file,'%PDF-1.4\nfixture');const s=fs.statSync(file),context={taskId:'rename-test',signal:new AbortController().signal,source:'agent',userAnswers:{},facts:{}};
 await assert.rejects(tools.run('files.rename',{path:file,name:'report.docx',expectedSize:s.size,expectedMtime:s.mtimeMs},context,false),/conversion/);
 await assert.rejects(tools.run('files.rename',{path:file,name:'final.pdf',expectedSize:1,expectedMtime:s.mtimeMs},context,false),/changed/);
 await assert.rejects(tools.run('files.rename',{},context,true),/observation/);
 const result=await tools.run('files.rename',{path:file,name:'final.pdf',expectedSize:s.size,expectedMtime:s.mtimeMs},context,false);assert.equal(result.verified,true);assert.equal(fs.existsSync(file),false);assert.equal(fs.readFileSync(result.path,'utf8'),'%PDF-1.4\nfixture');
 assert.equal((await tools.run('files.inspect',{path:file},context,true)).exists,false,'absence is an observation, not an execution failure');
});

test('watched rename preserves before-action evidence for comparison and return',async t=>{
 const {store,folder}=await storage(t),source=path.join(folder,'draft.pdf');fs.writeFileSync(source,'Synthetic PDF fixture');const tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});
 const p=procedure([{id:'list',kind:'observe',label:'Watch folder',tool:'files.list',args:{folder},output:'listing',next:'before'},{id:'before',kind:'observe',label:'Before',tool:'files.inspect',args:{path:source},output:'before',next:'rename'},{id:'rename',kind:'action',label:'Rename',tool:'files.rename',args:{path:source,name:'final.pdf',expectedSize:{$ref:'locals.before.size'},expectedMtime:{$ref:'locals.before.mtime'}},output:'renamed',next:'after'},{id:'after',kind:'observe',label:'After',tool:'files.inspect',args:{path:{$ref:'locals.renamed.path'}},output:'after',next:'check'},{id:'check',kind:'verify',label:'Compare before and after',condition:{ref:'locals.after.size',op:'equals',value:{$ref:'locals.before.size'}},message:'Size changed',next:'done'},ret({original:{$ref:'locals.before'},final:{$ref:'locals.after'}})],{outputs:[port('original','object'),port('final','object')]});
 const brain=new Runtime(store,{search:async()=>[],index:async()=>{},close:async()=>{}},{plan:async()=>({procedure:p,inputs:{}})},tools,()=>{});t.after(()=>brain.close());await brain.initialize();await brain.submit('Rename and preserve original evidence');await brain.wait();assert.equal(brain.current.status,'completed',brain.current.error);assert.equal(brain.current.result.values.original.path,source);assert.equal(fs.existsSync(source),false);assert.equal(brain.current.result.values.original.size,brain.current.result.values.final.size);
 const events=await store.call('events',{taskId:brain.current.id});assert.ok(events.length<100,'journal changes do not feed back into the watcher');
});
test('generated scripts require fixtures, validate output and retain a versioned artifact',async t=>{
 const {store,folder}=await storage(t),tools=new Tools(path.resolve(__dirname,'..'),folder,store,async()=>({}),async()=>{},()=>{});t.after(()=>tools.close());const c={taskId:'script-test',signal:new AbortController().signal,source:'agent',userAnswers:{},facts:{}};
 const script=await tools.run('script.prepare',{code:'export async function run(input){return {sum:input.a+input.b};}',inputs:{a:'number',b:'number'},outputs:{sum:'number'},effects:[],dependencies:[]},c,false);
 await assert.rejects(tools.run('script.run',{id:script.id,input:{a:1,b:2}},c,false),/Test this script/);
 await tools.run('script.test',{id:script.id,input:{a:2,b:3},expected:{sum:5}},c,false);const result=await tools.run('script.run',{id:script.id,input:{a:4,b:7}},c,false);assert.equal(result.value.sum,11);assert.equal(result.verified,false);
});


test('shared memory resolves structured references and reports ambiguity, stale values and forgetting',async t=>{
 const {store}=await storage(t),profile={id:'profile',type:'browserProfile',name:'School',aliases:[]},resource={id:'resource',type:'resource',name:'Classroom',aliases:['classroom']};
 await store.call('ensureEntity',{entity:profile});
 const first=await store.call('remember',{entity:resource,predicate:'access.context',value:{nested:[{entityRef:'profile'},true,3,null]},source:'user'});
 let result=await store.call('memoryResolve',{query:'classroom',predicate:'access.context'});assert.equal(result.status,'resolved');assert.equal(result.value.nested[0].entityRef,'profile');
 await assert.rejects(store.call('remember',{entity:resource,predicate:'access.context',value:{entityRef:'missing'},source:'user'}),/Unknown entity/);
 await store.call('remember',{entity:resource,predicate:'access.context',value:'different',source:'user'});assert.equal((await store.call('memoryResolve',{entityId:'resource',predicate:'access.context'})).status,'ambiguous');
 await store.call('memoryForget',{id:first.id});assert.equal((await store.call('memoryResolve',{entityId:'resource',predicate:'access.context'})).value,'different');
 await store.call('remember',{entity:resource,predicate:'expired',value:1,source:'observed',evidence:{tool:'fixture'},expires:'2000-01-01'});assert.equal((await store.call('memoryResolve',{entityId:'resource',predicate:'expired'})).status,'stale');
 await store.call('remember',{entity:resource,predicate:'guess',value:'x',source:'inferred',taskId:'one'});assert.equal((await store.call('memoryResolve',{entityId:'resource',predicate:'guess',taskId:'one'})).status,'missing');
});

test('memory answer and task checkpoint roll back together',async t=>{
 const {store}=await storage(t);const entity={id:'atomic',type:'folder',name:'Output',aliases:[]};
 await assert.rejects(store.call('saveTask',{memoryRecord:{entity,predicate:'path',value:'fixture',source:'user'},task:null}));
 assert.equal((await store.call('memoryFind',{entityId:'atomic'})).facts.length,0);assert.equal((await store.call('memoryFind',{entityId:'atomic'})).entities.length,0);
});

test('a missing variable at step seven is saved, reused and corrected without replaying earlier steps',async t=>{
 const entity={id:'destination',type:'folder',name:'Destination',aliases:['output']};
 const prefix=Array.from({length:6},(_,i)=>({id:'step'+i,kind:'observe',label:'Read',tool:'read',args:{},output:'read'+i,next:i===5?'use':'step'+(i+1)}));
 const p=procedure([...prefix,{id:'use',kind:'observe',label:'Use destination',tool:'use',args:{path:{$ref:'memory.destination'}},memoryRequirements:[{name:'destination',entityId:entity.id,predicate:'path',question:'Which output folder?',outputType:'string'}],output:'used',next:'done'},ret({path:{$ref:'locals.used.path'}})],{outputs:[port('path')]});
 let reads=0;const {brain,store}=await runtime(t,{plan:async()=>({procedure:{...p,id:randomUUID()},inputs:{}})},{read:()=>{reads++;return {};},use:a=>a});await store.call('ensureEntity',{entity});
 await brain.submit('use output folder');await brain.wait();assert.equal(brain.current.question.nodeId,'use');assert.equal(reads,6);const q=brain.current.question;
 await brain.answer(q.taskId,q.id,'C:/fixture-one');await brain.wait();assert.equal(brain.current.result.values.path,'C:/fixture-one');assert.equal(reads,6);
 await brain.submit('use output folder');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(brain.current.result.values.path,'C:/fixture-one');
 const current=await store.call('memoryResolve',{entityId:entity.id,predicate:'path'});await store.call('remember',{entity,predicate:'path',value:'C:/fixture-two',source:'user',supersedes:current.factId});
 await brain.submit('use output folder');await brain.wait();assert.equal(brain.current.result.values.path,'C:/fixture-two');
});

test('the same memory path handles contacts and rejects stale correction revisions',async t=>{
 const {store}=await storage(t),entity={id:'person',type:'contact',name:'Alex',aliases:['alex']};
 const saved=await store.call('remember',{entity,predicate:'address',value:{service:'fixture',id:42},source:'user'});
 assert.equal((await store.call('memoryResolve',{query:'alex',predicate:'address'})).value.id,42);
 await assert.rejects(store.call('remember',{entity,predicate:'address',value:{id:43},source:'user',supersedes:saved.id,expectedRevision:0}),/Memory changed/);
});


test('temporary overrides do not replace durable choices or leak to another task',async t=>{
 const {store}=await storage(t),entity={id:'scope',type:'resource',name:'Scope fixture',aliases:[]};
 await store.call('remember',{entity,predicate:'context',value:'usual',source:'user'});
 await store.call('remember',{entity,predicate:'context',value:'once',source:'user',scope:'task',taskId:'one',replaceCurrent:true});
 assert.equal((await store.call('memoryResolve',{entityId:'scope',predicate:'context',taskId:'one'})).value,'once');
 assert.equal((await store.call('memoryResolve',{entityId:'scope',predicate:'context',taskId:'two'})).value,'usual');
});


test('a concurrent memory correction rejects stale dispatch before journaling an action',async t=>{
 const {store}=await storage(t),entity={id:'race',type:'resource',name:'Race fixture',aliases:[]};
 const revision=await store.call('memoryRevision');await store.call('remember',{entity,predicate:'target',value:'new target',source:'user'});
 await assert.rejects(store.call('saveTask',{task:{id:'race-task',status:'running',context:{memoryRevision:revision}},event:{kind:'action.dispatched',data:{}}}),e=>e.notDispatched===true);
 assert.equal((await store.call('events',{taskId:'race-task'})).length,0);
});

test('browser debugging setup suspends before page dispatch and resumes the same node without saving a preference',async t=>{
 const p=procedure([{id:'open',kind:'action',label:'Open site',tool:'browser.open',args:{url:'https://example.test/'},output:'opened',next:'done'},ret()]);let calls=0;
 const {brain,store}=await runtime(t,{plan:async()=>({procedure:p,inputs:{}})},{'browser.open':(_args,c)=>{
  calls++;const decision=c.facts.context.browserDebugDecision;if(!decision)throw Object.assign(new Error('Enable remote debugging.'),{code:'BROWSER_DEBUG_SETUP',notDispatched:true,profileId:'installed:fixture'});
  assert.deepEqual(decision,{profileId:'installed:fixture',action:'desktop'});return {verified:true};
 }});
 await brain.submit('Open my page');await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(brain.current.pendingAction,null);assert.equal(brain.current.question.kind,'browser-debug');
 const q=brain.current.question;await brain.answer(q.taskId,q.id,'desktop');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal(calls,2);assert.equal((await store.call('memory')).facts.length,0);
});
