const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Runtime}=require('../dist/worker/brain/runtime.cjs');
const {digest,CONTRACT_VERSION}=require('../dist/worker/brain/contracts.cjs');
const {validateGraph}=require('../dist/worker/brain/graph.cjs');
const {startTrainerServer}=require('../dist/desktop/trainer.cjs');
const {repeatedBrowserActionChanged,observedTabBecameInactive,alternativeEditableRole}=require('../dist/worker/brain/runtime.cjs');

test('a repeated browser fill is allowed only if fresh target state changed',async()=>{
 const args={action:'fill',role:'searchbox',name:'Search elements',value:'heart'};
 assert.equal(await repeatedBrowserActionChanged('browser.act',args,async()=>({disabled:false,value:''})),true);
 for(const result of [{disabled:false,value:'heart'},{disabled:true,value:''},{disabled:false,value:null}])assert.equal(await repeatedBrowserActionChanged('browser.act',args,async()=>result),false);
 assert.equal(await repeatedBrowserActionChanged('browser.act',{...args,action:'click'},async()=>({})),false);assert.equal(await repeatedBrowserActionChanged('browser.select',{},async()=>({})),true);
});
test('a repeated tab click is allowed only when fresh evidence shows it is no longer selected',async()=>{
 const args={action:'click',role:'tab',name:'Layers'};assert.equal(await repeatedBrowserActionChanged('browser.act',args,async()=>({disabled:false,selected:false})),true);
 for(const result of [{disabled:false,selected:true},{disabled:true,selected:false},{disabled:false,selected:null},{disabled:false}])assert.equal(await repeatedBrowserActionChanged('browser.act',args,async()=>result),false);
 assert.equal(await repeatedBrowserActionChanged('browser.act',{...args,role:'button'},async()=>({disabled:false,selected:false})),false);
});
test('a previously observed tab panel can establish changed state on the same current page',async()=>{
 const element={url:'https://example.test/',disabled:false,selected:null},base={url:element.url,tabId:12,profileId:'hey',securityChallenge:false},previous=[{...base,step:3,snapshot:'- tab "Layers"\n- tabpanel "Layers"'}],current={...base,snapshot:'- tab "Layers"\n- tabpanel "Arrange"'};
 assert.equal(observedTabBecameInactive('Layers',element,previous,current,2),true);assert.equal(await repeatedBrowserActionChanged('browser.act',{action:'click',role:'tab',name:'Layers'},async()=>element,async value=>observedTabBecameInactive('Layers',value,previous,current,2)),true);
 assert.equal(observedTabBecameInactive('Layers',element,previous,current,3),false);assert.equal(observedTabBecameInactive('Layers',element,previous,{...current,tabId:99},2),false);assert.equal(observedTabBecameInactive('Layers',element,previous,{...current,snapshot:'- tab "Layers"\n- tabpanel "Layers"'},2),false);assert.equal(observedTabBecameInactive('Layers',element,previous,{...current,snapshot:current.snapshot+' '.repeat(30000)},2),false);assert.equal(observedTabBecameInactive('Layers',{...element,disabled:true},previous,current,2),false);
});
test('editable role repair requires one uniquely observed compatible control',()=>{
 const args={action:'fill',role:'spinbutton',name:'X'},page={snapshot:'- textbox "X"',securityChallenge:false};assert.equal(alternativeEditableRole(args,page),'textbox');
 for(const snapshot of ['- textbox "X"\n- spinbutton "X"','- textbox "Other"','- button "X"','- textbox "X"'+ ' '.repeat(30000)])assert.equal(alternativeEditableRole(args,{...page,snapshot}),null);assert.equal(alternativeEditableRole(args,{...page,securityChallenge:true}),null);assert.equal(alternativeEditableRole({...args,action:'click'},page),null);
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
test('a rejected editable role is rebound once using same-page evidence before writing',async t=>{
 const url='https://www.canva.com/design/new/key/edit',p=makeGraph([{id:'fill',kind:'action',label:'Fill X',tool:'browser.act',args:{role:'spinbutton',name:'X',action:'fill',value:'163'},output:'filled',next:'observe'},{id:'observe',kind:'observe',label:'Read page',tool:'browser.observe',args:{},output:'page',next:'verify'},{id:'verify',kind:'verify',label:'Check X',condition:{ref:'locals.page.text',op:'equals',value:'163'},message:'Wrong value',next:'done'},done]),{brain,store,tools}=await setup(t,p),roles=[];let current='0';
 tools.catalog=()=>[{name:'browser.act',effect:'write'},{name:'browser.observe',effect:'read'},{name:'browser.element',effect:'read'}];tools.run=async(name,args)=>{if(name==='browser.act'){roles.push(args.role);if(args.role==='spinbutton')throw Object.assign(new Error('MUON_TARGET_MISSING: Target missing or ambiguous.'),{notDispatched:true});current=args.value;return {verified:false};}if(name==='browser.element')return {role:args.role,name:args.name,disabled:false,url,value:current};return {url,tabId:12,profileId:'hey',snapshot:'- textbox "X"',text:current};};
 await brain.submit('Set X to 163',{__training:{...training(),canvaEditing:{profileId:'hey',tabId:12,designUrl:url}}});await brain.wait();assert.equal(brain.current.status,'evaluating',brain.current.error);assert.deepEqual(roles,['spinbutton','textbox']);assert.equal(brain.current.context.completedEffects[0].args.role,'textbox');assert.equal(brain.current.pendingAction,null);const events=await store.call('eventsPage',{taskId:brain.current.id,after:0,limit:100});assert.ok(events.events.some(e=>e.kind==='action.rebound'&&e.content.toRole==='textbox'));
});
test('an explicitly requested control role is never silently changed',async t=>{
 const p=makeGraph([{id:'fill',kind:'action',label:'Fill X',tool:'browser.act',args:{role:'spinbutton',name:'X',action:'fill',value:'163'},output:'filled',next:'done'},done]),{brain,tools}=await setup(t,p),roles=[];brain.planner.recover=async()=>({kind:'help',strategy:'Inspect',instruction:'',question:'Inspect control',purpose:'information'});tools.catalog=()=>[{name:'browser.act',effect:'write'},{name:'browser.observe',effect:'read'},{name:'browser.element',effect:'read'}];tools.run=async(name,args)=>{if(name==='browser.act'){roles.push(args.role);throw Object.assign(new Error('MUON_TARGET_MISSING: Target missing or ambiguous.'),{notDispatched:true});}return {url:'https://example.test/',tabId:12,profileId:'hey',snapshot:'- textbox "X"',disabled:false};};
 await brain.submit('Fill the spinbutton X',{__training:{...training(),canvaEditing:{profileId:'hey',tabId:12,designUrl:'https://example.test/'}}});await brain.wait();assert.equal(brain.current.status,'waiting');assert.deepEqual(roles,['spinbutton']);assert.equal(brain.current.pendingAction,null);
});
test('a logo remains pending until saved-state and independent visual assessment pass',async t=>{
 const p=observed();p.nodes.find(n=>n.kind==='verify').outcomeId='logo';const {brain,store}=await setup(t,p),url='https://www.canva.com/design/new/key/edit';
 const visual={...training(),lessonId:'lesson-09',criteria:['logo-native','logo-reference','logo-visible'],canvaEditing:{exercise:'logo',profileId:'hey',tabId:12,designUrl:url,reference:{sha256:'pinned'}}},intent={kind:'task',request:'Draw a logo',reply:'',contextDependent:false,corrections:[],goal:{objective:'Draw a logo',resources:[],outcomes:[{id:'logo',kind:'information',description:'Complete reference logo'}],permittedTools:['test.observe']}};
 await brain.submit('Draw a logo',{__training:visual,__intent:intent});await brain.wait();const task=brain.current;assert.equal(task.status,'evaluating',task.error);assert.deepEqual(task.outcomes,[]);assert.match(task.result.summary,/assessment is pending/);assert.deepEqual(task.context.training.deferredVisualOutcomes,['logo']);
 task.context.completedEffects=[{id:'stroke',tool:'browser.pointer',args:{action:'stroke'}}];await store.call('saveTask',{task});
 const save=async(tool,content)=>{const id=randomUUID();await store.call('trainingEvidence',{id,taskId:task.id,tool,content,created:new Date().toISOString()});return id;};const page=await save('browser.observe',{url,profileId:'hey',tabId:12,snapshot:'- menuitem "All changes saved"'}),image=await save('browser.capture',{url,tabId:12,width:1000,height:700});
 const checks=[{id:'logo-native',source:'browser',evidenceId:page},{id:'logo-reference',source:'screenshot',evidenceId:image},{id:'logo-visible',source:'screenshot',evidenceId:image}].map(c=>({...c,passed:true,reference:'Independent test review'}));
 const assessed=await brain.assessTraining(task.id,checks);assert.equal(assessed.task.status,'completed');assert.equal(assessed.task.outcomes[0].assessmentId,assessed.assessment.id);assert.deepEqual(assessed.task.outcomes[0].evidenceIds,[page,image,image]);assert.match(assessed.task.result.summary,/independent visual assessment/);
});
test('a recovered lesson does not promote intermediate graphs and can audit an older promotion',async t=>{
 const p=observed(),{brain,store}=await setup(t,p);await brain.submit('A recovered lesson',{__training:training()});await brain.wait();const task=brain.current;task.repairs=1;await store.call('saveTask',{task});
 await brain.assessTraining(task.id,[await evidence(store,task,'page')]);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'candidate');assert.equal(await store.call('binding',{request:task.context.requestKey}),null);
 await store.call('promote',{id:p.id,version:1,taskId:task.id});const audit=await brain.auditRecoveredTraining(task.id);assert.deepEqual(audit.quarantined,[{id:p.id,version:1}]);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'candidate');assert.deepEqual((await brain.auditRecoveredTraining(task.id)).quarantined,[]);
 await store.call('promote',{id:p.id,version:1,taskId:'another-task'});const shared=await brain.auditRecoveredTraining(task.id);assert.deepEqual(shared.preserved,[{id:p.id,version:1}]);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'verified');
});
test('guided visual selection cannot become a replay binding and older promotion can be audited safely',async t=>{
 const p=observed(),{brain,store}=await setup(t,p),visual={...training(),lessonId:'lesson-09',canvaEditing:{exercise:'select-stroke'}};await brain.submit('Select the guided target',{__training:visual});await brain.wait();const task=brain.current;await brain.assessTraining(task.id,[await evidence(store,task,'page')]);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'candidate');assert.equal(await store.call('binding',{request:task.context.requestKey}),null);
 await store.call('promote',{id:p.id,version:1,taskId:task.id});await store.call('saveBinding',{request:task.context.requestKey,procedureId:p.id,version:1,inputs:{}});const audit=await brain.auditVisualSelectionTraining(task.id);assert.deepEqual(audit.quarantined,[{id:p.id,version:1}]);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'candidate');assert.equal(await store.call('binding',{request:task.context.requestKey}),null);assert.equal((await brain.get(task.id)).context.training.assistanceLevel,'guided');
 await store.call('promote',{id:p.id,version:1,taskId:'other-task'});await store.call('saveBinding',{request:'other-request',procedureId:p.id,version:1,inputs:{}});const shared=await brain.auditVisualSelectionTraining(task.id);assert.deepEqual(shared.preserved,[{id:p.id,version:1}]);assert.equal((await store.call('procedure',{id:p.id,version:1})).status,'verified');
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
test('a fresh matching page observation clears only the explicit tab selection effect',async t=>{
 const graph=makeGraph([{id:'select',kind:'action',label:'Select',tool:'browser.select',args:{profileId:'hey',tabId:12},output:'selected',next:'observe'},{id:'observe',kind:'observe',label:'Observe',tool:'browser.observe',args:{},output:'page',next:'done'},done]);
 const {brain,store,tools}=await setup(t,graph);tools.catalog=()=>[{name:'browser.select',effect:'write'},{name:'browser.observe',effect:'read'}];tools.run=async(name)=>name==='browser.select'?{verified:false}:{profileId:'hey',tabId:12,url:'https://example.test/'};await brain.submit('Select the training tab',{__training:training()});await brain.wait();assert.equal(brain.current.status,'evaluating',brain.current.error);const events=await store.call('eventsPage',{taskId:brain.current.id,after:0,limit:200});assert.ok(events.events.some(e=>e.kind==='browser.selection.verified'));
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
test('starting another lesson does not cancel an already paused task again',async t=>{
 const {brain,store,tools}=await setup(t,observed());await brain.submit('First lesson',{__training:training()});await brain.wait();const first=brain.current;first.status='paused';await store.call('saveTask',{task:first});let cancelled=0;tools.cancel=async()=>{cancelled++;};brain.planner={route:async text=>({kind:'task',request:text,reply:'',contextDependent:false,corrections:[]}),plan:async()=>({procedure:observed(),inputs:{}})};
 const second=(await brain.message('Second lesson',{__training:training()})).task;await brain.wait();assert.notEqual(second.id,first.id);assert.equal((await brain.get(first.id)).status,'paused');assert.equal(cancelled,0);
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
test('trainer guidance cannot be routed into a correction or weaken the original goal',async t=>{
 const {brain,store,tools}=await setup(t,observed());await brain.submit('Draw the complete symbol and wordmark',{__training:training()});await brain.wait();const task=brain.current;task.status='paused';task.intent={kind:'task',request:task.request,reply:'',contextDependent:false,corrections:[],goal:{objective:task.request,resources:[],outcomes:[{id:'complete',description:'Complete symbol and wordmark',kind:'information'}],permittedTools:['test.observe']}};task.context.originalMessage=task.request;await store.call('saveTask',{task});const original=structuredClone(task.intent);let routed=0,cancelled=0;tools.cancel=async()=>{cancelled++;};
 brain.planner={route:async()=>{routed++;return {kind:'correction',request:'Only start the symbol',goal:{outcomes:[]}};},recover:async()=>({kind:'help',strategy:'wait',instruction:'',question:'Need a fresh observation',purpose:'information'}),plan:async()=>({procedure:observed(),inputs:{}})};
 await brain.message('Start with the symbol',{__trainerGuidance:true});await brain.wait();assert.equal(routed,0);assert.equal(cancelled,0);assert.deepEqual(brain.current.intent,original);assert.equal(brain.current.request,'Draw the complete symbol and wordmark');assert.equal(brain.current.context.originalMessage,'Draw the complete symbol and wordmark');assert.deepEqual(brain.current.context.guidanceSources,['trainer']);assert.deepEqual(brain.current.context.guidance,['Start with the symbol']);
});
test('new trainer hints start separate recovery episodes without erasing trace history',async t=>{
 const {brain,store}=await setup(t,observed());await brain.submit('Inspect the training canvas',{__training:training()});await brain.wait();const task=brain.current;task.status='paused';await store.call('saveTask',{task});brain.planner={recover:async()=>({kind:'help',strategy:'inspect',instruction:'',question:'Need another observation',purpose:'information'}),plan:async()=>({procedure:observed(),inputs:{}})};
 for(const hint of ['Inspect the pen','Inspect the color','Inspect the selected stroke']){await brain.message(hint,{__trainerGuidance:true});await brain.wait();assert.equal(brain.current.status,'waiting',brain.current.error);}
 assert.deepEqual(brain.current.recovery.attempts.map(a=>a.episode),[1,2,3]);assert.equal(brain.current.context.guidance.length,3);
});
test('rebinding a paused Canva lesson preserves its goal and effects and discards stale captures',async t=>{
 const {brain,store}=await setup(t,observed());await brain.submit('Draw the complete logo',{__training:training()});await brain.wait();const task=brain.current,url='https://www.canva.com/design/new/key/edit';task.status='paused';task.context.training.canvaEditing={profileId:'hey',tabId:12,designUrl:url};task.context.training.canvaCapture={captureId:'old'};task.context.completedEffects=[{id:'effect',tool:'browser.select',args:{profileId:'hey',tabId:12}}];task.intent={kind:'task',request:task.request,reply:'',contextDependent:false,corrections:[],goal:{objective:task.request,resources:[],outcomes:[{id:'logo',kind:'information',description:'Complete logo'}],permittedTools:[]}};await store.call('saveTask',{task});const goal=structuredClone(task.intent);
 const result=await brain.rebindTrainingCanva(task.id,{profileId:'hey',tabId:23,designUrl:url});assert.equal(result.changed,true);assert.equal(task.context.training.canvaEditing.tabId,23);assert.equal(task.context.training.canvaCapture,undefined);assert.equal(task.context.training.rebindPending.previousTabId,12);assert.deepEqual(task.intent,goal);assert.equal(task.context.completedEffects[0].args.tabId,12);assert.equal((await brain.rebindTrainingCanva(task.id,{profileId:'hey',tabId:23,designUrl:url})).changed,false);
 await assert.rejects(brain.rebindTrainingCanva(task.id,{profileId:'hi',tabId:24,designUrl:url}),/unambiguous/);task.pendingAction={nodeId:'n',tool:'browser.pointer',args:{},at:new Date().toISOString()};await assert.rejects(brain.rebindTrainingCanva(task.id,{profileId:'hey',tabId:24,designUrl:url}),/unambiguous/);
});
test('event cursors reconstruct all events beyond the recent 300',async t=>{
 const {store}=await setup(t,observed());for(let i=0;i<350;i++)await store.call('event',{taskId:'many',kind:'test',data:{i}});let cursor=0,all=[];do{const page=await store.call('eventsPage',{taskId:'many',after:cursor,limit:75});all.push(...page.events);cursor=page.nextCursor;if(!page.hasMore)break;}while(true);assert.equal(all.length,350);assert.deepEqual(all.map(e=>e.content.i),Array.from({length:350},(_,i)=>i));
});
test('the opt-in trainer server forwards only allowed operations',async t=>{
 const pipe=process.platform==='win32'?`\\\\.\\pipe\\muon-test-${randomUUID()}`:path.join(os.tmpdir(),`muon-${randomUUID()}.sock`);const server=startTrainerServer(pipe,async(op,args)=>({op,args}));await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});t.after(()=>server.close());
 async function request(op){return new Promise((resolve,reject)=>{const socket=net.createConnection(pipe),chunks=[];socket.on('connect',()=>socket.write(JSON.stringify({id:1,op,args:{}})+'\n'));socket.on('data',c=>{chunks.push(c);if(Buffer.concat(chunks).includes(10)){const response=JSON.parse(Buffer.concat(chunks).toString());socket.end();resolve(response);}});socket.on('error',reject);});}
 assert.equal((await request('trainingState')).result.op,'trainingState');assert.match((await request('setModelKey')).error,/Invalid trainer operation/);
});
