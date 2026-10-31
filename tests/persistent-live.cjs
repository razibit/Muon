// Explicit acceptance against this Windows machine; isolated database and one owned disposable file.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const {randomUUID}=require('node:crypto');
const {Store}=require('../dist/worker/brain/store.cjs'),{Runtime}=require('../dist/worker/brain/runtime.cjs'),{Tools}=require('../dist/worker/brain/tools.cjs'),{MetaPlanner,metaTransport}=require('../dist/worker/brain/model.cjs');
const root=path.resolve(__dirname,'..'),data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-persistent-live-'));
for(const line of fs.existsSync(path.join(root,'.env'))?fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/):[]){const m=line.match(/^MODEL_API_KEY=(.*)$/);if(m&&!process.env.MODEL_API_KEY)process.env.MODEL_API_KEY=m[1];}
const bridge=spawn('python',['-u',path.join(root,'python/bridge.py')],{windowsHide:true,stdio:['pipe','pipe','pipe']});let seq=0,buffer='';const pending=new Map();
bridge.stdout.on('data',data=>{buffer+=data;let n;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);try{const msg=JSON.parse(line),p=pending.get(msg.id);if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(new Error(msg.error)):p.resolve(msg.result)}}catch{}}});bridge.stderr.on('data',()=>{});
const native=(op,args={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Native timeout: '+op));},30000);pending.set(id,{resolve,reject,timer});bridge.stdin.write(JSON.stringify({id,op,args})+'\n');});
let brain,ownedFile;const results=[];
(async()=>{try{
 if(!process.env.MODEL_API_KEY)throw new Error('No configured model key');
 const store=new Store(path.join(data,'brain.sqlite'));await store.ready;
 const tools=new Tools(root,data,store,native,async()=>{},()=>{});
 const modelCalls=[];const transport=metaTransport(store);const planner=new MetaPlanner(async(...args)=>{modelCalls.push(args[3]);return transport(...args);},store);
 brain=new Runtime(store,{search:async()=>store.call('procedures'),index:async()=>{},close:async()=>{}},planner,tools,()=>{});await brain.initialize();
 const run=async text=>{const start=Date.now(),callStart=modelCalls.length;const routed=await brain.message(text);await brain.wait();const task=brain.current;const events=task?await store.call('events',{taskId:task.id}):[];results.push({case:text.startsWith('Create')?'Desktop':text,status:routed.reply?'conversation':task?.status,elapsedMs:Date.now()-start,modelCalls:modelCalls.length-callStart,taskLinkedModelCalls:events.filter(e=>e.kind==='model.usage').length,phases:events.filter(e=>e.kind==='planning.phase').map(e=>e.content),error:task?.error,question:task?.question?.question});console.log(JSON.stringify(results.at(-1)));return task;};
 await run('hi');assert.equal((await brain.list()).length,0);
 const folders=await native('knownFolders');const desktop=folders.folders.Desktop.path;
 ownedFile=path.join(desktop,'muon-acceptance-'+randomUUID()+'.txt');assert.equal(fs.existsSync(ownedFile),false);
 const fileTask=await run(`Create a new empty text file named ${path.basename(ownedFile)} in my Desktop folder and verify it exists. Do not create or change any other files.`);assert.equal(fileTask.status,'completed',fileTask.error||fileTask.question?.question);assert.equal(fs.statSync(ownedFile).isFile(),true);assert.equal(fs.readFileSync(ownedFile,'utf8'),'');results.push({case:'Desktop independent filesystem verification',status:'passed',knownFolderApi:true});
 const variants=(await native('apps',{query:'WhatsApp'})).apps;assert.ok(variants.some(a=>/beta/i.test(a.name))&&variants.some(a=>!(/beta/i.test(a.name))));
 let task=await run('Open WhatsApp');assert.equal(task.status,'waiting');assert.equal(task.question.kind,'resource');let question=task.question;const beta=question.choices.find(c=>/beta/i.test(c.label));assert.ok(beta);await brain.answer(task.id,question.id,beta.value);await brain.wait();assert.equal(brain.current.status,'completed',brain.current.error||brain.current.question?.question);
 task=await run('Open WhatsApp, not WhatsApp Beta');assert.equal(task.status,'completed',task.error||task.question?.question);assert.ok(!/beta/i.test(task.resources.find(r=>r.kind==='application').value.name));
 task=await run('Open WhatsApp Beta');assert.equal(task.status,'completed',task.error||task.question?.question);assert.match(task.resources.find(r=>r.kind==='application').value.name,/beta/i);
 task=await run('Open WhatsApp');assert.equal(task.status,'completed',task.error||task.question?.question);assert.ok(!/beta/i.test(task.resources.find(r=>r.kind==='application').value.name));
 task=await run('Open WhatsApp');assert.equal(task.status,'completed');assert.equal(results.at(-1).modelCalls,0);
 await run('hi');task=await run('Open Chrome');if(task.status==='waiting'&&task.question.kind==='resource'){question=task.question;const chrome=question.choices.find(c=>/^(Google )?Chrome$/i.test(c.label));assert.ok(chrome,'Observed Chrome choice');await brain.answer(task.id,question.id,chrome.value);await brain.wait();task=brain.current;}assert.equal(task.status,'completed',task.error||task.question?.question);
 results.push({case:'greeting followed by command',status:'passed'});
 console.log('PASS: live model routing, redirected Desktop creation, app ambiguity/correction/override, greeting handoff and zero-model-call reuse.');
 }finally{
  fs.writeFileSync(path.join(data,'results.json'),JSON.stringify(results,null,2));console.log('Acceptance evidence: '+path.join(data,'results.json'));
  if(ownedFile&&fs.existsSync(ownedFile)&&path.basename(ownedFile).startsWith('muon-acceptance-')&&fs.readFileSync(ownedFile,'utf8')==='')fs.unlinkSync(ownedFile);
  await brain?.close();bridge.kill();for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('Test ended'));}
 }
})().catch(e=>{console.error(e.message);process.exitCode=1});
