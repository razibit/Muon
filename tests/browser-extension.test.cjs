// End-to-end test in a disposable Chromium profile and a local fixture only.
// It registers a uniquely named native host and removes that registration afterward.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {execFileSync,spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {chromium}=require('playwright');
const {BrowserAdapter}=require('../dist/worker/brain/browser.cjs');
const {MUON_EXTENSION_ID}=require('../dist/worker/brain/browser-bridge.cjs');

function availableChromium(){if(process.env.MUON_TEST_BROWSER_EXECUTABLE)return fs.existsSync(process.env.MUON_TEST_BROWSER_EXECUTABLE)?process.env.MUON_TEST_BROWSER_EXECUTABLE:null;const base=path.join(process.env.LOCALAPPDATA||'','ms-playwright');try{return fs.readdirSync(base).filter(n=>/^chromium-\d+$/.test(n)).sort((a,b)=>Number(b.slice(9))-Number(a.slice(9))).map(n=>path.join(base,n,'chrome-win64','chrome.exe')).find(fs.existsSync);}catch{return null;}}
async function waitFor(fn,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,100));}throw new Error('Timed out waiting for browser bridge');}

test('extension controls a background tab in an already-running disposable browser', {timeout:90000,skip:process.platform!=='win32'||!availableChromium()},async t=>{
 const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'muon-extension-')),data=path.join(tmp,'agent'),ext=path.join(tmp,'extension');
 const hostName='com.muon.test_'+randomBytes(6).toString('hex'),family=process.env.MUON_TEST_BROWSER_FAMILY==='edge'?'Microsoft\\Edge':'Google\\Chrome',key=`HKCU\\Software\\${family}\\NativeMessagingHosts\\${hostName}`;
 fs.cpSync(path.join(root,'browser-extension'),ext,{recursive:true});const service=path.join(ext,'service.js');fs.writeFileSync(service,fs.readFileSync(service,'utf8').replace("const HOST='com.muon.browser'",`const HOST='${hostName}'`));
 const host=path.join(tmp,'host.cmd'),manifest=path.join(tmp,'host.json');fs.writeFileSync(host,`@echo off\r\n"${process.execPath}" "${path.join(root,'dist','worker','brain','native-browser-host.cjs')}" "${data}" %*\r\n`);
 fs.writeFileSync(manifest,JSON.stringify({name:hostName,description:'Muon isolated test',path:host,type:'stdio',allowed_origins:[`chrome-extension://${MUON_EXTENSION_ID}/`]}));
 execFileSync('reg.exe',['ADD',key,'/ve','/t','REG_SZ','/d',manifest,'/f'],{stdio:'ignore',windowsHide:true});
 let relaunched;const adapter=new BrowserAdapter(data,{connectionTimeoutMs:15000,discover:async()=>[{channel:process.env.MUON_TEST_BROWSER_FAMILY==='edge'?'msedge':'chrome',profile:'Default',name:'Fixture',userDataDir:path.join(tmp,'profile'),running:false,debuggable:false,cdpEndpoint:null,available:true}],launch:async(_channel,profile)=>{assert.equal(profile,'Default');relaunched=spawn(availableChromium(),['--headless=new','--no-first-run',`--user-data-dir=${path.join(tmp,'profile')}`,`--disable-extensions-except=${ext}`,`--load-extension=${ext}`,`--profile-directory=${profile}`,'about:blank'],{stdio:'ignore',windowsHide:true});await new Promise((resolve,reject)=>{relaunched.once('spawn',resolve);relaunched.once('error',reject);});}});await adapter.initializeBridge();let context;
 const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html');if(req.url==='/work'){res.setHeader('set-cookie','muon_fixture=present; Path=/');res.end('<h1>Muon fixture</h1><label>Search <input aria-label="Search" onkeydown="if(event.key===\'Enter\')document.getElementById(\'key-result\').textContent=\'Enter received\'"></label><button onclick="document.getElementById(\'result\').textContent=document.querySelector(\'input\').value">Find</button><p id="result">Waiting</p><p id="key-result">No key</p>');}else res.end('<h1>Your other tab</h1>');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
 t.after(async()=>{await adapter.shutdown().catch(()=>{});await context?.close().catch(()=>{});if(relaunched&&relaunched.exitCode===null){relaunched.kill();await Promise.race([new Promise(r=>relaunched.once('exit',r)),new Promise(r=>setTimeout(r,3000))]);}await new Promise(r=>server.close(r));try{execFileSync('reg.exe',['DELETE',key,'/f'],{stdio:'ignore',windowsHide:true});}catch{}try{fs.rmSync(tmp,{recursive:true,force:true,maxRetries:8,retryDelay:250});}catch{}});
 context=await chromium.launchPersistentContext(path.join(tmp,'profile'),{executablePath:availableChromium(),headless:process.env.MUON_TEST_HEADED!=='1',ignoreDefaultArgs:['--disable-extensions'],args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`]});
 const work=await context.newPage();await work.goto(base+'/work');const user=await context.newPage();await user.goto(base+'/user');
 const popup=await context.newPage();await popup.goto(`chrome-extension://${MUON_EXTENSION_ID}/popup.html`);try{await waitFor(async()=>/Name and pair/.test(await popup.locator('#status').innerText()));}catch{throw new Error('Extension status: '+await popup.locator('#status').innerText());}
 await popup.locator('#label').fill('Fixture profile');await popup.locator('#pair').click();await waitFor(()=>adapter.bridge.list().some(p=>p.connected));const profile=adapter.bridge.list()[0];assert.equal(profile.label,'Fixture profile');
 await user.bringToFront();const signal=AbortSignal.timeout(45000);await adapter.connect('','chrome',signal,{mode:'existing',profileId:profile.id});
 const before=await adapter.tabs(signal);const activeBefore=before.tabs.find(x=>x.active)?.id;const match=await adapter.open(base+'/work',signal);assert.equal(match.reused,true);assert.match((await adapter.observe({},signal)).text,/Muon fixture/);
 assert.equal((await adapter.act({role:'textbox',name:'Search',action:'fill',value:'background query'},signal)).verified,true);
 await adapter.act({role:'textbox',name:'Search',action:'press',value:'Enter'},signal);assert.match((await adapter.observe({},signal)).text,/Enter received/);
 const clicked=await adapter.act({role:'button',name:'Find',action:'click'},signal);assert.equal(clicked.method,'synthetic');assert.match((await adapter.observe({},signal)).text,/background query/);
 assert.match((await adapter.run('return document.cookie;',signal)).value,/muon_fixture=present/);
 const created=await adapter.open(base+'/new',signal);assert.equal(created.reused,false);const after=await adapter.tabs(signal);assert.equal(after.tabs.find(x=>x.active)?.id,activeBefore);assert.equal(after.tabs.find(x=>x.id===created.tabId).active,false);
 await work.close();await assert.rejects(adapter.select(undefined,signal,match.tabId,profile.id),/closed/);
 const createdPage=context.pages().find(page=>page.url()===base+'/new');assert.ok(createdPage);await createdPage.close();await assert.rejects(adapter.observe({},signal),/no longer exists/);
 await adapter.close();assert.equal(await user.locator('h1').innerText(),'Your other tab');await adapter.connect('','chrome',signal,{mode:'existing',profileId:profile.id});await adapter.open(base+'/work',signal);
 const cancel=new AbortController();let stopped=false;adapter.onUserStop=()=>{stopped=true;cancel.abort();};const pending=adapter.run('await new Promise(resolve=>setTimeout(resolve,5000));return "late";',cancel.signal).catch(e=>e);await new Promise(r=>setTimeout(r,250));
 await popup.locator('#stop').click();await waitFor(()=>stopped);assert.match((await pending).message,/cancelled/);await assert.rejects(adapter.run('return 1;',signal),/stopped by the user/);assert.equal(await user.locator('h1').innerText(),'Your other tab');
 adapter.beginTask();await adapter.connect('','chrome',signal,{mode:'existing',profileId:profile.id});adapter.bridge.updateProfile(profile.id,'Fixture profile','Default');await context.close();context=null;await waitFor(()=>!adapter.bridge.has(profile.id));await assert.rejects(adapter.open(base+'/work',signal),/not connected/);
 await adapter.close();const reopened=await adapter.connect('',profile.channel,signal,{mode:'existing',profileId:profile.id});assert.equal(reopened.profile.id,profile.id);assert.ok(relaunched&&relaunched.exitCode===null);const openedAgain=await adapter.open(base+'/work',signal);assert.equal(openedAgain.reused,false);assert.match((await adapter.observe({},signal)).text,/Muon fixture/);await adapter.close();assert.equal(relaunched.exitCode,null);
});
