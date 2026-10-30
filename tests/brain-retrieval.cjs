// Actual local encoder plus a labelled, synthetic 10k-catalog lookup benchmark.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {Store}=require('../dist/worker/brain/store.cjs'),{Retriever,EMBEDDING_MODEL}=require('../dist/worker/brain/retrieval.cjs'),{validateGraph}=require('../dist/worker/brain/graph.cjs');
(async()=>{
 const root=path.resolve(__dirname,'..'),folder=fs.mkdtempSync(path.join(os.tmpdir(),'muon-retrieval-')),file=path.join(folder,'brain.sqlite'),store=new Store(file),retriever=new Retriever(store,path.join(root,'models','embeddings'),false,warning=>{throw new Error(warning);});
 try{
  await store.ready;const start=performance.now(),embedding=await retriever.embed('Rename a course report PDF');assert.equal(embedding.length,384);assert.ok(Math.abs(embedding.reduce((sum,v)=>sum+v*v,0)-1)<.001);const encoderColdMs=performance.now()-start;
  const examples=[['files','Rename local course report','Inspect PDF identity and rename a report file'],['windows','Arrange desktop windows','Resize and position native application windows'],['paint','Draw on a canvas','Use brush strokes and colors in an illustration']];
  for(const [id,title,description] of examples){const p=validateGraph({id,version:1,title,description,inputs:[],outputs:[],entry:'done',nodes:[{id:'done',label:'Fixture',kind:'return',values:{},summary:'Fixture only'}],origin:'fixture',status:'verified'});await store.call('saveProcedure',{procedure:p});await retriever.index(p);}
  const semanticStart=performance.now(),matches=await retriever.search('Change the filename of my PDF document');assert.equal(matches[0].id,'files');const semanticMs=performance.now()-semanticStart;
  const db=new DatabaseSync(file),insert=db.prepare('INSERT INTO procedures(id,version,title,description,status,content) VALUES(?,?,?,?,?,?)'),fts=db.prepare('INSERT INTO procedure_search VALUES(?,?)');
  db.exec('BEGIN');for(let i=0;i<10000;i++){const id='catalog-'+i,p={id,version:1,title:'Synthetic catalog '+i,description:'Fixture catalog entry',status:'verified',inputs:[],outputs:[],entry:'done',nodes:[{id:'done',kind:'return',label:'Fixture',values:{},summary:'Fixture only',maxVisits:1}],origin:'fixture',entryPoints:[]};insert.run(id,1,p.title,p.description,p.status,JSON.stringify(p));fts.run(id+'@1','fixture token'+i);}db.exec('COMMIT');db.close();
  const ftsTimes=[],graphTimes=[];for(let i=0;i<30;i++){let at=performance.now();const keys=await store.call('search',{query:'token'+(9700+i)});ftsTimes.push(performance.now()-at);at=performance.now();const graphs=await store.call('candidates',{keys});graphTimes.push(performance.now()-at);assert.equal(graphs.length,1);}
  const p95=xs=>Math.round(xs.sort((a,b)=>a-b)[Math.floor(xs.length*.95)]*100)/100;
  const results={scope:'One local CPU encoder, 3 genuinely embedded procedures; 10000 additional synthetic catalog entries have no vectors. Lookup timings exclude planning and tool execution.',model:EMBEDDING_MODEL,encoderColdMs:Math.round(encoderColdMs),semanticQueryMs:Math.round(semanticMs),catalogSize:10003,samples:30,ftsP95Ms:p95(ftsTimes),graphLoadP95Ms:p95(graphTimes)};
  fs.writeFileSync(path.join(root,'benchmarks','idt-retrieval-results.json'),JSON.stringify(results,null,2)+'\n');console.log('PASS:',JSON.stringify(results,null,2));
 }finally{await retriever.close();await store.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
