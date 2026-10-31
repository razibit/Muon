// Opt-in interactive test. It opens only a disposable Chrome profile and local page.
// Enable debugging in the test window, then press Enter here and approve Chrome's dialog.
const {spawn}=require('node:child_process');const readline=require('node:readline');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');const assert=require('node:assert/strict');
const {BrowserAdapter,browserExecutable,probeCdpEndpoint}=require('../dist/worker/brain/browser.cjs');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'muon-approval-chrome-'));
const bridge=spawn('python',['-u',path.join(root,'python','bridge.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});let sequence=0,buffer='';const pending=new Map();bridge.stderr.on('data',()=>{});
bridge.stdout.on('data',chunk=>{buffer+=chunk;let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);try{const message=JSON.parse(line),p=pending.get(message.id);if(p){clearTimeout(p.timer);pending.delete(message.id);message.error?p.reject(new Error(message.error)):p.resolve(message.result);}}catch{}}});
const native=(op,args={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>reject(new Error('Native timeout: '+op)),20000);pending.set(id,{resolve,reject,timer});bridge.stdin.write(JSON.stringify({id,op,args})+'\n');});
const pause=()=>new Promise(resolve=>{const input=readline.createInterface({input:process.stdin});input.once('line',()=>{input.close();resolve();});});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));const exe=browserExecutable('chrome');
const page=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<title>Muon approval fixture</title><p>Approval fixture waiting</p><button onclick="document.querySelector(\'p\').textContent=\'Approval fixture passed\'">Run check</button>');});let chrome,adapter;
(async()=>{try{
 if(!exe)throw new Error('Chrome is not installed');await new Promise(resolve=>page.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${page.address().port}/`;
 chrome=spawn(exe,[`--user-data-dir=${temp}`,'--profile-directory=Default','--no-first-run','--no-default-browser-check','--disable-sync','--force-renderer-accessibility','--window-size=900,700','about:blank'],{windowsHide:false,stdio:'ignore'});
 const launch=async(_channel,profile,target,newWindow)=>new Promise((resolve,reject)=>{const child=spawn(exe,[`--user-data-dir=${temp}`,`--profile-directory=${profile}`,'--no-first-run','--disable-sync',...(newWindow?['--new-window']:[]),...(target?[target]:[])],{windowsHide:false,stdio:'ignore',detached:true});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
 const profile={channel:'chrome',profile:'Default',name:'Muon approval test',userDataDir:temp,running:true,debuggable:false,cdpEndpoint:null,available:true};
 const debugReady=async()=>{try{const port=Number(fs.readFileSync(path.join(temp,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]);return !!await probeCdpEndpoint(`http://127.0.0.1:${port}`,800);}catch{return false;}};
 adapter=new BrowserAdapter(temp,{discover:async()=>[profile],launch,native,debugReady,connectionTimeoutMs:25000});adapter.onProgress=()=>console.log('APPROVAL_REQUESTED');
 const selected=(await adapter.listProfiles())[0],signal=AbortSignal.timeout(240000);adapter.beginTask('approval-fixture');
 try{await adapter.openProfile(selected,url,signal);throw new Error('Expected browser setup to be required');}catch(e){if(e.code!=='BROWSER_DEBUG_SETUP')throw e;}
 console.log('SETUP_REQUIRED');await pause();
 const opened=await adapter.openProfile(selected,url,signal,'continue');assert.equal(adapter.sessionInfo.mode,'devtools','real browser approval must establish debugging; desktop fallback does not count');assert.equal(opened.verified,true);
 await adapter.act({role:'button',name:'Run check',action:'click'},signal);assert.match((await adapter.observe({},signal)).text,/Approval fixture passed/);
 await adapter.finishTask('completed');adapter.beginTask('approval-reuse');await adapter.openProfile(selected,url,signal);assert.equal(adapter.sessionInfo.mode,'devtools');
 console.log('PASS: Chrome browser-approved debugging, verified profile challenge, local action, and session reuse.');
 }catch(e){console.error(e.stack||e);process.exitCode=1;}finally{await adapter?.shutdown().catch(()=>{});bridge.kill();if(chrome){chrome.kill();await Promise.race([new Promise(r=>chrome.once('exit',r)),delay(3000)]);}await new Promise(r=>page.close(r));try{const target=fs.realpathSync(temp),base=fs.realpathSync(os.tmpdir());if(path.dirname(target).toLowerCase()===base.toLowerCase()&&path.basename(target).startsWith('muon-approval-chrome-'))fs.rmSync(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{}}
})();
