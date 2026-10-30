// Browser/MCP adapter integration against a local fixture, not a user's profile.
const {createRequire}=require('node:module');const path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const mcpRequire=createRequire(require.resolve('@playwright/mcp/package.json'));
const {chromium}=mcpRequire('playwright');
const {createConnection}=require('@playwright/mcp');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {BrowserAdapter}=require('../dist/worker/brain/browser.cjs');
(async()=>{
 const server=http.createServer((_,res)=>res.end('<h1>Course announcement</h1><p>Name the report 123_Mango.pdf.</p><label>Search<input aria-label="Search"></label><button onclick="document.querySelector(\'p\').textContent=\'Results for \'+document.querySelector(\'input\').value">Find</button>'));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser,connection,client;
 try{
  browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext();await context.newPage();connection=await createConnection({},()=>Promise.resolve(context));
  const [a,b]=InMemoryTransport.createLinkedPair();await connection.connect(a);client=new Client({name:'muon-fixture',version:'1'});await client.connect(b);
  const adapter=new BrowserAdapter();adapter.client=client;adapter.codeTool=(await client.listTools()).tools.some(t=>t.name==='browser_run_code_unsafe')?'browser_run_code_unsafe':'browser_run_code';
  const signal=AbortSignal.timeout(30000);await adapter.navigate(`http://127.0.0.1:${server.address().port}/`,signal);const observed=await adapter.observe({},signal);assert.match(observed.text,/123_Mango/);
  assert.equal((await adapter.act({role:'textbox',name:'Search',action:'fill',value:'first'},signal)).verified,true);await adapter.act({role:'button',name:'Find',action:'click'},signal);assert.match((await adapter.observe({},signal)).text,/Results for first/);
  await context.pages()[0].evaluate(()=>{document.querySelector('input').outerHTML='<input aria-label="Search">';});
  assert.equal((await adapter.act({role:'textbox',name:'Search',action:'fill',value:'second'},signal)).verified,true);
  await context.pages()[0].evaluate(()=>{document.querySelector('button').textContent='Lookup';});await assert.rejects(adapter.act({role:'button',name:'Find',action:'click'},signal),/Target missing/);
  await adapter.act({role:'button',name:'Lookup',action:'click'},signal);assert.match((await adapter.observe({},signal)).text,/Results for second/);
  console.log('PASS: real Playwright MCP protocol, fresh semantic locators, page observation, changed input and stale-target rejection against a local fixture.');
 }finally{await client?.close();await connection?.close();await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
