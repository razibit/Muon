// Explicit live test: uses the configured Meta key on temporary, synthetic data only.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Retriever}=require('../dist/worker/brain/retrieval.cjs');
const {MetaPlanner,metaTransport}=require('../dist/worker/brain/model.cjs');
const {Runtime}=require('../dist/worker/brain/runtime.cjs');
const {Tools}=require('../dist/worker/brain/tools.cjs');
const assert=require('node:assert/strict');
(async()=>{
 const root=path.resolve(__dirname,'..');if(fs.existsSync(path.join(root,'.env')))for(const line of fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/)){const m=line.match(/^MODEL_API_KEY=(.*)$/);if(m&&!process.env.MODEL_API_KEY)process.env.MODEL_API_KEY=m[1];}
 if(!process.env.MODEL_API_KEY)throw new Error('Configure MODEL_API_KEY before running the explicit live test');
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-live-brain-')),folder=path.join(data,'documents');fs.mkdirSync(folder);const file=path.join(folder,'draft.pdf');fs.writeFileSync(file,'%PDF-1.4\nSynthetic report fixture.');
 const store=new Store(path.join(data,'brain.sqlite')),retriever=new Retriever(store,path.join(root,'models','embeddings'));
 const tools=new Tools(root,data,store,async op=>{if(op==='watch')return {};throw new Error('This fixture has no desktop surface');},async()=>{},()=>{});
 const brain=new Runtime(store,retriever,new MetaPlanner(metaTransport(store),store),tools,()=>{});
 try{
  await brain.initialize();await brain.submit(`Rename the PDF file at ${file} to final-report.pdf in the same folder. Inspect its current identity before renaming and verify the resulting file. Do not touch other files.`);await brain.wait();
  console.log(JSON.stringify({status:brain.current.status,error:brain.current.error,steps:brain.current.steps,planRevision:brain.current.planRevision,result:brain.current.result},null,2));assert.equal(brain.current.status,'completed');assert.ok(fs.existsSync(path.join(folder,'final-report.pdf')));assert.equal(fs.existsSync(file),false);
  const events=await store.call('events',{taskId:brain.current.id});console.log('PASS: live Meta generated a valid graph and Muon executed a verified rename on a temporary fixture.');console.log('Tool events:',events.filter(e=>e.kind==='tool.result').map(e=>e.content.tool).join(', '));
 }finally{await brain.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
