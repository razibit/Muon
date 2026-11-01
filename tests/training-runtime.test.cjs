const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Runtime}=require('../dist/worker/brain/runtime.cjs');
const {digest,CONTRACT_VERSION}=require('../dist/worker/brain/contracts.cjs');
const {validateGraph}=require('../dist/worker/brain/graph.cjs');
const {startTrainerServer}=require('../dist/desktop/trainer.cjs');
const {repeatedBrowserActionChanged}=require('../dist/worker/brain/runtime.cjs');

test('a repeated browser fill is allowed only if fresh target state changed',async()=>{
 const args={action:'fill',role:'searchbox',name:'Search elements',value:'heart'};
 assert.equal(await repeatedBrowserActionChanged('browser.act',args,async()=>({disabled:false,value:''})),true);
 for(const result of [{disabled:false,value:'heart'},{disabled:true,value:''},{disabled:false,value:null}])assert.equal(await repeatedBrowserActionChanged('browser.act',args,async()=>result),false);
 assert.equal(await repeatedBrowserActionChanged('browser.act',{...args,action:'click'},async()=>({})),false);assert.equal(await repeatedBrowserActionChanged('browser.select',{},async()=>({})),true);
});

const training=()=>({runId:randomUUID(),lessonId:'lesson-01',criteria:['page'],environment:'live'});
const done={id:'done',kind:'return',label:'Done',values:{},summary:'Observed'};
const makeGraph=nodes=>validateGraph({id:randomUUID(),version:1,title:'Test',description:'Controlled runtime test',entry:nodes[0].id,inputs:[],outputs:[],nodes});
const observed=()=>makeGraph([{id:'observe',kind:'observe',label:'Observe',tool:'test.observe',args:{},output:'page',next:'verify'},{id:'verify',kind:'verify',label:'Verify',condition:{ref:'locals.page.ready',op:'equals',value:true},message:'Not ready',next:'done'},done]);
async function setup(t,graph){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-training-test-')),file=path.join(dir,'brain.sqlite'),store=new Store(file);await store.ready;
 const tools={catalog:()=>[{name:'test.observe',effect:'read',description:'Observe',parameters:{}}],run:async()=>({ready:true}),startTask:async()=>{},endTask:async()=>{},cancel:async()=>{},close:async()=>{}};
 const retriever={search:async()=>[],index:async()=>{},close:async()=>{}};
 const brain=new Runtime(store,retriever,{plan:async()=>({procedure:graph,inputs:{}})},tools,()=>{});await brain.initialize();
 t.after(async()=>{await brain.close().catch(()=>{});if(path.dirname(dir)===os.tmpdir())fs.rmSync(dir,{recursive:true,force:true});});
 return {brain,store,file,tools,retriever};
}
async function evidence(store,task,id,source='browser',passed=true,created=new Date().toISOString()){const evidenceId=randomUUID();await store.call('trainingEvidence',{id:evidenceId,taskId:task.id,tool:source==='fixture'?'test.observe':'browser.observe',created,content:{ready:true}});return {id,passed,source,reference:'Current independent observation',evidenceId};}

test('training procedures remain candidates until a fresh independent assessment',async t=>{
 const p=observed(),{brain,store}=await setup(t,p);await brain.submit('Open the test page',{__training:training()});await brain.wait();const task=brain.current;
 assert.equal(task.status,'evaluating');assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'candidate');assert.equal(await store.call('binding',{request:task.context.requestKey}),null);
 await assert.rejects(brain.assessTraining(task.id,[]),/every frozen criterion/i);
 await assert.rejects(brain.assessTraining(task.id,[await evidence(store,task,'page','fixture')]),/Fixture evidence/);
 await assert.rejects(brain.assessTraining(task.id,[await evidence(store,task,'page','browser',true,'2000-01-01T00:00:00Z')]),/fresh/);
 await assert.rejects(brain.assessTraining(task.id,[{id:'page',passed:true,source:'browser',reference:'fabricated',evidenceId:randomUUID()}]),/fresh/);
 await brain.assessTraining(task.id,[await evidence(store,task,'page')]);assert.equal((await brain.get(task.id)).status,'completed');assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'verified');assert.equal((await store.call('binding',{request:task.context.requestKey})).procedureId,p.id);
});
test('fixture assessments cannot promote, extract, or surface procedures as live experience',async t=>{
 const p=observed(),{brain,store,retriever}=await setup(t,p),fixture={...training(),environment:'fixture'};
 await brain.submit('Simulated page',{__training:fixture});await brain.wait();const task=brain.current;
 await brain.assessTraining(task.id,[await evidence(store,task,'page','fixture')]);
 const saved=await store.call('procedure',{id:p.id,version:1});assert.equal(saved.status,'candidate');assert.equal(saved.trainingEnvironment,'fixture');assert.equal(await store.call('binding',{request:task.context.requestKey}),null);
 await assert.rejects(store.call('promote',{id:p.id,version:1,taskId:task.id}),/Fixture training/);await assert.rejects(brain.extractCompletedTraining(task.id),/Fixture training/);
 let offered;retriever.search=async()=>[saved];brain.planner={plan:async(_task,candidates)=>{offered=candidates;return {procedure:observed(),inputs:{}};}};
 await brain.submit('A later live request',{__training:training()});await brain.wait();assert.deepEqual(offered,[]);
});
test('a native test window remains fixture evidence even when accessed through live Windows tools',async t=>{
 const p=observed(),{brain,store}=await setup(t,p),visual={...training(),lessonId:'lesson-06',visualFixture:{handle:12,pid:34,title:'fixture',receiptPath:'receipt.txt'}};
 await brain.submit('Inspect a native test fixture',{__training:visual});await brain.wait();const task=brain.current;await brain.assessTraining(task.id,[await evidence(store,task,'page')]);
 const saved=await store.call('procedure',{id:p.id,version:1});assert.equal(saved.status,'candidate');assert.equal(saved.trainingEnvironment,'fixture');assert.equal(await store.call('binding',{request:task.context.requestKey}),null);await assert.rejects(brain.extractCompletedTraining(task.id),/Fixture training/);
});
test('a learned child reuses a current ancestor navigation and verifies its own effects',async t=>{
 const url='https://example.test/task',child=validateGraph({id:randomUUID(),version:1,title:'Child',description:'Continue in the current page',status:'verified',entry:'open',inputs:[],outputs:[],nodes:[{id:'open',kind:'action',label:'Open',tool:'browser.open',args:{url},output:'opened',next:'observe'},{id:'observe',kind:'observe',label:'Observe',tool:'browser.observe',args:{},output:'page',next:'act'},{id:'act',kind:'action',label:'Change',tool:'browser.act',args:{},output:'action',next:'observeResult'},{id:'observeResult',kind:'observe',label:'Observe result',tool:'browser.observe',args:{},output:'result',next:'verify'},{id:'verify',kind:'verify',label:'Verify result',condition:{ref:'locals.result.text',op:'equals',value:'done'},message:'Missing result',next:'done'},done]});
 const root=makeGraph([{id:'open',kind:'action',label:'Open',tool:'browser.open',args:{url},output:'opened',next:'observe'},{id:'observe',kind:'observe',label:'Observe',tool:'browser.observe',args:{},output:'page',next:'child'},{id:'child',kind:'call',label:'Continue',procedureId:child.id,version:child.version,args:{},output:'childResult',next:'done'},done]);
 const {brain,store,tools}=await setup(t,root);let opens=0,current='',changed=false;tools.catalog=()=>[{name:'browser.open',effect:'write'},{name:'browser.observe',effect:'read'},{name:'browser.act',effect:'write'}];tools.run=async(name,args)=>{if(name==='browser.open'){opens++;current=args.url;return {verified:false};}if(name==='browser.act'){changed=true;return {verified:false};}return {url:current,text:changed?'done':'ready'};};
 await store.call('saveProcedure',{procedure:child});await brain.submit('Continue the existing page',{__training:training()});await brain.wait();assert.equal(brain.current.status,'evaluating',brain.current.error);assert.equal(opens,1);const events=await store.call('eventsPage',{taskId:brain.current.id,after:0,limit:200});assert.ok(events.events.some(e=>e.kind==='action.reused'));assert.ok(events.events.some(e=>e.kind==='navigation.verified'));
});
test('the first useful action timer excludes window focus setup',async t=>{
 const graph=makeGraph([{id:'focus',kind:'action',label:'Focus',tool:'windows.focus',args:{},output:'focused',next:'click'},{id:'click',kind:'action',label:'Click',tool:'screen.input',args:{},output:'clicked',next:'observe'},{id:'observe',kind:'observe',label:'Observe',tool:'test.observe',args:{},output:'page',next:'verify'},{id:'verify',kind:'verify',label:'Verify',condition:{ref:'locals.page.ready',op:'equals',value:true},message:'Not ready',next:'done'},done]);
 const {brain,store,tools}=await setup(t,graph);tools.catalog=()=>[{name:'windows.focus',effect:'write'},{name:'screen.input',effect:'write'},{name:'test.observe',effect:'read'}];tools.run=async(name)=>name==='test.observe'?{ready:true}:name==='windows.focus'?{verified:true}:{verified:false};await brain.submit('Click a control',{__training:training()});await brain.wait();assert.equal(brain.current.status,'evaluating',brain.current.error);const events=await store.call('eventsPage',{taskId:brain.current.id,after:0,limit:200});assert.equal(events.events.find(e=>e.kind==='timing.first-useful-action').content.tool,'screen.input');
});
test('each training submission starts an independent task even when a prior attempt is paused',async t=>{
 let requests=0,contexts=[];const {brain,store}=await setup(t,observed());brain.planner={route:async(text,context)=>{contexts.push(context);return {kind:context.active?'guidance':'task',request:text,reply:'',contextDependent:false,corrections:[]};},plan:async()=>({procedure:observed(),inputs:{}})};
 const first=(await brain.message('Repeat the same lesson',{__training:training()})).task;await brain.wait();assert.equal(brain.current.status,'evaluating');
 const second=(await brain.message('Repeat the same lesson',{__training:training()})).task;await brain.wait();assert.notEqual(second.id,first.id);assert.equal((await brain.get(first.id)).status,'evaluating');assert.equal(brain.current.status,'evaluating');assert.ok(contexts.every(context=>context.active===null));
});
test('an obsolete cached route is revalidated before use',async t=>{
 const graph=observed(),{brain,store}=await setup(t,graph),text='Open the training note';let routed=0;
 graph.nodes.find(node=>node.kind==='verify').outcomeId='read';
 const goal={objective:text,resources:[{id:'file',kind:'application',query:'C:\\Training\\note.txt',include:[],exclude:[]}],outcomes:[{id:'read',description:'Read note',kind:'information'}],permittedTools:['test.observe']};
 const invalid={kind:'task',reply:'',request:text,contextDependent:false,corrections:[],goal};
 await store.call('saveIntentRoute',{key:digest({text,version:CONTRACT_VERSION,routeRevision:3}),intent:invalid});
 brain.planner={route:async()=>{routed++;return {...invalid,goal:{...goal,resources:[]}};},plan:async()=>({procedure:graph,inputs:{}})};
 await brain.message(text,{__training:training()});await brain.wait();
 assert.equal(routed,1);assert.equal(brain.current.status,'evaluating');assert.deepEqual(brain.current.intent.goal.resources,[]);
});
test('failed assessment keeps effects checkpointed without promoting a procedure',async t=>{
 const p=observed(),{brain,store}=await setup(t,p);await brain.submit('Test page',{__training:training()});await brain.wait();const id=brain.current.id;
 await brain.assessTraining(id,[await evidence(store,brain.current,'page','browser',false)]);const saved=await brain.get(id);assert.equal(saved.status,'paused');assert.equal(saved.frames.length,1);assert.equal(saved.context.training.reassessing,true);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'candidate');
});
test('an evaluation checkpoint survives a worker restart',async t=>{
 const p=observed(),{brain,file,tools,retriever}=await setup(t,p);await brain.submit('Test persistence',{__training:training()});await brain.wait();const id=brain.current.id;await brain.close();
 const store2=new Store(file);await store2.ready;const reopened=new Runtime(store2,retriever,{plan:async()=>({procedure:p,inputs:{}})},tools,()=>{});await reopened.initialize();assert.equal((await reopened.get(id)).status,'evaluating');await reopened.assessTraining(id,[await evidence(store2,await reopened.get(id),'page')]);assert.equal((await reopened.get(id)).status,'completed');await reopened.close();
});
test('a validated component is executed with a different input under a new goal',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-compose-test-')),store=new Store(path.join(dir,'brain.sqlite'));await store.ready;let current='',executed=[];
 const catalog=[{name:'browser.open',effect:'write',description:'Open',parameters:{},inputSchema:{},outputSchema:{}},{name:'browser.media',effect:'read',description:'Inspect',parameters:{},inputSchema:{},outputSchema:{}}];
 const host={catalog:()=>catalog,run:async(name,args)=>{if(name==='browser.open'){current=args.url.split('=').at(-1);executed.push(current);return {verified:false};}return {videoId:current};},startTask:async()=>{},endTask:async()=>{},cancel:async()=>{},close:async()=>{}};
 const inputs=[{name:'url',type:'string',description:'URL'},{name:'id',type:'string',description:'Video ID'}],finish={id:'done',kind:'return',label:'Done',values:{},summary:'Done'};
 const first=validateGraph({id:randomUUID(),version:1,title:'Open video',description:'Open and verify a video',origin:'generated',entry:'open',inputs,outputs:[],nodes:[{id:'open',kind:'action',label:'Open',tool:'browser.open',args:{url:{$ref:'inputs.url'}},output:'opened',next:'read'},{id:'read',kind:'observe',label:'Read',tool:'browser.media',args:{},output:'media',next:'verify'},{id:'verify',kind:'verify',label:'Verify',condition:{ref:'locals.media.videoId',op:'equals',value:'first'},outcomeId:'video',effects:['open'],message:'Wrong ID',next:'done'},finish]});
 let learned;const planner={plan:async task=>{if(task.request==='first')return {procedure:first,inputs:{url:'https://example.test/?v=first',id:'first'}};const second=validateGraph({id:randomUUID(),version:1,title:'Another video',description:'Use the validated video component',origin:'generated',entry:'call',inputs,outputs:[],nodes:[{id:'call',kind:'call',label:'Use prior component',procedureId:learned.id,version:learned.version,args:{url:{$ref:'inputs.url'},id:{$ref:'inputs.id'}},output:'result',next:'done'},finish]});return {procedure:second,inputs:{url:'https://example.test/?v=second',id:'second'}};}};
 const brain=new Runtime(store,{search:async()=>[],index:async()=>{},close:async()=>{}},planner,host,()=>{});await brain.initialize();t.after(async()=>{await brain.close().catch(()=>{});if(path.dirname(dir)===os.tmpdir())fs.rmSync(dir,{recursive:true,force:true});});
 const intent=id=>({kind:'task',reply:'',request:id,contextDependent:false,corrections:[],goal:{objective:id,resources:[],outcomes:[{id:'video',description:'Correct video ID',kind:'state',check:{tool:'browser.media',field:'videoId',op:'equals',value:id}}],permittedTools:['browser.open','browser.media']}});
 await brain.submit('first',{__intent:intent('first'),__training:training()});await brain.wait();const one=brain.current;assert.equal(one.status,'evaluating');const proof=await evidence(store,one,'page');await brain.assessTraining(one.id,[proof]);learned=brain.current.context.training.extractedProcedures[0];assert.ok(learned);assert.equal((await store.call('procedure',learned)).status,'verified');
 await brain.submit('second',{__intent:intent('second'),__originalMessage:'Open https://example.test/?v=second',__training:training()});await brain.wait();assert.equal(brain.current.status,'evaluating',brain.current.error);assert.deepEqual(executed,['first','second']);assert.ok(brain.current.context.completedGraphs.some(f=>f.procedure.id===learned.id&&f.procedure.version===learned.version));
 await brain.assessTraining(brain.current.id,[await evidence(store,brain.current,'page')]);assert.equal(await store.call('latestVersion',{id:learned.id}),learned.version);
});
test('trainer answers are task-scoped and never become user answers',async t=>{
 const p=makeGraph([{id:'ask',kind:'ask',label:'Ask',question:'Which value?',output:'answer',outputType:'string',memoryBinding:{entity:{id:'test:entity',type:'test',name:'Test',aliases:[]},predicate:'value',scope:'user'},next:'done'},done]);const {brain,store}=await setup(t,p);await brain.submit('Ask a question',{__training:training()});await brain.wait();const q=brain.current.question;await brain.answer(q.taskId,q.id,'trainer hint','trainer');await brain.wait();assert.equal(brain.current.context.userAnswers?.answer,undefined);assert.equal(brain.current.context.trainerAnswers.answer,'trainer hint');assert.equal((await store.call('memory')).facts[0].source,'inferred');
});
test('event cursors reconstruct all events beyond the recent 300',async t=>{
 const {store}=await setup(t,observed());for(let i=0;i<350;i++)await store.call('event',{taskId:'many',kind:'test',data:{i}});let cursor=0,all=[];do{const page=await store.call('eventsPage',{taskId:'many',after:cursor,limit:75});all.push(...page.events);cursor=page.nextCursor;if(!page.hasMore)break;}while(true);assert.equal(all.length,350);assert.deepEqual(all.map(e=>e.content.i),Array.from({length:350},(_,i)=>i));
});
test('the opt-in trainer server forwards only allowed operations',async t=>{
 const pipe=process.platform==='win32'?`\\\\.\\pipe\\muon-test-${randomUUID()}`:path.join(os.tmpdir(),`muon-${randomUUID()}.sock`);const server=startTrainerServer(pipe,async(op,args)=>({op,args}));await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});t.after(()=>server.close());
 async function request(op){return new Promise((resolve,reject)=>{const socket=net.createConnection(pipe),chunks=[];socket.on('connect',()=>socket.write(JSON.stringify({id:1,op,args:{}})+'\n'));socket.on('data',c=>{chunks.push(c);if(Buffer.concat(chunks).includes(10)){const response=JSON.parse(Buffer.concat(chunks).toString());socket.end();resolve(response);}});socket.on('error',reject);});}
 assert.equal((await request('trainingState')).result.op,'trainingState');assert.match((await request('setModelKey')).error,/Invalid trainer operation/);
});
