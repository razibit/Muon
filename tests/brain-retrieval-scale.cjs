// Explicit opt-in: synthetic vectors only, no model download or production database.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../dist/worker/brain/store.cjs');
const {Retriever,EMBEDDING_MODEL}=require('../dist/worker/brain/retrieval.cjs');
const count=10000,dimensions=384;
function vector(i){const v=Array(dimensions).fill(0),a=i%dimensions,b=(a+1+Math.floor(i/dimensions))%dimensions;v[a]=0.8;v[b]=0.6;return v;}
(async()=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'muon-vector-scale-')),file=path.join(folder,'brain.sqlite');let store,retriever,db;
 try{
  store=new Store(file);await store.ready;await store.close();store=null;
  db=new DatabaseSync(file);db.exec('BEGIN');
  const proc=db.prepare('INSERT INTO procedures(id,version,title,description,status,content,successes) VALUES(?,?,?,?,?,?,?)');
  const search=db.prepare('INSERT INTO procedure_search(key,text) VALUES(?,?)');
  const vec=db.prepare('INSERT INTO vectors(key,model,vector) VALUES(?,?,?)');
  for(let i=0;i<count;i++){
   const id=`p${i}`,title=`Fixture ${i}`,p={id,version:1,title,description:'Synthetic procedure',inputs:[],outputs:[],entry:'done',entryPoints:[],nodes:[{id:'done',kind:'return',label:'Done',values:{},summary:'Done',maxVisits:1}],origin:'fixture',status:'verified'};
   proc.run(id,1,title,p.description,'verified',JSON.stringify(p),1);search.run(id+'@1',title+' synthetic');vec.run(id+'@1',EMBEDDING_MODEL,JSON.stringify(vector(i)));
  }
  db.exec('COMMIT');db.close();db=null;
  store=new Store(file);await store.ready;retriever=new Retriever(store,folder);retriever.embed=async q=>vector(Number(q.slice(1)));
  let at=performance.now(),first=await retriever.search('q4321'),cold=performance.now()-at,wrong=first[0]?.id==='p4321'?0:1;
  const times=[];for(let i=0;i<30;i++){const id=(i*307+71)%count;at=performance.now();const got=await retriever.search('q'+id);times.push(performance.now()-at);if(got[0]?.id!=='p'+id)wrong++;}
  times.sort((a,b)=>a-b);const pct=q=>Math.round(times[Math.ceil(q*times.length)-1]*100)/100;
  console.log(JSON.stringify({scope:'Synthetic 384-dimensional vectors; fake encoder, 10000 indexed fixture graphs; no real semantic-quality claim',count,dimensions,samples:times.length,coldSearchMs:Math.round(cold),warmP50Ms:pct(.5),warmP95Ms:pct(.95),incorrectTopMatches:wrong,rssMiB:Math.round(process.memoryUsage().rss/1048576)},null,2));if(wrong)process.exitCode=1;
 }finally{
  db?.close();if(retriever)await retriever.close();if(store)await store.close();
  for(const name of ['brain.sqlite','brain.sqlite-wal','brain.sqlite-shm']){const target=path.join(folder,name);if(fs.existsSync(target))fs.unlinkSync(target);}
  fs.rmdirSync(folder);
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
