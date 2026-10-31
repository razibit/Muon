const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Retriever}=require('../dist/worker/brain/retrieval.cjs');

test('interrupted indexing remains durable and can finish during the next task',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-index-'));
 const store=new Store(path.join(dir,'brain.sqlite'));
 const retriever=new Retriever(store,dir);
 try{
  await store.ready;
  const p={id:'pending-test',version:1,title:'Fixture',description:'A test procedure',status:'candidate'};
  await store.call('saveProcedure',{procedure:p});
  assert.deepEqual(await store.call('pendingVectors'),['pending-test@1']);
  let release,started;const begun=new Promise(r=>started=r);
  retriever.embed=()=>new Promise(r=>{release=r;started();});
  let controller=new AbortController();retriever.startIndexing(controller.signal,'task-one');
  await begun;controller.abort();retriever.stopIndexing();release([1,0]);
  await new Promise(r=>setTimeout(r,30));
  assert.deepEqual(await store.call('pendingVectors'),['pending-test@1']);
  retriever.embed=async()=>[1,0];controller=new AbortController();retriever.startIndexing(controller.signal,'task-two');
  let pending;for(let i=0;i<50;i++){pending=await store.call('pendingVectors');if(!pending.length)break;await new Promise(r=>setTimeout(r,10));}
  assert.deepEqual(pending,[]);assert.equal((await store.call('vectors')).length,1);
 }finally{retriever.stopIndexing();await retriever.close();await store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
});
