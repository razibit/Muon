const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MetaPlanner,metaTransport,validateLearnExpansion,compactPlanningEvidence}=require('../dist/worker/brain/model.cjs');

test('a learned step cannot immediately delegate the same work again',()=>{
 const nested={entry:'observe',nodes:[{id:'observe',kind:'observe',next:'gap'},{id:'gap',kind:'learn',next:'done'},{id:'done',kind:'return'}]};assert.throws(()=>validateLearnExpansion(nested),/deferred itself/);
 const actionable={entry:'observe',nodes:[{id:'observe',kind:'observe',next:'act'},{id:'act',kind:'action',next:'gap'},{id:'gap',kind:'learn',next:'done'},{id:'done',kind:'return'}]};assert.doesNotThrow(()=>validateLearnExpansion(actionable));
 const readOnly={entry:'observe',nodes:[{id:'observe',kind:'observe',next:'done'},{id:'done',kind:'return'}]};assert.doesNotThrow(()=>validateLearnExpansion(readOnly));
});
test('planning removes repeated accessibility boilerplate without changing stored evidence',()=>{
 const original={snapshot:'- generic\n- tab "Elements"\n- InlineTextBox "Elements"\n- searchbox "Search elements"',text:'Canva editor',nested:{imageDataUrl:'data:image/png;base64,AA=='}};const result=compactPlanningEvidence(original);
 assert.match(result.snapshot,/tab "Elements"/);assert.match(result.snapshot,/searchbox "Search elements"/);assert.doesNotMatch(result.snapshot,/InlineTextBox|^- generic$/m);assert.match(original.snapshot,/InlineTextBox/);assert.equal(result.nested.imageDataUrl,original.nested.imageDataUrl);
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
