// Real MCP/Chrome + real filesystem + graph runtime. The planner is a deterministic fixture.
// No production procedures are seeded. Every graph below exists only in this isolated test database.
const {createRequire}=require('node:module');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const mcpRequire=createRequire(require.resolve('@playwright/mcp/package.json')),{chromium}=mcpRequire('playwright');
const {createConnection}=require('@playwright/mcp'),{Client}=require('@modelcontextprotocol/sdk/client/index.js'),{InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {Store}=require('../dist/worker/brain/store.cjs'),{Tools}=require('../dist/worker/brain/tools.cjs'),{Runtime}=require('../dist/worker/brain/runtime.cjs'),{validateGraph}=require('../dist/worker/brain/graph.cjs');
const port=(name,type='string')=>({name,type,description:name});
const done=(values={})=>({id:'done',kind:'return',label:'Verified',values,summary:'Renamed and verified the course report.'});
const make=(title,nodes,inputs=[],outputs=[])=>validateGraph({id:randomUUID(),version:1,title,description:title,inputs,outputs,entry:nodes[0].id,nodes,origin:'fixture'});
const main=make('Rename course report using current browser instructions',[
 {id:'instructions',kind:'learn',label:'Learn instruction lookup',instruction:'Read the course instruction in the browser and return its filename as name',output:'instructions',next:'files'},
 {id:'files',kind:'observe',label:'Locate PDF',tool:'files.list',args:{folder:{$ref:'inputs.folder'}},output:'files',next:'rename'},
 {id:'rename',kind:'action',label:'Rename PDF',tool:'files.rename',args:{path:{$ref:'locals.files.files.0.path'},name:{$ref:'locals.instructions.name'},expectedSize:{$ref:'locals.files.files.0.size'},expectedMtime:{$ref:'locals.files.files.0.mtime'}},output:'renamed',next:'inspect'},
 {id:'inspect',kind:'observe',label:'Inspect result',tool:'files.inspect',args:{path:{$ref:'locals.renamed.path'}},output:'result',next:'verify'},
 {id:'verify',kind:'verify',label:'Verify file exists',condition:{ref:'locals.result.isFile',op:'truthy'},message:'Missing report',next:'done'},done({path:{$ref:'locals.result.path'}})
],[port('folder')],[port('path')]);
const instruction=make('Read current course report filename',[
 {id:'open',kind:'action',label:'Show instruction',tool:'browser.act',args:{role:'button',name:'Show instructions',action:'click'},output:'clicked',next:'read'},
 {id:'read',kind:'observe',label:'Read instruction',tool:'browser.observe',args:{},output:'page',next:'verify'},
 {id:'verify',kind:'verify',label:'Instruction is visible',condition:{ref:'locals.page.text',op:'contains',value:'Submit as '},message:'Instruction missing',next:'parse'},
 {id:'parse',kind:'reason',label:'Extract current filename',instruction:'Extract the filename',context:{$ref:'locals.page.text'},output:'name',outputType:'string',next:'done'},done({name:{$ref:'locals.name'}})
],[],[port('name')]);
const repair=make('Repair the changed announcement button',[
 {id:'read',kind:'observe',label:'Inspect changed page',tool:'browser.observe',args:{},output:'before',next:'open'},
 {id:'open',kind:'action',label:'Open changed control',tool:'browser.act',args:{role:'button',name:'Show updated instructions',action:'click'},output:'clicked',next:'after'},
 {id:'after',kind:'observe',label:'Read result',tool:'browser.observe',args:{},output:'page',next:'verify'},
 {id:'verify',kind:'verify',label:'Verify instruction',condition:{ref:'locals.page.text',op:'contains',value:'Submit as '},message:'Missing announcement',next:'done'},done({replacement:{dispatched:true,verified:true}})
],[],[port('replacement','object')]);
(async()=>{
 const root=path.resolve(__dirname,'..'),data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-workflow-'));let target='123_Mango.pdf',button='Show instructions';
 const server=http.createServer((_,res)=>res.end(`<h1>Course announcement fixture</h1><button onclick="document.querySelector('p').hidden=false">${button}</button><p hidden>Submit as ${target}</p>`));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let browser,connection,client,brain;const store=new Store(path.join(data,'brain.sqlite'));let plans=0,reasonCalls=0;
 try{
  browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext(),page=await context.newPage();connection=await createConnection({},()=>Promise.resolve(context));
  const [a,b]=InMemoryTransport.createLinkedPair();await connection.connect(a);client=new Client({name:'muon-workflow-fixture',version:'1'});await client.connect(b);
  const tools=new Tools(root,data,store,async()=>({}),async()=>{},()=>{});tools.browser.client=client;tools.browser.session='isolated-fixture';tools.browser.codeTool=(await client.listTools()).tools.some(t=>t.name==='browser_run_code_unsafe')?'browser_run_code_unsafe':'browser_run_code';
  const planner={plan:async(task,candidates,available,signal,instructionText)=>{
   plans++;if(instructionText)return {procedure:instructionText.startsWith('Repair')?repair:instruction,inputs:{}};
   if(plans===1)return {procedure:main,inputs:{folder:task.context.folder}};
   const reused=candidates.filter(p=>p.id===main.id&&p.status==='verified').sort((a,b)=>b.version-a.version)[0];assert.ok(reused,'retrieval supplies the verified procedure');
   return {procedure:make('Reuse renamed report workflow', [{id:'reuse',kind:'call',label:'Use learned procedure',procedureId:reused.id,version:reused.version,args:{folder:{$ref:'inputs.folder'}},output:'result',next:'done'},done({path:{$ref:'locals.result.path'}})],[port('folder')],[port('path')]),inputs:{folder:task.context.folder}};
  },reason:async(_,text)=>{reasonCalls++;const match=text.match(/Submit as ([^\s]+\.pdf)/);assert.ok(match);return match[1];}};
  const retrieval={search:async()=>store.call('procedures'),index:async()=>{},close:async()=>{}};brain=new Runtime(store,retrieval,planner,tools,()=>{});await brain.initialize();
  const request='Rename the course PDF using the current teacher instruction.';const records=[];let folder;
  for(let i=0;i<4;i++){
   if(i<2){folder=path.join(data,'course-'+i);fs.mkdirSync(folder);}
   else fs.unlinkSync(path.join(folder,target));
   target=['123_Mango.pdf','456_Orange.pdf','789_Apple.pdf','321_Pear.pdf'][i];if(i>=2)button='Show updated instructions';
   fs.writeFileSync(path.join(folder,'draft.pdf'),'%PDF-1.4\nSynthetic course report');await page.goto(`http://127.0.0.1:${server.address().port}/`);
   const start=performance.now();await brain.submit(request,{folder});await brain.wait();assert.equal(brain.current.status,'completed',brain.current.error||'workflow completed');assert.ok(fs.existsSync(path.join(folder,target)));assert.equal(fs.existsSync(path.join(folder,'draft.pdf')),false);
   records.push({case:['cold learn','changed folder/input','changed browser control repair','reuse repaired path'][i],milliseconds:Math.round(performance.now()-start),plans,reasonCalls,planRevision:brain.current.planRevision});
  }
  assert.equal(plans,4,'cold root + learned child + changed-input binding + one repair; final run needs no planning');
  const artifact={scope:'Local browser + native filesystem fixtures, deterministic planner, not real Classroom',records};fs.writeFileSync(path.join(root,'benchmarks','idt-workflow-results.json'),JSON.stringify(artifact,null,2)+'\n');console.log('PASS:',JSON.stringify(artifact,null,2));
 }finally{await brain?.close();if(!brain)await store.close();await client?.close();await connection?.close();await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
