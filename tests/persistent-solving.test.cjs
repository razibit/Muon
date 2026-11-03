const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Runtime}=require('../dist/worker/brain/runtime.cjs');
const {MetaPlanner}=require('../dist/worker/brain/model.cjs');
const {validateGraph}=require('../dist/worker/brain/graph.cjs');
const {verifyOutcome,unsupportedCaptureOutcomes}=require('../dist/worker/brain/verification.cjs');
const {failureFingerprint,stableEvidence,digest}=require('../dist/worker/brain/contracts.cjs');
const done={id:'done',kind:'return',label:'Done',values:{},summary:'An untrusted static success claim'};
const graph=nodes=>validateGraph({id:randomUUID(),version:1,title:'Test procedure',description:'Controlled test procedure',entry:nodes[0].id,inputs:[],outputs:[],nodes});
const appIntent=(extra={})=>({kind:'task',contextDependent:false,request:'Open Example',reply:'',corrections:[],goal:{objective:'Open Example',resources:[{id:'app',kind:'application',query:'Example',include:[],exclude:[]}],outcomes:[{id:'opened',kind:'app_open',resourceId:'app',description:'Selected Example application is open'}],permittedTools:['apps.find','apps.launch','apps.inspect']},...extra});
const appGraph=()=>graph([
 {id:'launch',kind:'action',label:'Launch selected app',tool:'apps.launch',args:{target:{$ref:'context.resources.app.value.target'}},output:'launch',next:'inspect'},
 {id:'inspect',kind:'observe',label:'Inspect identity',tool:'apps.inspect',args:{target:{$ref:'context.resources.app.value.target'}},output:'window',next:'verify'},
 {id:'verify',kind:'verify',label:'Verify selected app',condition:{ref:'locals.window.matched',op:'equals',value:true},message:'Selected app is not open',outcomeId:'opened',effects:['launch'],next:'done'},done]);
async function setup(t,planner,operations={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-persistent-test-')),store=new Store(path.join(dir,'brain.sqlite'));await store.ready;
 const calls=[],events=[],host={catalog:()=>Object.keys(operations).map(name=>({name,effect:name==='apps.launch'||name==='files.create'?'write':'read',description:name,parameters:{}})),run:async(name,args,context)=>{calls.push({name,args});if(!operations[name])throw new Error('No test capability '+name);return operations[name](args,context);},startTask:async()=>{},endTask:async()=>{},cancel:async()=>{},close:async()=>{}};
 const brain=new Runtime(store,{search:async()=>[],index:async()=>{},close:async()=>{}},planner,host,(event,data)=>events.push({event,data:structuredClone(data)}));await brain.initialize();
 t.after(async()=>{await brain.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});});return {brain,store,calls,events,dir};
}
test('reasoning supplies its contract, corrects a wrong type once, and distinguishes missing evidence',async()=>{
 const calls=[],events=[],store={call:async(op,args)=>events.push(args)};
 const planner=new MetaPlanner(async(_s,p,schema)=>{calls.push({p,schema});return {status:'resolved',value:calls.length===1?{path:'private'}:'observed-path',message:''};},store);
 assert.equal(await planner.reason('Resolve path',{},new AbortController().signal,'t',{type:'string'}),'observed-path');assert.equal(calls.length,2);assert.equal(calls[0].schema.properties.value.anyOf[0].type,'string');assert.match(calls[1].p.validationError,/received object/);assert.doesNotMatch(JSON.stringify(events),/private|observed-path/);
 const missing=new MetaPlanner(async()=>({status:'needs_information',value:null,message:'Observe known folders'}),store);await assert.rejects(missing.reason('path',{},new AbortController().signal,'t',{type:'string'}),e=>e.code==='INFORMATION_MISSING');
 let malformed=0;const broken=new MetaPlanner(async()=>{malformed++;throw new SyntaxError('bad JSON');},store);await assert.rejects(broken.reason('path',{},new AbortController().signal,'t',{type:'string'}),e=>e.code==='REASON_CONTRACT');assert.equal(malformed,2);
});
test('greetings create no graphs; ambiguous choices and explicit corrections persist independently of temporary overrides',async t=>{
 const regular={name:'Example',target:'app:regular',id:'regular'},beta={name:'Example Beta',target:'app:beta',id:'beta'};let opened='',plans=0,routes=0;
 const planner={route:async text=>{routes++;if(text==='hi')return {kind:'conversation',reply:'Hello',request:'',corrections:[]};const intent=appIntent();if(text.includes('not Beta')){intent.kind='correction';intent.corrections=[{resourceId:'app',temporary:false}];intent.goal.resources[0].exclude=['Beta'];}else if(text.includes('Beta'))intent.goal.resources[0].include=['Beta'];return intent;},plan:async()=>{plans++;return {procedure:appGraph(),inputs:{}}}};
 const {brain,store}=await setup(t,planner,{'apps.find':()=>({apps:[regular,beta]}),'apps.launch':a=>{opened=a.target;return {verified:false}},'apps.inspect':a=>({matched:opened===a.target,target:a.target,windows:[{handle:42}]})});
 await brain.message('hi');assert.equal((await brain.list()).length,0);assert.equal(plans,0);
 await brain.message('open Example');await brain.wait();assert.equal(brain.current.question.kind,'resource');const choice=brain.current.question;await brain.answer(choice.taskId,choice.id,beta);await brain.wait();assert.equal(opened,beta.target);assert.equal(brain.current.status,'completed');
 await brain.message('open Example not Beta');await brain.wait();assert.equal(opened,regular.target);assert.equal(brain.current.status,'completed');assert.ok((await store.call('memory')).facts.some(f=>f.value.id==='regular'));
 await brain.message('open Example Beta');await brain.wait();assert.equal(opened,beta.target);
 await brain.message('open Example');await brain.wait();assert.equal(opened,regular.target);assert.equal(brain.current.status,'completed');const count=plans,routeCount=routes;
 await brain.message('open Example');await brain.wait();assert.equal(plans,count);assert.equal(routes,routeCount);assert.doesNotMatch(brain.current.result.summary,/untrusted/);
});
test('a new message suspends a waiting task, preserves its exact question, and permits resuming it',async t=>{
 const planner={route:async text=>({kind:'task',request:text,reply:'',corrections:[]}),plan:async task=>({procedure:task.request==='first'?graph([{id:'ask',kind:'ask',label:'Ask',question:'Which file?',output:'answer',outputType:'string',next:'done'},done]):graph([done]),inputs:{}})};
 const {brain}=await setup(t,planner);await brain.message('first');await brain.wait();const first=structuredClone(brain.current);
 await brain.message('second');await brain.wait();assert.equal(brain.current.status,'completed');assert.equal((await brain.get(first.id)).status,'paused');assert.equal((await brain.get(first.id)).question.id,first.question.id);
 await brain.resume(first.id);assert.equal(brain.current.question.id,first.question.id);await brain.answer(first.id,first.question.id,'answer');await brain.wait();assert.equal(brain.current.status,'completed');
});
test('step 7 recovery replaces dependent continuation and retains earlier writes and goal evidence',async t=>{
 let writes=0,plans=0;const intended='C:\\redirected\\result.txt';
 const initial=graph([{id:'write',kind:'action',label:'Create file',tool:'files.create',args:{path:intended,text:''},output:'created',next:'s2'},...Array.from({length:5},(_,i)=>({id:'s'+(i+2),kind:'observe',label:'Observe prerequisite',tool:'probe',args:{},output:'p'+i,next:i===4?'bad':'s'+(i+3)})),{id:'bad',kind:'reason',label:'Resolve upstream path',instruction:'path',context:{},output:'path',outputType:'string',next:'s8'},...Array.from({length:7},(_,i)=>({id:'s'+(i+8),kind:'observe',label:'Remaining prerequisite',tool:'probe',args:{},output:'later'+i,next:i===6?'done':'s'+(i+9)})),done]);assert.equal(initial.nodes.length,15);
 const repaired=graph([{id:'inspect',kind:'observe',label:'Inspect corrected target',tool:'files.inspect',args:{path:intended},output:'file',next:'verify'},{id:'verify',kind:'verify',label:'Verify original write',condition:{ref:'locals.file.exists',op:'equals',value:true},message:'File absent',outcomeId:'file',effects:['write'],next:'done'},done]);
 const intent={kind:'task',request:'Create the requested file',reply:'',corrections:[],goal:{objective:'Create requested file',resources:[],outcomes:[{id:'file',kind:'file_exists',description:'Requested file exists'}],permittedTools:['files.create','files.inspect','probe']}};
 const planner={route:async()=>intent,plan:async()=>({procedure:plans++?repaired:initial,inputs:{}}),reason:async()=>{throw new Error('Information missing: upstream directory was guessed')},recover:async()=>({kind:'investigate',strategy:'Inspect actual file target',instruction:'Inspect the created path and update its dependent verification',purpose:'information'})};
 const {brain}=await setup(t,planner,{'files.create':()=>{writes++;return {verified:false}},'files.inspect':a=>({path:a.path,exists:true,isFile:true}),probe:()=>({ok:true})});await brain.message('create');await brain.wait();assert.equal(brain.current.status,'completed',brain.current.error);assert.equal(writes,1);assert.equal(brain.current.repairs,1);assert.equal(brain.current.outcomes.length,1);assert.equal(brain.current.context.unverified.length,0);
});
test('a fresh internal precondition does not satisfy a required outcome',()=>{
 const observe={id:'read',kind:'observe',label:'Inspect destination',tool:'files.inspect',args:{path:'C:\\training\\archive.txt'},output:'file',next:'check'};
 const check={id:'check',kind:'verify',label:'Check destination absent',condition:{ref:'locals.file.exists',op:'equals',value:false},message:'Destination exists',next:'done'};
 const frame={id:'frame',procedure:graph([observe,check,done]),locals:{file:{path:'C:\\training\\archive.txt',exists:false,isFile:false}},evidence:{file:{kind:'observe',nodeId:'read',observedStep:1}}};
 const task={intent:{goal:{outcomes:[{id:'final',kind:'file_exists',description:'Destination exists',target:'archive.txt'}]}},steps:2,context:{unverified:[]}};
 const evidence=verifyOutcome(task,frame,check,{locals:frame.locals});assert.equal(evidence.matchedGoal,false);assert.deepEqual(evidence.effectIds,[]);assert.notEqual(evidence.outcomeId,'final');
 frame.evidence.file.stale=true;assert.throws(()=>verifyOutcome(task,frame,check,{locals:frame.locals}),/current independent/);
});
test('parent verification recognizes only a completed child call',()=>{
 const read={id:'read',kind:'observe',tool:'files.inspect',args:{path:'C:\\training\\saved.txt'},output:'file'};
 const frame={id:'parent',procedure:{nodes:[{id:'child',kind:'call'},read]},locals:{file:{path:'C:\\training\\saved.txt',exists:true,isFile:true}},evidence:{file:{kind:'observe',nodeId:'read',observedStep:5},childResult:{kind:'call',nodeId:'child'}}};
 const task={intent:{goal:{outcomes:[{id:'saved',kind:'file_exists',target:'C:\\training\\saved.txt',description:'Saved file',check:{tool:'files.inspect',field:'exists',op:'equals',value:true}}]}},steps:6,context:{unverified:[],completedEffects:[]}};
 const verify={id:'verify',kind:'verify',condition:{ref:'locals.file.exists',op:'equals',value:true},message:'Missing',outcomeId:'saved',effects:['child']};
 const evidence=verifyOutcome(task,frame,verify,{locals:frame.locals});assert.equal(evidence.matchedGoal,true);assert.deepEqual(evidence.effectIds,[]);
 delete frame.evidence.childResult;assert.throws(()=>verifyOutcome(task,frame,verify,{locals:frame.locals}),/unknown effect/);
 frame.evidence.childResult={kind:'call',nodeId:'child',stale:true};assert.throws(()=>verifyOutcome(task,frame,verify,{locals:frame.locals}),/unknown effect/);
});
test('a reused file observation cannot verify a different path',()=>{
 const read={id:'read',kind:'observe',tool:'files.inspect',args:{path:'C:\\training\\other.txt'},output:'file'};
 const frame={id:'child',procedure:{contract:{scope:'local'},nodes:[read]},locals:{file:{path:'C:\\training\\other.txt',exists:false,isFile:false}},evidence:{file:{kind:'observe',nodeId:'read',observedStep:1}}};
 const task={intent:{goal:{outcomes:[{id:'absent',kind:'state',target:'C:\\training\\requested.txt',description:'Requested file is absent',check:{tool:'files.inspect',field:'exists',op:'equals',value:false}}]}},steps:2,context:{unverified:[]}};
 const verify={id:'check',kind:'verify',condition:{ref:'locals.file.exists',op:'equals',value:false},message:'File exists'};
 assert.equal(verifyOutcome(task,frame,verify,{locals:frame.locals}).matchedGoal,false);
 assert.throws(()=>verifyOutcome(task,frame,{...verify,outcomeId:'absent'},{locals:frame.locals}),/not the requested target/);
 frame.locals.file.path='C:\\training\\requested.txt';assert.equal(verifyOutcome(task,frame,verify,{locals:frame.locals}).matchedGoal,true);
});
test('renamed equivalent failures retain their fingerprint; repeated operations lead to actionable assistance',async t=>{
 assert.equal(failureFingerprint('wrong type',{kind:'reason',id:'a'}),failureFingerprint('wrong type',{kind:'reason',id:'renamed'}));assert.equal(digest(stableEvidence({observedAt:1,value:2})),digest(stableEvidence({observedAt:99,value:2})));
 let calls=0;const planner={plan:async()=>({procedure:graph([{id:'read',kind:'observe',label:'Read unavailable target',tool:'probe',args:{},output:'value',next:'done'},done]),inputs:{}}),recover:async()=>{calls++;return {kind:'investigate',strategy:'Same source',instruction:'Try source again',purpose:'information'}}};
 const {brain}=await setup(t,planner,{probe:()=>{throw new Error('Unavailable')}});await brain.submit('read');await brain.wait();assert.equal(brain.current.status,'waiting');assert.ok(brain.current.question.question);assert.ok(calls<=3);assert.ok(brain.current.recovery.attempts.length>=2);
});
test('a generic observation, an unrelated app, and a false file result cannot prove completion',()=>{
 const p=appGraph(),node=p.nodes.find(n=>n.kind==='verify'),frame={id:'frame',procedure:p,locals:{window:{matched:true}},evidence:{window:{nodeId:'inspect',kind:'observe',observedStep:2}}};
 const task={intent:appIntent(),resources:[{id:'app',value:{target:'selected'}}],context:{resources:{app:{value:{target:'wrong'}}},unverified:[]},steps:3};
 assert.throws(()=>verifyOutcome(task,frame,{...node,effects:[]},{locals:frame.locals,context:task.context}),/identity/);
 assert.throws(()=>verifyOutcome(task,frame,{...node,condition:{ref:'locals.window',op:'truthy'}},{locals:frame.locals,context:task.context}),/observation object/);
});
test('a screenshot identifier cannot prove the artwork or a dispatched effect',()=>{
 const observe={id:'capture',kind:'observe',tool:'browser.capture',args:{},output:'shot'},verify={id:'check',kind:'verify',condition:{ref:'locals.shot.captureId',op:'exists'},message:'Logo drawn',outcomeId:'logo',effects:['draw']};
 const frame={id:'frame',procedure:{nodes:[observe,verify]},locals:{shot:{captureId:'a-real-capture'}},evidence:{shot:{kind:'observe',nodeId:'capture',observedStep:2}}},task={intent:{goal:{outcomes:[{id:'logo',kind:'information',description:'Draw the complete symbol and wordmark'}]}},frames:[],steps:3,context:{completedGraphs:[frame],unverified:[],completedEffects:[{frameId:'frame',nodeId:'draw'}]}};
 assert.throws(()=>verifyOutcome(task,frame,verify,{locals:frame.locals}),/Screenshot metadata/);
 task.outcomes=[{outcomeId:'logo',frameId:'frame',nodeId:'check',observationNode:'capture'}];assert.deepEqual(unsupportedCaptureOutcomes(task),task.outcomes);
 verify.effects=[];task.intent.goal.outcomes[0]={id:'logo',kind:'state',description:'A screenshot was captured',check:{tool:'browser.capture',field:'captureId',op:'exists'}};
 assert.equal(verifyOutcome(task,frame,verify,{locals:frame.locals}).matchedGoal,true);assert.deepEqual(unsupportedCaptureOutcomes(task),[]);
});
test('a deferred visual logo outcome cannot clear the actions it cites',()=>{
 const observe={id:'read',kind:'observe',tool:'browser.observe',args:{},output:'page'},verify={id:'check',kind:'verify',condition:{ref:'locals.page.text',op:'contains',value:'All changes saved'},message:'Saved',outcomeId:'logo',effects:['select']},effect={id:'effect',frameId:'f',nodeId:'select',step:1,tool:'browser.pointer',args:{action:'click'}};
 const frame={id:'f',procedure:{nodes:[observe,verify]},locals:{page:{text:'All changes saved'}},evidence:{page:{kind:'observe',nodeId:'read',observedStep:2}}},task={intent:{goal:{outcomes:[{id:'logo',kind:'information'}]}},context:{training:{lessonId:'lesson-09',environment:'live',criteria:['logo-native','logo-reference','logo-visible'],canvaEditing:{exercise:'logo',reference:{sha256:'pinned'}}},unverified:[effect],completedEffects:[effect]}};
 const result=verifyOutcome(task,frame,verify,{locals:frame.locals});assert.equal(result.deferredVisualReview,true);assert.equal(result.matchedGoal,false);assert.deepEqual(result.effectIds,[]);assert.equal(task.context.unverified.length,1);
});
test('an observed editing value can verify its own action without claiming the full logo',()=>{
 const observe={id:'read',kind:'observe',tool:'browser.element',args:{role:'combobox',name:'Font size'},output:'size'},verify={id:'check',kind:'verify',condition:{ref:'locals.size.value',op:'equals',value:'56'},message:'Size changed',effects:['choose']},effect={id:'effect',frameId:'f',nodeId:'choose',step:1,tool:'browser.act',args:{action:'click',role:'option',name:'56'}};
 const frame={id:'f',procedure:{nodes:[observe,verify]},locals:{size:{value:'56'}},evidence:{size:{kind:'observe',nodeId:'read',observedStep:2}}},task={intent:{goal:{outcomes:[{id:'logo',kind:'information'}]}},context:{training:{lessonId:'lesson-09',environment:'live',criteria:['logo-native','logo-reference','logo-visible'],canvaEditing:{exercise:'logo',reference:{sha256:'pinned'}}},unverified:[effect],completedEffects:[effect]}};
 const result=verifyOutcome(task,frame,verify,{locals:frame.locals});assert.equal(result.matchedGoal,false);assert.deepEqual(result.effectIds,['effect']);assert.notEqual(result.outcomeId,'logo');const claimed=verifyOutcome(task,frame,{...verify,outcomeId:'logo'},{locals:frame.locals});assert.equal(claimed.deferredVisualReview,true);assert.deepEqual(claimed.effectIds,[]);
});
test('a selected-object move requires an after-versus-before comparison tied to that action',()=>{
 const action={id:'move',kind:'action',tool:'browser.pointer',output:'moved',args:{action:'moveSelection',dx:-135,dy:0}},weak={id:'read',kind:'observe',tool:'browser.selection',args:{},output:'selection'},verify={id:'check',kind:'verify',condition:{ref:'locals.selection.x',op:'truthy'},message:'Moved',effects:['move']},effect={id:'effect',frameId:'f',nodeId:'move',step:1,tool:'browser.pointer',args:action.args};
 const frame={id:'f',procedure:{nodes:[action,weak,verify]},locals:{moved:{move:{dx:-135,dy:0}},selection:{x:925}},evidence:{moved:{kind:'action',nodeId:'move'},selection:{kind:'observe',nodeId:'read',observedStep:2}}},task={intent:{goal:{outcomes:[]}},context:{unverified:[effect],completedEffects:[effect]}};
 assert.throws(()=>verifyOutcome(task,frame,verify,{locals:frame.locals}),/pre-move bounds/);
 const strong={id:'compare',kind:'observe',tool:'browser.selectionDelta',args:{move:{$ref:'locals.moved.move'}},output:'delta'};frame.procedure.nodes.push(strong);frame.locals.delta={matches:true};frame.evidence.delta={kind:'observe',nodeId:'compare',observedStep:2};const check={...verify,condition:{ref:'locals.delta.matches',op:'equals',value:true}};
 assert.deepEqual(verifyOutcome(task,frame,check,{locals:frame.locals}).effectIds,['effect']);strong.args.move={$ref:'locals.other.move'};assert.throws(()=>verifyOutcome(task,frame,check,{locals:frame.locals}),/pre-move bounds|Unbound reference/);
});
test('an interrupted drawing is not reconciled merely because a screenshot exists',async t=>{
 const waiting=graph([{id:'ask',kind:'ask',label:'Wait',question:'Wait?',output:'answer',outputType:'string',next:'done'},done]),draw=graph([{id:'draw',kind:'action',label:'Draw',tool:'browser.pointer',args:{action:'stroke'},output:'drawn',next:'done'},done]);let captures=0,writes=0;
 const {brain,store}=await setup(t,{plan:async()=>({procedure:waiting,inputs:{}})},{'browser.pointer':()=>{writes++;return {verified:false}},'browser.capture':()=>{captures++;return {captureId:'fresh'}}});
 await brain.submit('draw');await brain.wait();const task=brain.current;task.question=null;task.status='paused';task.frames=[{id:'frame',procedure:draw,nodeId:'draw',inputs:{},locals:{},visits:{},evidence:{}}];task.pendingAction={nodeId:'draw',frameId:'frame',tool:'browser.pointer',args:{action:'stroke'},at:new Date().toISOString(),reconciliation:{tool:'browser.capture',args:{},applied:{ref:'locals.observation.captureId',op:'exists'},output:{verified:false}}};await store.call('saveTask',{task});
 await brain.resume(task.id);await brain.wait();assert.equal(brain.current.status,'waiting');assert.ok(brain.current.pendingAction);assert.equal(captures,0);assert.equal(writes,0);
});
for(const match of [true,false])test('an interrupted tab selection '+(match?'reconciles only from its bound tab':'stays uncertain on another tab before replanning'),async t=>{
 const waiting=graph([{id:'ask',kind:'ask',label:'Wait',question:'Wait?',output:'answer',outputType:'string',next:'done'},done]),selection=graph([{id:'select',kind:'action',label:'Select tab',tool:'browser.select',args:{profileId:'hey',tabId:12},output:'selected',next:'observe'},{id:'observe',kind:'observe',label:'Observe tab',tool:'browser.observe',args:{},output:'page',next:'verify'},{id:'verify',kind:'verify',label:'Check tab',condition:{ref:'locals.page.tabId',op:'equals',value:12},message:'Wrong tab',next:'done'},done]);let writes=0,plans=0;
 const {brain,store}=await setup(t,{plan:async()=>{plans++;return {procedure:waiting,inputs:{}};}},{'browser.select':()=>{writes++;return {verified:true}},'browser.observe':()=>({profileId:match?'hey':'hi',tabId:match?12:13,url:'https://example.test/'})});await brain.submit('select');await brain.wait();const task=brain.current;task.question=null;task.status='paused';task.frames=[{id:'frame',procedure:selection,nodeId:'select',inputs:{},locals:{},visits:{},evidence:{}}];task.pendingAction={nodeId:'select',frameId:'frame',tool:'browser.select',args:{profileId:'hey',tabId:12},at:new Date().toISOString()};if(!match)task.context.training={failedAssessment:'inspect first'};await store.call('saveTask',{task});
 await brain.resume(task.id);await brain.wait();assert.equal(writes,0);assert.equal(plans,1);if(match){assert.equal(brain.current.status,'completed',brain.current.error);assert.equal(brain.current.pendingAction,null);assert.ok((await store.call('events',{taskId:task.id})).some(e=>e.kind==='action.reconciled'));}else{assert.equal(brain.current.status,'waiting');assert.ok(brain.current.pendingAction);}
});
test('intermediate effect verification does not satisfy the separate task outcome',()=>{
 const observe={id:'read',kind:'observe',label:'Read intermediate file',tool:'files.inspect',args:{path:'C:\\intermediate.txt'},output:'file',next:'verify'};
 const verify={id:'verify',kind:'verify',label:'Verify intermediate effect',condition:{ref:'locals.file.exists',op:'equals',value:true},message:'Intermediate file missing',effects:['write'],next:'done'};
 const p=graph([observe,verify,done]),frame={id:'frame',procedure:p,locals:{file:{path:'C:\\intermediate.txt',exists:true,isFile:true}},evidence:{file:{kind:'observe',nodeId:'read',observedStep:3}}};
 const task={intent:{goal:{outcomes:[{id:'final-file',kind:'file_exists',target:'final.txt',description:'Final file exists'}]}},steps:4,context:{unverified:[{id:'effect',nodeId:'write',frameId:'frame',tool:'files.create',args:{path:'C:\\intermediate.txt'},step:1}]}};
 const result=verifyOutcome(task,frame,verify,{locals:frame.locals});assert.deepEqual(result.effectIds,['effect']);assert.notEqual(result.outcomeId,'final-file');assert.throws(()=>verifyOutcome(task,frame,{...verify,outcomeId:'final-file'},{locals:frame.locals}),/requested filename/);
});
test('a new voice command survives a changed question, while a stale answer is rejected',async t=>{
 const planner={route:async text=>({kind:text==='an answer'?'answer':'task',request:text,reply:'',corrections:[]}),plan:async task=>({procedure:task.request==='first'?graph([{id:'ask',kind:'ask',label:'Ask',question:'Which file?',output:'answer',outputType:'string',next:'done'},done]):graph([done]),inputs:{}})};
 const {brain}=await setup(t,planner);await brain.message('first');await brain.wait();const first=brain.current.id;
 await assert.rejects(brain.message('an answer',{},null),/question changed/);assert.equal(brain.current.status,'waiting');
 await brain.message('second',{},null);await brain.wait();assert.equal(brain.current.status,'completed');assert.equal((await brain.get(first)).status,'paused');
});
test('uncertain file creation is inspected and reconciled without repeating the write',async t=>{
 let writes=0,exists=false;const target='C:\\fixture\\unique.txt';const p=graph([{id:'write',kind:'action',label:'Create',tool:'files.create',args:{path:target,text:'data'},output:'created',next:'inspect'},{id:'inspect',kind:'observe',label:'Inspect',tool:'files.inspect',args:{path:target},output:'file',next:'verify'},{id:'verify',kind:'verify',label:'Check',condition:{ref:'locals.file.exists',op:'equals',value:true},message:'Missing file',next:'done'},done]);
 const {brain}=await setup(t,{plan:async()=>({procedure:p,inputs:{}})},{'files.create':()=>{writes++;exists=true;throw new Error('Connection lost after dispatch')},'files.inspect':()=>({path:target,exists,isFile:true,text:'data'})});await brain.submit('create');await brain.wait();assert.equal(brain.current.status,'completed',brain.current.error);assert.equal(writes,1);assert.equal(brain.current.pendingAction,null);
});
test('human Done is followed by inspection and cannot prove an absent outcome',async t=>{
 let present=false,inspections=0,writes=0,plans=0;
 const verify={id:'verify',kind:'verify',label:'Verify result',condition:{ref:'locals.file.exists',op:'equals',value:true},message:'File absent',outcomeId:'file',effects:['write'],next:'done'};
 const observe={id:'inspect',kind:'observe',label:'Inspect file',tool:'files.inspect',args:{path:'C:\\result.txt'},output:'file',next:'verify'};
 const initial=graph([{id:'write',kind:'action',label:'Write',tool:'files.create',args:{path:'C:\\result.txt'},output:'written',next:'inspect'},observe,verify,done]);
 const planner={plan:async()=>({procedure:plans++?graph([observe,verify,done]):initial,inputs:{}}),recover:async()=>present?{kind:'investigate',strategy:'Inspect manual result',instruction:'Inspect the requested file',purpose:'information'}:{kind:'help',strategy:'Manual assistance',instruction:'',question:'Please restore access to the selected folder, then choose Done.',purpose:'manual_action'}};
 const {brain}=await setup(t,planner,{'files.create':()=>{writes++;return {verified:false}},'files.inspect':()=>{inspections++;return {path:'C:\\result.txt',exists:present,isFile:present}}});
 await brain.submit('create file');await brain.wait();assert.equal(brain.current.question.purpose,'manual_action');let q=brain.current.question;await brain.answer(q.taskId,q.id,'done');await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(brain.current.result,null);present=true;q=brain.current.question;await brain.answer(q.taskId,q.id,'done');await brain.wait();assert.equal(brain.current.status,'completed');assert.ok(inspections>=2);assert.equal(writes,1);
});
test('model-call investigation limit checkpoints and excludes human waiting',async t=>{
 let meter;const planner={setBudget:m=>meter=m,plan:async()=>{throw new Error('Invalid graph')},recover:async task=>{for(let i=0;i<21;i++)await meter(task.id);throw new Error('Should not reach here')}};
 const {brain}=await setup(t,planner);await brain.submit('investigate');await brain.wait();assert.equal(brain.current.status,'waiting');assert.equal(brain.current.question.purpose,'continue');assert.equal(brain.current.recovery.calls,20);assert.equal(brain.current.recovery.startedAt,0);const elapsed=brain.current.recovery.activeMs;await new Promise(r=>setTimeout(r,30));assert.equal(brain.current.recovery.activeMs,elapsed);assert.equal(brain.current.question.choices[1].value,'defer');
});
test('versioned migration backs up historical tasks and records reported blocks separately',async()=>{
 const {DatabaseSync}=require('node:sqlite');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-migration-test-')),file=path.join(dir,'brain.sqlite');let store=new Store(file);await store.ready;
 const historical={id:'historical',status:'cancelled',updatedAt:'2026-10-30T12:00:00Z',request:'Old task',context:{},frames:[]};await store.call('saveTask',{task:historical});await store.close();
 const old=new DatabaseSync(file);old.exec('DELETE FROM schema_version WHERE version=2; DROP TABLE intent_routes; DROP TABLE recovery_experiences; DROP TABLE task_reports');old.close();
 try{store=new Store(file);await store.ready;assert.equal((await store.call('task',{id:'historical'})).status,'cancelled');await store.call('recordTaskReport',{taskIds:['historical'],source:'explicit-user-report',classification:'blocked-before-cancellation'});const reports=await store.call('taskReports');assert.equal(reports[0].classification,'blocked-before-cancellation');const backup=fs.readdirSync(dir).find(n=>n.includes('before-contract-v2'));assert.ok(backup);const copy=new DatabaseSync(path.join(dir,backup),{readOnly:true});assert.equal(copy.prepare('SELECT status FROM tasks WHERE id=?').get('historical').status,'cancelled');assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');copy.close();}finally{await store.close();assert.equal(path.dirname(dir),os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
});
