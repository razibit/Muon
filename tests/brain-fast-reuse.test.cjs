const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Runtime}=require('../dist/worker/brain/runtime.cjs');
const {validateGraph}=require('../dist/worker/brain/graph.cjs');
const graph=(nodes,inputs=[],outputs=[])=>validateGraph({id:randomUUID(),version:1,title:'Fixture',description:'Controlled fixture',entry:nodes[0].id,inputs,outputs,nodes,origin:'fixture'});
const done=values=>({id:'done',kind:'return',label:'Done',values,summary:'Finished'});
const port=name=>({name,type:'string',description:name});
test('100 held-out requests measure exact, safe changed inputs, misleading and unknown cases',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-reuse-eval-')),store=new Store(path.join(dir,'brain.sqlite'));await store.ready;
 const p=graph([{id:'act',kind:'action',label:'Act',tool:'fixture.write',args:{folder:{$ref:'inputs.folder'}},output:'result',next:'done'},done({folder:{$ref:'inputs.folder'}})],[port('folder')],[port('folder')]);
 let plans=0,start=0,ready=null,wrong=0;const actions=[];
 const planner={plan:async()=>{plans++;return {procedure:graph([done({})]),inputs:{}}},reason:async()=>null};
 const retriever={search:async()=>[],index:async()=>{},close:async()=>{}};
 const host={catalog:()=>[],startTask:async()=>{},endTask:async()=>{},cancel:async()=>{},close:async()=>{},run:async(_name,args)=>{actions.push(args.folder);return {verified:true}}};
 const brain=new Runtime(store,retriever,planner,host,(kind,value)=>{if(kind==='task'&&value.status==='running'&&ready===null)ready=performance.now()-start});
 t.after(async()=>brain.close());await brain.initialize();
 await brain.submit('Inspect folder "seed"',{profile:'A'},{procedure:p,inputs:{folder:'seed'}});await brain.wait();
 const samples={exact:[],changed:[],misleading:[],unknown:[]};
 async function run(group,request,context,expected,expectFast){
  const before=plans,actionBefore=actions.length;ready=null;start=performance.now();await brain.submit(request,context);await brain.wait();const elapsed=ready??(performance.now()-start);samples[group].push(elapsed);
  if(expectFast){if(plans!==before||actions.length!==actionBefore+1||actions.at(-1)!==expected||brain.current.result?.values?.folder!==expected)wrong++;}
  else if(plans!==before+1||actions.length!==actionBefore)wrong++;
  assert.equal(brain.current.status,'completed');
 }
 for(let i=0;i<25;i++)await run('exact','Inspect folder "seed"',{profile:'A'},'seed',true);
 for(let i=0;i<30;i++){const value=`folder_${i}`;await run('changed',`Inspect folder "${value}"`,{profile:'A'},value,true);}
 for(let i=0;i<25;i++)await run('misleading',i%2?`Delete folder "different_${i}"`:`Inspect folder "other_${i}"`,{profile:i%2?'A':'B'},null,false);
 for(let i=0;i<20;i++)await run('unknown',`Unfamiliar task ${i}`,{profile:'A'},null,false);
 const percentile=(v,p)=>Math.round(v.slice().sort((a,b)=>a-b)[Math.ceil(v.length*p)-1]*100)/100;
 const metrics=Object.fromEntries(Object.entries(samples).map(([name,v])=>[name,{count:v.length,p50Ms:percentile(v,.5),p95Ms:percentile(v,.95),missesOver1500Ms:v.filter(x=>x>1500).length}]));
 t.diagnostic(JSON.stringify({scope:'Synthetic fixture; deterministic planner, no renderer or live model',metrics,wrongBindingsOrUnexpectedActions:wrong}));assert.equal(wrong,0);assert.equal(Object.values(samples).reduce((a,x)=>a+x.length,0),100);
});
