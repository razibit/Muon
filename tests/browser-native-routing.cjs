// Opt-in, visible-window integration against a temporary Chrome profile and local page.
// This uses a disposable debugging endpoint, not Chrome's real approval flow.
const {spawn}=require('node:child_process');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');const assert=require('node:assert/strict');
const {BrowserAdapter,browserExecutable,probeCdpEndpoint}=require('../dist/worker/brain/browser.cjs');
const {DevtoolsBrowser}=require('../dist/worker/brain/browser-devtools.cjs');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'muon-visible-browser-'));
const bridge=spawn('python',['-u',path.join(root,'python','bridge.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
let sequence=0,buffer='';const requests=new Map();bridge.stderr.on('data',()=>{});
bridge.stdout.on('data',chunk=>{buffer+=chunk;let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);try{const message=JSON.parse(line),request=requests.get(message.id);if(request){clearTimeout(request.timer);requests.delete(message.id);message.error?request.reject(new Error(message.error)):request.resolve(message.result);}}catch{}}});
const native=(op,args={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{requests.delete(id);reject(new Error('Native operation timed out: '+op));},30000);requests.set(id,{resolve,reject,timer});bridge.stdin.write(JSON.stringify({id,op,args})+'\n');});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,ms=15000){const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch{}await delay(150);}throw new Error('Timed out waiting for controlled browser fixture');}
const exe=browserExecutable('chrome');if(!exe)throw new Error('Chrome is not installed');
const html=`<!doctype html><title>Muon local fixture</title><label>Search <input aria-label="Search"></label><button onclick="document.getElementById('result').textContent='button passed'">Apply</button><p id="result">Waiting</p><canvas aria-label="Fixture canvas" role="img" width="380" height="180" style="border:2px solid black;display:block" onpointerdown="this.dataset.drawing='yes'" onpointermove="if(this.dataset.drawing){this.getContext('2d').fillRect(event.offsetX,event.offsetY,5,5);document.getElementById('result').textContent='canvas passed'}" onpointerup="delete this.dataset.drawing"></canvas>`;
const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});let chrome,adapter,endpoint='';
(async()=>{try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}/`;
 chrome=spawn(exe,[`--user-data-dir=${temp}`,'--profile-directory=Default','--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--disable-sync','--force-renderer-accessibility','--window-size=900,700','about:blank'],{windowsHide:false,stdio:'ignore'});
 endpoint=await waitFor(async()=>{let port;try{port=Number(fs.readFileSync(path.join(temp,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]);}catch{return null;}const target=`http://127.0.0.1:${port}`;return await probeCdpEndpoint(target,700).then(()=>target,()=>null);},25000);
 const profile={channel:'chrome',profile:'Default',name:'Disposable',userDataDir:temp,running:true,debuggable:true,cdpEndpoint:endpoint,available:true};
 const launch=async(_channel,directory,target,newWindow)=>new Promise((resolve,reject)=>{const child=spawn(exe,[`--user-data-dir=${temp}`,`--profile-directory=${directory}`,'--no-first-run','--disable-sync',...(newWindow?['--new-window']:[]),...(target?[target]:[])],{windowsHide:false,stdio:'ignore',detached:true});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
 adapter=new BrowserAdapter(temp,{discover:async()=>[profile],launch,native,debugReady:async()=>true,createDebug:()=>new DevtoolsBrowser(endpoint),connectionTimeoutMs:20000});
 adapter.onDesktopActivity=async()=>native('watch',{enabled:true});const selected=(await adapter.listProfiles())[0],signal=AbortSignal.timeout(90000);adapter.beginTask('local-fixture');
 const opened=await adapter.openProfile(selected,url,signal);assert.equal(opened.verified,true);assert.equal(adapter.sessionInfo.mode,'devtools');
 await adapter.act({role:'textbox',name:'Search',action:'fill',value:'local check'},signal);await adapter.act({role:'button',name:'Apply',action:'click'},signal);
 assert.match((await adapter.observe({},signal)).text,/button passed/);await adapter.run('document.getElementById("result").textContent="script passed";',signal);assert.match((await adapter.observe({},signal)).text,/script passed/);
 await adapter.finishTask('completed');assert.equal(adapter.connected,true);
 adapter.beginTask('visible-fixture');const visible=await adapter.openProfile(selected,url,signal,'desktop');assert.equal(visible.mode,'desktop');
 await waitFor(async()=>{const view=await adapter.observe({},signal);return view.text.includes('Apply')?view:null;},20000);
 await adapter.act({role:'button',name:'Apply',action:'click'},signal);await waitFor(async()=>((await adapter.observe({},signal)).text.includes('button passed')));
 const target=adapter.sessionInfo;assert.equal(target.mode,'desktop');const tab=(await adapter.tabs(signal)).tabs[0];const view=await native('inspect',{handle:tab.id});const canvas=view.controls.find(c=>c.name==='Fixture canvas');assert.ok(canvas,'canvas must be exposed through Windows accessibility');
 await native('focus',{handle:tab.id});await delay(300);const capture=await native('capture',{handle:tab.id});const b=canvas.bounds,origin=capture.bounds;
 const normalize=(x,y)=>({x:1000*(x-origin[0])/(origin[2]-origin[0]-1),y:1000*(y-origin[1])/(origin[3]-origin[1]-1)});
 const points=Array.from({length:12},(_,i)=>normalize(b[0]+30+i*12,b[1]+50+Math.sin(i/2)*10));await native('input',{captureId:capture.captureId,action:'stroke',points});
 await waitFor(async()=>((await adapter.observe({},signal)).text.includes('canvas passed')));
 await adapter.close();assert.ok(await probeCdpEndpoint(endpoint,2000),'disconnect keeps the disposable browser running');
 console.log('PASS: disposable Chrome profile identity challenge, background page actions and scripts, visible UIA fallback, controlled canvas stroke, and browser survival.');
 console.log('LIMIT: this used a disposable debugging port; it did not test Chrome approval or any signed-in profile.');
 }catch(e){console.error(e.stack||e);process.exitCode=1;}finally{
  await adapter?.shutdown().catch(()=>{});await native('watch',{enabled:false}).catch(()=>{});bridge.kill();if(chrome){chrome.kill();await Promise.race([new Promise(r=>chrome.once('exit',r)),delay(3000)]);}await new Promise(r=>server.close(r));
  try{const target=fs.realpathSync(temp),base=fs.realpathSync(os.tmpdir());if(path.dirname(target).toLowerCase()===base.toLowerCase()&&path.basename(target).startsWith('muon-visible-browser-'))fs.rmSync(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{}
 }
})();
