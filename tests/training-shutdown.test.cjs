const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {stopNativeBridge}=require('../dist/worker/brain/process.cjs');
const root=path.resolve(__dirname,'..');

function request(pipe,op,args={}){return new Promise((resolve,reject)=>{const socket=net.createConnection(pipe);let data='';const timer=setTimeout(()=>socket.destroy(new Error('trainer timeout')),15000);socket.setEncoding('utf8');socket.on('connect',()=>socket.write(JSON.stringify({id:1,op,args})+'\n'));socket.on('data',chunk=>{data+=chunk;const end=data.indexOf('\n');if(end<0)return;clearTimeout(timer);const reply=JSON.parse(data.slice(0,end));socket.end();reply.error?reject(new Error(reply.error)):resolve(reply.result);});socket.on('error',error=>{clearTimeout(timer);reject(error);});});}
async function waitFor(fn,ms=20000){const end=Date.now()+ms;let error;while(Date.now()<end){try{const value=await fn();if(value)return value;}catch(e){error=e;}await new Promise(resolve=>setTimeout(resolve,150));}throw error||new Error('timeout');}

test('stopping the Windows helper preserves an application it launched', {timeout:15000,skip:process.platform!=='win32'},async t=>{
 const code="import subprocess,sys,time\napp=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)'],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_BREAKAWAY_FROM_JOB|subprocess.DETACHED_PROCESS)\nprint(app.pid,flush=True)\ntime.sleep(60)";
 const helper=spawn('python',['-u','-c',code],{stdio:['ignore','pipe','pipe'],windowsHide:true});let appPid;
 t.after(()=>{if(helper.exitCode===null)helper.kill();if(appPid)try{process.kill(appPid);}catch{}});
 const line=await new Promise((resolve,reject)=>{let err='';helper.stderr.on('data',chunk=>{err+=chunk.toString();});helper.stdout.once('data',chunk=>resolve(chunk.toString().trim()));helper.once('error',reject);helper.once('exit',code=>{if(!appPid)reject(new Error('Helper exited '+code+': '+err));});});
 appPid=Number(line);assert.ok(Number.isSafeInteger(appPid)&&appPid>0);assert.doesNotThrow(()=>process.kill(appPid,0));await stopNativeBridge(helper);
 assert.doesNotThrow(()=>process.kill(appPid,0));
});

test('training shutdown flushes the single worker before restart', {timeout:90000,skip:process.platform!=='win32'},async t=>{
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-shutdown-test-'));const pipe=`\\\\.\\pipe\\muon-shutdown-${randomUUID()}`;let child;
 t.after(()=>{if(child&&child.exitCode===null)child.kill();if(path.dirname(profile)===os.tmpdir())fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
 for(let iteration=0;iteration<3;iteration++){
  child=spawn(require('electron'),[root],{cwd:root,env:{...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_HEADLESS:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1',MUON_TRAINER_PIPE:pipe},stdio:'ignore',windowsHide:true});
  await waitFor(()=>request(pipe,'trainingState'));
  const task=await request(pipe,'trainingSubmit',{lessonId:'lesson-01',environment:'fixture',criteria:['result'],text:`fixture attempt ${iteration}`});
  await waitFor(async()=>{const result=await request(pipe,'getTask',{taskId:task.id});return result.task.status==='evaluating';});
  const exited=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Electron did not exit')),30000);child.once('exit',()=>{clearTimeout(timer);resolve();});if(child.exitCode!==null){clearTimeout(timer);resolve();}});await request(pipe,'trainingQuit');await exited;
  const db=new DatabaseSync(path.join(profile,'runtime','brain.sqlite'),{readOnly:true});assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.ok(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n>=iteration+1);db.close();child=null;
 }
});
