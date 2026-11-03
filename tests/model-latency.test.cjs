const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MetaPlanner,metaTransport,validateLearnExpansion,compactPlanningEvidence,compactTrainingPlanningContext,compactTrainingRecoveryDiagnostics,compactTrainingRecovery,prepareModelPayload,summarizePlanningProcedure}=require('../dist/worker/brain/model.cjs');

test('recovery receives the current trainer hint without changing the user goal',async()=>{
 const payloads=[],planner=new MetaPlanner(async(_system,payload)=>{payloads.push(payload);return {kind:'investigate',strategy:'Inspect',instruction:'Inspect',question:'',purpose:'information'};},{call:async()=>[]});
 const task={id:'t',request:'Complete the logo',intent:{goal:{objective:'Complete the logo'}},context:{guidance:['Old hint','Click Position'],guidanceSources:['trainer','trainer']},error:'Trainer supplied additional guidance'};
 await planner.recover(task,{events:[]},[],new AbortController().signal);assert.equal(payloads[0].task.trainerGuidance,'Click Position');assert.equal(payloads[0].task.goal.objective,'Complete the logo');
 task.error='Another failure';await planner.recover(task,{events:[]},[],new AbortController().signal);assert.equal(payloads[1].task.trainerGuidance,undefined);
});

test('a learned step cannot immediately delegate the same work again',()=>{
 const nested={entry:'observe',nodes:[{id:'observe',kind:'observe',next:'gap'},{id:'gap',kind:'learn',next:'done'},{id:'done',kind:'return'}]};assert.throws(()=>validateLearnExpansion(nested),/deferred itself/);
 const actionable={entry:'observe',nodes:[{id:'observe',kind:'observe',next:'act'},{id:'act',kind:'action',next:'gap'},{id:'gap',kind:'learn',next:'done'},{id:'done',kind:'return'}]};assert.doesNotThrow(()=>validateLearnExpansion(actionable));
 const readOnly={entry:'observe',nodes:[{id:'observe',kind:'observe',next:'done'},{id:'done',kind:'return'}]};assert.doesNotThrow(()=>validateLearnExpansion(readOnly));
});
test('planning removes repeated accessibility boilerplate without changing stored evidence',()=>{
 const original={snapshot:'- generic\n- tab "Elements"\n- InlineTextBox "Elements"\n- searchbox "Search elements"',text:'Canva editor',nested:{imageDataUrl:'data:image/png;base64,AA=='}};const result=compactPlanningEvidence(original);
 assert.match(result.snapshot,/tab "Elements"/);assert.match(result.snapshot,/searchbox "Search elements"/);assert.doesNotMatch(result.snapshot,/InlineTextBox|^- generic$/m);assert.match(original.snapshot,/InlineTextBox/);assert.equal(result.nested.imageDataUrl,original.nested.imageDataUrl);
});
test('training planning keeps user guidance and recent hints without duplicating old stroke points',()=>{
 const points=Array.from({length:37},(_,i)=>({x:i,y:i})),context={training:{lessonId:'lesson-09'},guidance:['old hint','keep this user choice',...Array.from({length:5},(_,i)=>'hint '+i)],guidanceSources:['trainer','user',...Array(5).fill('trainer')],completedEffects:[{id:'stroke',tool:'browser.pointer',args:{action:'stroke',points}},{id:'fill',tool:'browser.act',args:{action:'fill',value:'Meta'}}]},before=JSON.stringify(context),result=compactTrainingPlanningContext(context);
 assert.deepEqual(result.guidance,['keep this user choice','hint 1','hint 2','hint 3','hint 4']);assert.equal(result.omittedTrainerHints,2);assert.equal(result.completedEffects[0].args.pointCount,37);assert.equal(result.completedEffects[0].args.points,undefined);assert.equal(result.completedEffects[1].args.value,'Meta');assert.equal(JSON.stringify(context),before);assert.ok(JSON.stringify(result).length<before.length);assert.equal(compactTrainingPlanningContext({guidance:['ordinary']} ).guidance[0],'ordinary');
});
test('training recovery compacts historical graphs while preserving the active node and evidence',()=>{
 const nodes=Array.from({length:100},(_,i)=>({id:'n'+i,label:'old '.repeat(100)})),frame={nodeId:'n99',procedure:{id:'p',version:3,title:'Current',nodes},locals:{selected:'current evidence'},evidence:{selected:{kind:'observe'}}},diagnostics={failedNode:{id:'n99'},frames:[frame],events:Array.from({length:80},(_,i)=>({seq:i})),history:Array.from({length:30},(_,i)=>({i}))},before=JSON.stringify(diagnostics),result=compactTrainingRecoveryDiagnostics(diagnostics);
 assert.equal(result.frames[0].procedure.currentNode.id,'n99');assert.equal(result.frames[0].procedure.nodes,undefined);assert.equal(result.frames[0].locals.selected,'current evidence');assert.equal(result.events.length,24);assert.equal(result.events.at(-1).seq,79);assert.equal(result.history.length,12);assert.equal(result.omittedOlderEvents,56);assert.equal(JSON.stringify(diagnostics),before);assert.ok(JSON.stringify(result).length<before.length/4);
 const recovery={calls:16,needsDifferentStrategy:true,attempts:Array.from({length:40},(_,i)=>({i}))},short=compactTrainingRecovery(recovery);assert.equal(short.attempts.length,10);assert.equal(short.attempts.at(-1).i,39);assert.equal(short.calls,16);assert.equal(short.needsDifferentStrategy,true);assert.equal(recovery.attempts.length,40);
 const context={training:{lessonId:'lesson-09'},effectEvidence:Array.from({length:30},(_,i)=>({i})),unverified:[{id:'keep'}],completedEffects:[{id:'effect'}]},planning=compactTrainingPlanningContext(context);assert.equal(planning.effectEvidence.length,12);assert.equal(planning.effectEvidence.at(-1).i,29);assert.equal(planning.omittedOlderEffectEvidence,18);assert.deepEqual(planning.unverified,context.unverified);assert.deepEqual(planning.completedEffects,context.completedEffects);assert.equal(context.effectEvidence.length,30);
});
test('model payload keeps the reference and newest distinct images with accurate labels',()=>{
 const ref='data:ref',old='data:old',middle='data:middle',recent='data:recent',payload={referenceImage:{imageDataUrl:ref},frames:[{imageDataUrl:old},{imageDataUrl:middle},{imageDataUrl:recent},{imageDataUrl:recent}]},result=prepareModelPayload(payload);
 assert.deepEqual(result.images,[ref,middle,recent]);assert.equal(result.data.referenceImage.imageDataUrl,'image 1');assert.equal(result.data.frames[0].imageDataUrl,'image omitted due to capture limit');assert.equal(result.data.frames[2].imageDataUrl,'image 3');assert.equal(result.data.frames[3].imageDataUrl,'image 3');assert.deepEqual(prepareModelPayload(payload,1).images,[ref]);assert.deepEqual(prepareModelPayload(payload,0).images,[]);
});
test('planner procedure summaries preserve callable ports without sending full graph arguments',()=>{
 const p={id:'p',version:2,title:'t',description:'d',status:'verified',entry:'a',entryPoints:[],inputs:[{name:'target',type:'string',description:'target'}],outputs:[],nodes:[{id:'a',kind:'action',label:'Click',tool:'browser.act',args:{value:'private-long-value'}}]},summary=summarizePlanningProcedure(p);assert.equal(summary.id,'p');assert.deepEqual(summary.inputs,p.inputs);assert.equal(summary.steps[0].tool,'browser.act');assert.equal(JSON.stringify(summary).includes('private-long-value'),false);
});
test('continuation planning sends its current frames only once',async()=>{
 const graph={id:'candidate',version:1,title:'Observe',description:'Observe',inputs:[],outputs:[],entry:'done',nodes:[{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]},planner=new MetaPlanner(async(_system,payload)=>{assert.deepEqual(payload.frames,[]);assert.equal(payload.context.checkpoint[0].procedure,'Current');assert.equal(payload.context.checkpoint[0].locals.fresh,'yes');return {procedure:graph,inputs:{}}},{call:async()=>[]});
 await planner.plan({id:'t',request:'continue',context:{checkpoint:[{procedure:'Old'}]},frames:[{procedure:{title:'Current'},nodeId:'next',inputs:{},locals:{fresh:'yes'},evidence:{}}],error:null,pendingAction:null},[],[],new AbortController().signal,'Continue');
});

test('planner records task-linked validation attempts without logging task content',async()=>{
 const events=[];let calls=0;const traces=[];
 const graph={id:'candidate',version:1,title:'Fixture',description:'Fixture',inputs:[],outputs:[],entry:'ask',nodes:[{id:'ask',kind:'ask',label:'Ask',question:'Choose',output:'answer',outputType:'number',choices:[{label:'Two',value:2}],next:'done'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]};
 const store={call:async(op,a)=>{if(op==='event')events.push(a);return []}};
 const planner=new MetaPlanner(async(system,payload,schema,purpose,signal,trace)=>{traces.push(trace);assert.equal(payload.context.requestKey,undefined);assert.equal(payload.context.browser,'selected');calls++;return {procedure:{...graph,nodes:[{...graph.nodes[0],...(calls===1?{}:{allowOther:false})},graph.nodes[1]]},inputs:{}}},store);
 const task={id:'task-1',request:'private request',context:{requestKey:'private request duplicate',browser:'selected'},frames:[],error:null,pendingAction:null};
 await planner.plan(task,[],[],new AbortController().signal);
 assert.deepEqual(traces.map(t=>t.attempt),[1,2]);assert.ok(traces.every(t=>t.taskId==='task-1'));
 assert.deepEqual(events.map(e=>[e.taskId,e.data.ok,e.data.phase]),[['task-1',false,'question'],['task-1',true,undefined]]);
 assert.equal(events[0].data.category,'question_contract');
 assert.doesNotMatch(JSON.stringify(events),/private request|Choose/);
});

test('invalid graph telemetry reports a fixed reason without its private node identifiers',async()=>{
 const events=[];let calls=0;
 const store={call:async(op,a)=>{if(op==='event')events.push(a);return []}};
 const graph={id:'candidate',version:1,title:'Fixture',description:'Fixture',inputs:[{name:'known',type:'boolean',description:'Known input'}],outputs:[],entry:'private-entry',nodes:[{id:'private-entry',kind:'branch',label:'Branch',condition:{ref:'inputs.known',op:'exists'},next:'done',otherwise:'private-missing'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]};
 const planner=new MetaPlanner(async()=>{calls++;return {procedure:{...graph,nodes:[{...graph.nodes[0],otherwise:calls===1?'private-missing':'done'},graph.nodes[1]]},inputs:{known:true}}},store);
 await planner.plan({id:'task-graph',request:'private request',context:{},frames:[],error:null,pendingAction:null},[],[],new AbortController().signal);
 assert.equal(events[0].data.phase,'graph');assert.equal(events[0].data.category,'dangling_edge');assert.equal(events[1].data.ok,true);
 assert.doesNotMatch(JSON.stringify(events),/private/);
});
test('unbound planning data is classified without exposing its name',async()=>{
 const events=[];let calls=0;const store={call:async(op,a)=>{if(op==='event')events.push(a);return []}},planner=new MetaPlanner(async()=>({procedure:{id:'p',version:1,title:'Test',description:'Test',inputs:[],outputs:[],entry:'read',nodes:[{id:'read',kind:'observe',label:'Read',tool:'test.observe',args:{},output:'page',next:'check'},{id:'check',kind:'verify',label:'Check',condition:{ref:++calls===1?'locals.privateValue.ready':'locals.page.ready',op:'equals',value:true},message:'Missing',next:'done'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]},inputs:{}}),store);
 await planner.plan({id:'task',request:'private request',context:{},frames:[],error:null,pendingAction:null},[],[{name:'test.observe',effect:'read',inputSchema:{required:[]}}],new AbortController().signal);assert.equal(events[0].data.category,'unbound_local');assert.doesNotMatch(JSON.stringify(events),/privateValue|private request/);
});
test('model output cannot assign fixture provenance to a live proposal',async()=>{
 const graph={id:'candidate',version:1,title:'Navigate',description:'Observe',trainingEnvironment:'fixture',inputs:[],outputs:[],entry:'done',nodes:[{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]},planner=new MetaPlanner(async()=>({procedure:graph,inputs:{}}),{call:async()=>[]});
 const result=await planner.plan({id:'task',request:'Open the page',context:{},frames:[],error:null,pendingAction:null},[],[],new AbortController().signal);assert.equal(result.procedure.trainingEnvironment,undefined);
});

test('Meta transport records timing and cache usage against the task without payload or key',async()=>{
 const previousFetch=global.fetch,previousKey=process.env.MODEL_API_KEY;process.env.MODEL_API_KEY='test-secret';const events=[];let request;
 global.fetch=async(url,options)=>{request=JSON.parse(options.body);return {ok:true,json:async()=>({model:'fixture-model',usage:{prompt_tokens:200,completion_tokens:25,prompt_tokens_details:{cached_tokens:180}},choices:[{message:{content:'{"ok":true}'}}]})}};
 try{
  const transport=metaTransport({call:async(op,a)=>{events.push(a)}});
  const result=await transport('fixed system',{message:'private content'},{type:'object'},'graph-planning',new AbortController().signal,{taskId:'task-2',attempt:2});
  assert.deepEqual(result,{ok:true});assert.equal(request.prompt_cache_key,'muon-graph-planning-v1');
  assert.equal(events[0].taskId,'task-2');assert.equal(events[0].data.attempt,2);assert.equal(events[0].data.usage.prompt_tokens_details.cached_tokens,180);
  assert.doesNotMatch(JSON.stringify(events),/private content|test-secret/);
 }finally{global.fetch=previousFetch;if(previousKey===undefined)delete process.env.MODEL_API_KEY;else process.env.MODEL_API_KEY=previousKey;}
});
