const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {browserExecutable,probeCdpEndpoint}=require('../dist/worker/brain/browser.cjs');
const {DevtoolsBrowser}=require('../dist/worker/brain/browser-devtools.cjs');

test('DevTools adapter controls a disposable browser and disconnect leaves it running',{timeout:90000,skip:process.platform!=='win32'||!browserExecutable('chrome')},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-devtools-'));
 const server=http.createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<title>DevTools fixture</title><label>Search <input aria-label="Search"></label><button onclick="document.getElementById(\'result\').textContent=document.querySelector(\'input\').value">Find</button><p id="result">Waiting</p>');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}/`;
 const chrome=spawn(browserExecutable('chrome'),['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${dir}`,'about:blank'],{stdio:'ignore',windowsHide:true});const debug=new DevtoolsBrowser();
 t.after(async()=>{await debug.close();chrome.kill();await Promise.race([new Promise(r=>chrome.once('exit',r)),new Promise(r=>setTimeout(r,3000))]);await new Promise(r=>server.close(r));try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:200});}catch{}});
 let endpoint='';for(let i=0;i<100;i++){try{const port=Number(fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]);endpoint=`http://127.0.0.1:${port}`;if(await probeCdpEndpoint(endpoint,500))break;}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(endpoint);
 const client=new DevtoolsBrowser(endpoint);t.after(()=>client.close());const signal=AbortSignal.timeout(60000);await client.connect('chrome',dir,signal);const opened=await client.open(url,signal);assert.equal(opened.reused,false);
 assert.match((await client.observe(signal)).text,/Waiting/);assert.equal((await client.act({role:'textbox',name:'Search',action:'fill',value:'background check'},signal)).verified,true);
 await client.act({role:'button',name:'Find',action:'click'},signal);assert.match((await client.observe(signal)).text,/background check/);
 await client.run('document.getElementById("result").textContent="script works";',signal);assert.match((await client.observe(signal)).text,/script works/);
 await client.close();assert.ok(await probeCdpEndpoint(endpoint,2000));
});
