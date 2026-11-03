import {synthesizeTts,TtsProvider} from './tts';
import {spawn,ChildProcessWithoutNullStreams} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {parseEndPhrase} from './voice';
import {Store} from './brain/store';
import {Retriever} from './brain/retrieval';
import {MetaPlanner,metaTransport,Planner} from './brain/model';
import {Runtime} from './brain/runtime';
import {Tools} from './brain/tools';
import {installBrowserHost} from './brain/browser-bridge';
import {trainingBrowserTabs,resolveTrainingCanvaTab} from './brain/training-browser';
import {canvaSelectionGeometry,canvaZoom,reviewedPracticeBaseline} from './brain/training-evaluate';
import {validateGraph,parseQuestionAnswer} from './brain/graph';
import type {Question} from './brain/graph';
import {spokenQuestion,spokenResult,splitSpeech} from './speech';
import {killTree,stopNativeBridge} from './brain/process';
const root=process.env.AGENT_ROOT||process.cwd(),dataDir=process.env.AGENT_DATA||path.join(root,'user-data');
fs.mkdirSync(dataDir,{recursive:true});
if(process.env.AGENT_TEST!=='1')try{for(const line of fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/)){const m=line.match(/^([A-Z_]+)=(.*)$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2];}}catch{}
const emit=(event:string,data:any)=>process.send?.({event,data});
let store:Store,brain:Runtime,tools:Tools;
let brainClosing:Promise<void>|null=null;
function closeBrain(){if(!brainClosing)brainClosing=brain.close();return brainClosing;}
let native:ChildProcessWithoutNullStreams|null=null,nativeBuffer='',takeover:(()=>void)|null=null;
const nativePending=new Map<string,{resolve:(x:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
let voice:WebSocket|null=null,speaking=false,voiceProcessing=false,voiceRequested=false,voiceEpoch=0;
let wakeProcess:ChildProcessWithoutNullStreams|null=null,audioHostReady=false;
let selectedProvider:TtsProvider|null=null;
let turnTimer:NodeJS.Timeout|null=null,turnText='',voicePauseMs=900,endPhrases=['go ahead','go','yeah','do something'],selectedVoice='';
const voiceCompletedTurns=new Set<string>();
const playbackPending=new Map<string,{resolve:()=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
type SpeechJob={text:string;questionId?:string;provider?:TtsProvider;cancelled:boolean;controller:AbortController;resolve:()=>void;reject:(error:Error)=>void};
const speechQueue:SpeechJob[]=[];
let activeSpeech:SpeechJob|null=null,speechDraining=false,suppressQuestionReply:string|null=null;
const spokenQuestions=new Set<string>(),speechIdleWaiters=new Set<()=>void>(),audioReadyWaiters=new Set<()=>void>();
let generation=0;
function nativeEnvironment(){const env:Record<string,string>={PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'};for(const key of ['PATH','SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)'])if(process.env[key])env[key]=process.env[key]!;return env;}
function record(kind:string,content:any){void store?.call('event',{kind,data:content}).catch(()=>{});}
function spawnNative(){
 const p=spawn('python',['-u',path.join(root,'python','bridge.py')],{cwd:root,windowsHide:true,env:nativeEnvironment()});native=p;nativeBuffer='';
 const failed=()=>{if(native&&native!==p)return;if(native===p)native=null;for(const req of nativePending.values()){clearTimeout(req.timer);req.reject(new Error('Windows helper stopped'));}nativePending.clear();};
 p.on('error',failed);p.on('exit',failed);p.stderr.on('data',()=>{});p.stdin.on('error',()=>{});
 p.stdout.on('data',chunk=>{if(native!==p)return;nativeBuffer+=chunk.toString();let n;while((n=nativeBuffer.indexOf('\n'))>=0){const line=nativeBuffer.slice(0,n);nativeBuffer=nativeBuffer.slice(n+1);try{const m=JSON.parse(line);if(m.id){const req=nativePending.get(m.id);if(req){clearTimeout(req.timer);nativePending.delete(m.id);m.error?req.reject(new Error(m.error)):req.resolve(m.result);}}else if(m.event==='user_input'&&m.data.source==='physical')takeover?.();}catch{}}});
}
function nativeCall(op:string,args:any={},timeout=20000):Promise<any>{if(!native)spawnNative();const id=randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{nativePending.delete(id);void cancelNative();reject(new Error('Windows helper timed out'));},timeout);nativePending.set(id,{resolve,reject,timer});native!.stdin.write(JSON.stringify({id,op,args})+'\n');});}
async function cancelNative(){const p=native;native=null;for(const req of nativePending.values()){clearTimeout(req.timer);req.reject(new Error('Windows helper cancelled'));}nativePending.clear();if(p)await stopNativeBridge(p);if(process.platform==='win32')await new Promise<void>(resolve=>{const release=spawn('python',['-c','import ctypes; ctypes.windll.user32.mouse_event(4,0,0,0,0)'],{windowsHide:true,stdio:'ignore',env:nativeEnvironment()});release.on('exit',()=>resolve());release.on('error',()=>resolve());});}
function startWake(sensitivity:string){
 if(wakeProcess)stopWake();const model=process.env.MUON_WAKE_MODEL||path.join(root,'models','vosk-model-small-en-us-0.15');let wakeBuffer='';
 const proc=spawn('python',['-u',path.join(root,'python','wake.py'),model,sensitivity],{cwd:root,windowsHide:true});wakeProcess=proc;
 proc.stdout.on('data',chunk=>{if(wakeProcess!==proc)return;wakeBuffer+=chunk.toString();let i;while((i=wakeBuffer.indexOf('\n'))>=0){const line=wakeBuffer.slice(0,i);wakeBuffer=wakeBuffer.slice(i+1);try{const event=JSON.parse(line);if(event.event==='ready')emit('wakeReady',true);else if(event.event==='wake')emit('wakeDetected',true);else if(event.event==='error')emit('wakeError',String(event.message||'Wake detector unavailable'));}catch{}}});
 proc.stderr.on('data',()=>{});proc.on('error',()=>{if(wakeProcess!==proc)return;wakeProcess=null;emit('wakeError','Local wake detector could not start.');});proc.on('exit',code=>{if(wakeProcess!==proc)return;wakeProcess=null;if(code!==0)emit('wakeError','Local wake detector stopped.');});return {starting:true};
}
function stopWake(){const proc=wakeProcess;wakeProcess=null;if(proc){proc.stdin.end();setTimeout(()=>{if(proc.exitCode===null)proc.kill();},1000).unref();}}
function clearVoiceTurn(){if(turnTimer)clearTimeout(turnTimer);turnTimer=null;turnText='';voiceCompletedTurns.clear();}

let shell:ChildProcessWithoutNullStreams|null=null,shellBuffer='',shellStarting:Promise<ChildProcessWithoutNullStreams>|null=null;
const shellPending=new Map<string,{resolve:(x:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
let shellQueue=Promise.resolve<any>(null);
function powerShellCandidates(){
 const fallback=process.env.MUON_WINDOWS_POWERSHELL_PATH||path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const preferred=process.env.MUON_PWSH_PATH||'pwsh.exe';
 return [...new Set([preferred,fallback])];
}
function failShell(proc:ChildProcessWithoutNullStreams,error:Error){
 if(shell&&shell!==proc)return;shell=null;
 for(const p of shellPending.values()){clearTimeout(p.timer);p.reject(error);}shellPending.clear();
}
function spawnShell():Promise<ChildProcessWithoutNullStreams>{
 if(shell&&!shell.killed&&shell.exitCode===null)return Promise.resolve(shell);if(shellStarting)return shellStarting;
 const script=fs.readFileSync(path.join(root,'python','command-worker.ps1'),'utf8'),candidates=powerShellCandidates();
 const attempt=(index:number):Promise<ChildProcessWithoutNullStreams>=>new Promise((resolve,reject)=>{
  const executable=candidates[index];let started=false,finished=false;
  const proc=spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{cwd:root,windowsHide:true});
  const fail=(error:Error)=>{if(finished)return;finished=true;if(shell===proc)shell=null;
   if(!started&&(error as NodeJS.ErrnoException).code==='ENOENT'&&index+1<candidates.length){attempt(index+1).then(resolve,reject);return;}
   if(!started&&(error as NodeJS.ErrnoException).code==='ENOENT')reject(new Error('PowerShell is unavailable. Install PowerShell or Windows PowerShell to run local commands.'));
   else {failShell(proc,new Error('Command worker stopped unexpectedly.'));reject(error);}
  };
  proc.once('spawn',()=>{if(finished)return;started=true;shell=proc;shellBuffer='';
   proc.stdout.on('data',chunk=>{shellBuffer+=chunk.toString();let n;while((n=shellBuffer.indexOf('\n'))>=0){const line=shellBuffer.slice(0,n);shellBuffer=shellBuffer.slice(n+1);try{const msg=JSON.parse(line),p=shellPending.get(msg.id);if(p){clearTimeout(p.timer);shellPending.delete(msg.id);p.resolve(msg);}}catch{}}});
   proc.stderr.on('data',()=>{});proc.stdin.on('error',error=>fail(error));
   proc.on('error',error=>fail(error));proc.on('exit',code=>{if(shell===proc)shell=null;failShell(proc,new Error(`Command worker stopped${code===null?'':` (code ${code})`}.`));});resolve(proc);
  });
  proc.once('error',fail);
 });
 shellStarting=attempt(0).finally(()=>{shellStarting=null;});return shellStarting;
}
async function commandRun(command:string,directory:string){
 if(!command||/https?:|\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|net\.webclient)\b/i.test(command))return Promise.reject(new Error('Only local commands are supported. Website access must use the browser UI.'));
 const job=async()=>{const child=await spawnShell();return new Promise((resolve,reject)=>{const id=randomUUID();const timer=setTimeout(()=>{shellPending.delete(id);child.kill();reject(new Error('Command timed out; worker restarted.'));},20000);shellPending.set(id,{resolve,reject,timer});try{child.stdin.write(JSON.stringify({id,command,directory})+'\n',error=>{if(error){const pending=shellPending.get(id);if(pending){clearTimeout(pending.timer);shellPending.delete(id);pending.reject(new Error('Command worker stopped unexpectedly.'));}}});}catch(error:any){clearTimeout(timer);shellPending.delete(id);reject(new Error(error?.message||'Command worker stopped unexpectedly.'));}});};
 const result=shellQueue.then(job,job);shellQueue=result.catch(()=>null);return result;
}
async function playWav(wav:string){
 const id=randomUUID();await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{playbackPending.delete(id);reject(new Error('Audio playback timed out'));},60000);playbackPending.set(id,{resolve,reject,timer});emit('voicePlayback',{id,wav});});
}
function waitForAudio(signal:AbortSignal):Promise<void>{
 if(audioHostReady)return Promise.resolve();
 return new Promise((resolve,reject)=>{
  const finish=(error?:Error)=>{clearTimeout(timer);audioReadyWaiters.delete(ready);signal.removeEventListener('abort',abort);error?reject(error):resolve();};
  const ready=()=>finish(),abort=()=>finish(new Error('Speech cancelled.'));
  const timer=setTimeout(()=>finish(new Error('Audio output is not ready.')),15000);
  audioReadyWaiters.add(ready);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();else if(audioHostReady)ready();
 });
}
function cancelSpeechJob(job:SpeechJob){
 if(job.cancelled)return;job.cancelled=true;job.controller.abort();
 if(job.questionId)spokenQuestions.delete(job.questionId);
 if(activeSpeech===job){emit('voiceCancelPlayback',true);for(const p of playbackPending.values()){clearTimeout(p.timer);p.reject(new Error('Playback cancelled'));}playbackPending.clear();}
}
function cancelQuestionSpeech(questionId?:string){
 if(activeSpeech?.questionId&&(!questionId||activeSpeech.questionId===questionId))cancelSpeechJob(activeSpeech);
 for(const job of speechQueue)if(job.questionId&&(!questionId||job.questionId===questionId))cancelSpeechJob(job);
}
function cancelAllSpeech(){if(activeSpeech)cancelSpeechJob(activeSpeech);for(const job of speechQueue)cancelSpeechJob(job);}
async function speakJob(job:SpeechJob){
 await waitForAudio(job.controller.signal);if(job.cancelled)return;
 const provider=job.provider||selectedProvider,voiceId=selectedVoice;
 speaking=true;emit('voiceSpeaking',true);
 try{
  for(const text of splitSpeech(job.text)){
   if(job.cancelled)return;if(!text.trim())continue;
   let wav:string;
   if(provider){const timer=setTimeout(()=>job.controller.abort(),240000);try{wav=await synthesizeTts(provider,text,job.controller.signal);}finally{clearTimeout(timer);}}
   else {if(voiceId.startsWith('tts:'))throw new Error('Selected TTS provider is unavailable.');wav=(await nativeCall('synthesize',{text,voiceId},60000)).wav;}
   if(job.cancelled)return;await playWav(wav);
  }
 }finally{speaking=voiceProcessing;emit('voiceSpeaking',false);}
}
async function drainSpeech(){
 if(speechDraining)return;speechDraining=true;
 try{while(speechQueue.length){const job=speechQueue.shift()!;activeSpeech=job;try{if(!job.cancelled)await speakJob(job);job.resolve();}catch(error:any){if(job.cancelled)job.resolve();else job.reject(error instanceof Error?error:new Error(String(error)));}finally{activeSpeech=null;}}}
 finally{speechDraining=false;for(const resolve of speechIdleWaiters)resolve();speechIdleWaiters.clear();}
}
function queueSpeech(text:string,options:{questionId?:string;provider?:TtsProvider}={}):Promise<void>{
 if(!text.trim())return Promise.resolve();
 return new Promise((resolve,reject)=>{speechQueue.push({text,...options,cancelled:false,controller:new AbortController(),resolve,reject});void drainSpeech();});
}
function speechIdle():Promise<void>{if(!speechDraining&&!speechQueue.length)return Promise.resolve();return new Promise(resolve=>speechIdleWaiters.add(resolve));}
function announce(text:string,questionId?:string){void queueSpeech(text,{questionId}).catch(error=>emit('warning',`Speech output failed: ${error.message}`));}
function runtimeEvent(event:string,data:any){
 emit(event,data);
 if(event==='question'){
  if(!data){cancelQuestionSpeech();suppressQuestionReply=null;return;}
  const question=data as Question;cancelQuestionSpeechExcept(question.id);suppressQuestionReply=question.question;
  queueMicrotask(()=>{if(suppressQuestionReply===question.question)suppressQuestionReply=null;});
  if(!spokenQuestions.has(question.id)){spokenQuestions.add(question.id);announce(spokenQuestion(question),question.id);}
 }else if(event==='reply'){
  if(suppressQuestionReply!==null&&String(data)===suppressQuestionReply){suppressQuestionReply=null;return;}
  suppressQuestionReply=null;const task=brain?.current;const message=String(data||'');
  announce(task?.status==='completed'&&task.result?spokenResult(message,task.result.values):message);
 }
}
function cancelQuestionSpeechExcept(questionId:string){
 if(activeSpeech?.questionId&&activeSpeech.questionId!==questionId)cancelSpeechJob(activeSpeech);
 for(const job of speechQueue)if(job.questionId&&job.questionId!==questionId)cancelSpeechJob(job);
}
function startVoice(){
 if(voice)throw new Error('Voice is already active.');if(!process.env.MODEL_API_KEY)throw new Error('Meta API key not configured.');
 cancelAllSpeech();
 speaking=false;emit('voiceSpeaking',false);
 const endpoint=process.env.AGENT_TEST==='1'&&process.env.AGENT_TEST_VOICE_URL?process.env.AGENT_TEST_VOICE_URL:'wss://api.meta.ai/v1/asr/realtime';
 const ws=new WebSocket(endpoint,{handshakeTimeout:20000});voice=ws;voiceRequested=true;clearVoiceTurn();const epoch=++voiceEpoch;const activeTurns=new Set<string>(),turnOrder=new Map<string,number>(),completed=new Map<string,string>();let nextOrder=0;let turnQuestion:{taskId:string;id:string}|null|undefined;let speechEndAt=0,transcriptAt=0;
 const captureQuestion=()=>{const q=brain.current?.status==='waiting'?brain.current.question:null;return q?{taskId:q.taskId,id:q.id}:null;};
 const sessionQuestion=captureQuestion();
 const commit=()=>{if(turnTimer)clearTimeout(turnTimer);turnTimer=null;const text=turnText.trim();if(!text||!voiceRequested||epoch!==voiceEpoch)return;if(speaking){turnTimer=setTimeout(commit,100);return;}turnText='';completed.clear();activeTurns.clear();turnOrder.clear();
   const questionAtStart=turnQuestion===undefined?captureQuestion():turnQuestion;turnQuestion=undefined;voiceProcessing=true;speaking=true;emit('voiceProcessing',true);emit('utterance',text);
   const voiceTiming={speechEndAt,transcriptAt,commitAt:Date.now()};speechEndAt=0;transcriptAt=0;
   dispatchTracked('chat',{text,responseEpoch:epoch,questionAtStart,voiceTiming}).catch(err=>{if(epoch!==voiceEpoch)return;const q=brain.current?.status==='waiting'?brain.current.question:null;if(questionAtStart&&q?.id===questionAtStart.id&&q.taskId===questionAtStart.taskId){emit('questionError',{taskId:q.taskId,questionId:q.id,message:err.message});announce(err.message,q.id);}else{emit('warning',err.message);announce(err.message);}}).finally(async()=>{if(epoch!==voiceEpoch)return;await speechIdle();if(epoch!==voiceEpoch)return;voiceProcessing=false;speaking=!!activeSpeech;emit('voiceProcessing',false);emit('voiceTurnComplete',true);});
 };
 ws.on('open',()=>{ws.send(JSON.stringify({authorization:{accessToken:`Bearer ${process.env.MODEL_API_KEY}`},audioEncoding:'PCM_24KHZ',model:'muse-voice-transcribe-1.0',mode:'ENDPOINTING'}));});
 ws.on('message',data=>{try{if(epoch!==voiceEpoch)return;const e=JSON.parse(data.toString());
  if(e.sessionId)emit('voice','listening');
  if(e.type==='speechStart'){speechEndAt=0;transcriptAt=0;if(turnQuestion===undefined)turnQuestion=captureQuestion();const turn=String(e.turnId??'');if(turn){activeTurns.add(turn);if(!turnOrder.has(turn))turnOrder.set(turn,nextOrder++);}if(turnTimer){clearTimeout(turnTimer);turnTimer=null;}}
  if(e.type==='speechEnd'){speechEndAt=Date.now();activeTurns.delete(String(e.turnId??''));if(!activeTurns.size&&turnText&&!turnTimer&&!speaking)turnTimer=setTimeout(commit,voicePauseMs);}
  if(e.type==='transcript')emit('transcript',{text:e.transcript,final:e.final});
  if(e.type==='speechComplete'&&e.transcript&&voiceRequested){transcriptAt=Date.now();if(turnQuestion===undefined)turnQuestion=sessionQuestion;const turn=String(e.turnId??'');if(turn&&voiceCompletedTurns.has(turn))return;if(turn)voiceCompletedTurns.add(turn);if(!turnOrder.has(turn))turnOrder.set(turn,nextOrder++);completed.set(turn,String(e.transcript));let text='',shouldCommit=false;for(const [id,segment] of [...completed.entries()].sort((a,b)=>(turnOrder.get(a[0])??0)-(turnOrder.get(b[0])??0))){const parsed=parseEndPhrase(text,segment,endPhrases);text=parsed.text;shouldCommit=shouldCommit||parsed.commit;}turnText=text;if(turnTimer){clearTimeout(turnTimer);turnTimer=null;}if(!activeTurns.size&&turnText){if(shouldCommit)commit();else turnTimer=setTimeout(commit,voicePauseMs);}}
  if(e.type==='error')emit('warning',`Voice service error: ${String(e.message||'unknown')}`);
 }catch{}});
 ws.on('error',()=>{if(epoch===voiceEpoch)emit('warning','Voice connection failed.');});
 ws.on('close',()=>{if(voice===ws)voice=null;if(epoch===voiceEpoch){clearVoiceTurn();emit('voice','stopped');}});return {starting:true};
}


async function chat(text:string,responseEpoch?:number,questionAtStart?:{taskId:string;id:string}|null,voiceTiming?:{speechEndAt:number;transcriptAt:number;commitAt:number}){
 const startGeneration=generation;
 const current=brain.current?.status==='waiting'?brain.current.question:null;
 const browser=await store.call('config',{key:'browser'});if(startGeneration!==generation)return 'Cancelled.';const routed=await brain.message(text,{browser},responseEpoch!==undefined?questionAtStart:undefined);if(routed.reply)return routed.reply;const routedTask=routed.task;if(voiceTiming&&routedTask){const {speechEndAt,transcriptAt,commitAt}=voiceTiming;await store.call('event',{taskId:routedTask.id,kind:'voice.timing',data:{transcriptionAfterEndMs:speechEndAt&&transcriptAt>=speechEndAt?transcriptAt-speechEndAt:null,pauseAfterTranscriptMs:transcriptAt?Math.max(0,commitAt-transcriptAt):null,speechEndToTaskMs:speechEndAt?Math.max(0,Date.now()-speechEndAt):null}});}
 if(responseEpoch===undefined)await brain.wait();const task=brain.current;const reply=task?.result?.summary||task?.question?.question||task?.error||'Task started.';
 if(responseEpoch!==undefined&&responseEpoch===voiceEpoch)await speechIdle();return reply;
}
let stopPromise:Promise<any>|null=null;
async function stopActiveWork(){
 if(stopPromise)return stopPromise;
 stopPromise=(async()=>{voiceRequested=false;voiceEpoch++;voiceProcessing=false;cancelAllSpeech();clearVoiceTurn();speaking=false;stopWake();emit('voiceSpeaking',false);emit('voiceProcessing',false);emit('voiceCancelPlayback',true);
 for(const p of playbackPending.values()){clearTimeout(p.timer);p.reject(new Error('Playback cancelled'));}playbackPending.clear();if(voice){voice.terminate();voice=null;}
 generation++;if(shell)await killTree(shell);await brain.cancel();emit('status',{text:'Ready'});return {stopped:true};})().finally(()=>{stopPromise=null;});return stopPromise;
}
async function dispatchTracked(op:string,a:any={}){if(op==='stop')return stopActiveWork();if(stopPromise)await stopPromise;return dispatch(op,a);}
async function dispatch(op:string,a:any={}){switch(op){
 case 'state':return {tasks:await brain.list(),currentTask:brain.current,configured:!!process.env.MODEL_API_KEY,browser:tools.browser.connected,browserConfig:await store.call('config',{key:'browser'}),memory:await store.call('memory')};
 case 'submitTask':{const startGeneration=generation,browser=await store.call('config',{key:'browser'});if(startGeneration!==generation)throw new Error('Task cancelled before execution');return (await brain.message(String(a.text||''),{browser,...a.context})).task||null;}
 case 'trainingState':{const task=brain.current;return {configured:!!process.env.MODEL_API_KEY,browser:tools.browser.connected,currentTask:task?{id:task.id,status:task.status,request:task.request,training:task.context.training||null}:null};}
 case 'trainingHealth':return {...await store.call<any>('integrity'),dataDirectory:dataDir};
 case 'trainingSubmit':{
  const text=String(a.text||'').trim(),lessonId=String(a.lessonId||'');
  if(!text||text.length>10000||!/^lesson-(0[1-9]|10)$/.test(lessonId)||!Array.isArray(a.criteria)||!a.criteria.length||a.criteria.length>30||a.criteria.some((v:any)=>typeof v!=='string'||!v.trim()||v.length>120)||new Set(a.criteria).size!==a.criteria.length||!['live','fixture'].includes(a.environment))throw new Error('Training requires a lesson, task, environment, and distinct frozen criteria');
  let trainingDocument:string|undefined,trainingFolder:string|undefined,fileCriteria:{source:string;destination:string;text:string}|undefined,layoutWindows:{id:string;handle:number;pid:number;title:string;bounds:number[]}[]|undefined,visualFixture:{handle:number;pid:number;title:string;receiptPath:string}|undefined,fixtureUrl:string|undefined,fixtureMessage:string|undefined,fixtureReceipt:string|undefined,canvaCreation:{profileId:string;homeTabId:number;baselineTabIds:number[]}|undefined,canvaEditing:{profileId:string;tabId:number;designUrl:string;creationTaskId:string;exercise?:string;referenceTaskId?:string;parentTaskId?:string;baselineEvidenceId?:string;baselineTaskId?:string;targetWeight?:number;practiceRegion?:{left:number;top:number;right:number;bottom:number;width:number;height:number;color:string;weight:number;review:string};rebind?:any;reference?:{url:string;file:string;sha256:string;rubric:string[]};resizeMoveBaseline?:{x:number;y:number;width:number;height:number;centerX:number;centerY:number;viewportWidth:number;viewportHeight:number;zoom:string}}|undefined;
  if(lessonId==='lesson-09'&&a.environment==='live'&&a.canvaEditing?.exercise==='stroke-practice'){
   const parent=await brain.get(String(a.canvaEditing.parentTaskId||'')),editing=parent?.context.training?.canvaEditing,baselineTask=parent&&a.canvaEditing.baselineTaskId?await brain.get(String(a.canvaEditing.baselineTaskId)):parent,baseline=baselineTask?await store.call<any>('trainingEvidenceGet',{id:String(a.canvaEditing.baselineEvidenceId||''),taskId:baselineTask.id}):null,baselineAssessments=baselineTask&&baselineTask.id!==parent?.id?await store.call<any[]>('trainingAssessments',{taskId:baselineTask.id}):[],pen=await brain.get(String(a.canvaEditing.referenceTaskId||'')),assessments=pen?await store.call<any[]>('trainingAssessments',{taskId:pen.id}):[],region=a.canvaEditing.practiceRegion,at=Date.parse(baseline?.created||'');
   if(!parent||parent.status!=='paused'||parent.pendingAction||parent.context.training?.lessonId!=='lesson-09'||editing?.exercise!=='logo'||!editing.reference?.sha256||!reviewedPracticeBaseline(parent,baselineTask,baseline,baselineAssessments)||baseline.content?.url!==editing.designUrl||baseline.content?.tabId!==editing.tabId||!Number.isFinite(at)||Date.now()-at>600000||at>Date.now()+5000||!pen||pen.status!=='completed'||pen.context.training?.canvaEditing?.exercise!=='pen-settings'||pen.context.training.canvaEditing.parentTaskId!==parent.id||!assessments.some((item:any)=>item.passed===true)||!text.includes(editing.designUrl)||!/\bstroke\b/i.test(text)||!Array.isArray(region)||region.length!==4||!region.every((n:any)=>Number.isFinite(n)&&n>=0&&n<=1000)||region[2]-region[0]<100||region[3]-region[1]<100||typeof a.canvaEditing.regionReview!=='string'||a.canvaEditing.regionReview.trim().length<20||a.canvaEditing.regionReview.length>1000||JSON.stringify([...a.criteria].sort())!==JSON.stringify(['practice-saved','practice-visible']))throw new Error('Stroke practice needs an assessed pen, paused logo, reviewed clear region, and a recent same-editor capture.');
   const binding=await resolveTrainingCanvaTab(tools.browser,editing,AbortSignal.timeout(10000));if(binding.tabId!==editing.tabId||a.canvaEditing.tabId!==binding.tabId)throw new Error('Reidentify the original training editor before drawing practice.');
   const weight=pen.context.training.canvaEditing.targetWeight,color=String(a.canvaEditing.color||'');if(!Number.isInteger(weight)||!/^#[0-9a-f]{6}$/i.test(color)||!text.toLowerCase().includes(color.toLowerCase())||!Number.isFinite(baseline.content.width)||!Number.isFinite(baseline.content.height))throw new Error('Freeze the observed pen color and viewport for the practice stroke.');
   canvaEditing={profileId:editing.profileId,tabId:editing.tabId,designUrl:editing.designUrl,creationTaskId:editing.creationTaskId,exercise:'stroke-practice',parentTaskId:parent.id,referenceTaskId:pen.id,baselineTaskId:baselineTask!.id,baselineEvidenceId:baseline.id,reference:editing.reference,practiceRegion:{left:region[0],top:region[1],right:region[2],bottom:region[3],width:baseline.content.width,height:baseline.content.height,color:color.toLowerCase(),weight,review:a.canvaEditing.regionReview.trim()},...(editing.rebind?{rebind:editing.rebind}:{})};
  }else if(lessonId==='lesson-09'&&a.environment==='live'&&a.canvaEditing?.exercise==='pen-settings'){
   const parent=await brain.get(String(a.canvaEditing.parentTaskId||'')),editing=parent?.context.training?.canvaEditing,baselineTask=parent&&a.canvaEditing.baselineTaskId?await brain.get(String(a.canvaEditing.baselineTaskId)):parent,baseline=baselineTask?await store.call<any>('trainingEvidenceGet',{id:String(a.canvaEditing.baselineEvidenceId||''),taskId:baselineTask.id}):null,baselineAssessments=baselineTask&&baselineTask.id!==parent?.id?await store.call<any[]>('trainingAssessments',{taskId:baselineTask.id}):[],weight=a.canvaEditing.targetWeight,at=Date.parse(baseline?.created||'');
   if(!parent||parent.status!=='paused'||parent.pendingAction||parent.context.training?.lessonId!=='lesson-09'||editing?.exercise!=='logo'||!reviewedPracticeBaseline(parent,baselineTask,baseline,baselineAssessments)||baseline.content?.url!==editing.designUrl||baseline.content?.tabId!==editing.tabId||!Number.isFinite(at)||Date.now()-at>600000||at>Date.now()+5000||!text.includes(editing.designUrl)||!/\bpen\b/i.test(text)||!Number.isInteger(weight)||weight<1||weight>100||!new RegExp('\\b'+weight+'\\b').test(text)||JSON.stringify([...a.criteria].sort())!==JSON.stringify(['pen-page','pen-weight']))throw new Error('Pen settings need a paused logo lesson, a recent same-editor capture, and a frozen requested weight.');
   const binding=await resolveTrainingCanvaTab(tools.browser,editing,AbortSignal.timeout(10000));if(binding.tabId!==editing.tabId||a.canvaEditing.tabId!==binding.tabId)throw new Error('Reidentify the original training editor before editing its pen settings.');
   canvaEditing={profileId:editing.profileId,tabId:editing.tabId,designUrl:editing.designUrl,creationTaskId:editing.creationTaskId,exercise:'pen-settings',parentTaskId:parent.id,baselineTaskId:baselineTask!.id,baselineEvidenceId:baseline.id,targetWeight:weight,...(editing.rebind?{rebind:editing.rebind}:{})};
  }else if(lessonId==='lesson-09'&&a.environment==='live'&&a.canvaEditing?.exercise==='select-stroke'){
   const parent=await brain.get(String(a.canvaEditing.parentTaskId||'')),editing=parent?.context.training?.canvaEditing,baseline=parent?await store.call<any>('trainingEvidenceGet',{id:String(a.canvaEditing.baselineEvidenceId||''),taskId:parent.id}):null;
   if(!parent||parent.status!=='paused'||parent.pendingAction||parent.context.training?.lessonId!=='lesson-09'||editing?.exercise!=='logo'||!parent.context.completedEffects?.some((e:any)=>e.tool==='browser.pointer'&&e.args?.action==='stroke')||baseline?.tool!=='browser.capture'||baseline.content?.url!==editing.designUrl||baseline.content?.tabId!==editing.tabId||!text.includes(editing.designUrl)||!/\bselect\b/i.test(text)||!/\bstroke\b/i.test(text)||JSON.stringify([...a.criteria].sort())!==JSON.stringify(['selection-bounds','selection-visible']))throw new Error('Selecting a stroke requires a paused logo lesson and its independently inspected drawing.');
   const binding=await resolveTrainingCanvaTab(tools.browser,editing,AbortSignal.timeout(10000));if(binding.tabId!==editing.tabId||a.canvaEditing.tabId!==binding.tabId)throw new Error('Reidentify the original training editor before selecting its stroke.');
   canvaEditing={profileId:editing.profileId,tabId:editing.tabId,designUrl:editing.designUrl,creationTaskId:editing.creationTaskId,exercise:'select-stroke',parentTaskId:parent.id,baselineEvidenceId:baseline.id,...(editing.rebind?{rebind:editing.rebind}:{})};
  }else if(['lesson-08','lesson-09'].includes(lessonId)&&a.environment==='live'&&a.canvaEditing){
   const source=await brain.get(String(a.canvaEditing.creationTaskId||'')),c=source?.context.training?.canvaCreation,tabId=a.canvaEditing.tabId,bridge=tools.browser.bridge;
   const exercise=a.canvaEditing.exercise,expectedCriteria=lessonId==='lesson-09'?['logo-native','logo-reference','logo-visible']:exercise==='resize-move'?['heart-color','heart-visible','selection-bottom-right','selection-top-left']:exercise==='persistence'?['heart-visible','persisted-heart']:['heart-visible'];
   if(lessonId==='lesson-09'&&exercise!=='logo')throw new Error('The logo lesson requires its frozen reference exercise.');
   if(!source||!c||!bridge||source.pendingAction||!Number.isSafeInteger(tabId)||!Array.isArray(c.baselineTabIds)||c.baselineTabIds.includes(tabId)||!source.context.completedEffects?.some((e:any)=>e.tool==='browser.act'&&e.args?.action==='click'&&e.args?.role==='link'&&e.args?.name==='Whiteboard Create new (opens in a new tab or window)')||JSON.stringify([...a.criteria].sort())!==JSON.stringify(expectedCriteria))throw new Error('The drawing lesson needs a uniquely created training whiteboard and its frozen criteria.');
   const tabs=await bridge.request(c.profileId,'tabs',{},AbortSignal.timeout(10000));const newcomers=tabs.filter((t:any)=>{try{const u=new URL(t.url);return !c.baselineTabIds.includes(t.id)&&u.origin==='https://www.canva.com'&&/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(u.pathname);}catch{return false;}});
   if(newcomers.length!==1||newcomers[0].id!==tabId||!text.includes(newcomers[0].url))throw new Error('The training editor is missing, ambiguous, or not named in the task.');
   canvaEditing={profileId:c.profileId,tabId,designUrl:newcomers[0].url,creationTaskId:source.id};
   if(lessonId==='lesson-09'){
    const ref=a.canvaEditing.reference||{},url='https://www.meta.com/brand/resources/meta/company-brand/',base=fs.realpathSync(path.join(root,'user-data','training-references')),file=fs.realpathSync(String(ref.file||'')),relative=path.relative(base,file);
    if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!fs.statSync(file).isFile()||fs.statSync(file).size>2000000)throw new Error('The reference must be a small file in the training reference folder.');
    const bytes=fs.readFileSync(file),sha256=createHash('sha256').update(bytes).digest('hex');
    if(bytes[0]!==0xff||bytes[1]!==0xd8||ref.url!==url||ref.sha256!==sha256||!text.includes(url)||!/\bsymbol\b/i.test(text)||!/\bwordmark\b/i.test(text))throw new Error('The logo lesson needs the pinned official JPEG, its digest, and the symbol and wordmark requirements.');
    canvaEditing.exercise='logo';canvaEditing.reference={url,file,sha256,rubric:['blue continuous symbol with matching curves and proportions','dark Meta wordmark matching the reference lettering','matching relative scale and spacing','no unintended marks','native drawing rather than an uploaded finished image']};
   }
   if(exercise==='persistence'){
    const reference=await brain.get(String(a.canvaEditing.referenceTaskId||'')),assessments=reference?await store.call<any[]>('trainingAssessments',{taskId:reference.id}):[];
    if(!reference||reference.status!=='completed'||reference.context.training?.canvaEditing?.designUrl!==canvaEditing.designUrl||!assessments.some(a=>a.passed===true)||!/\b(?:reload|reopen)\b/i.test(text))throw new Error('The persistence exercise needs an assessed drawing in the same training editor.');
    canvaEditing.exercise='persistence';canvaEditing.referenceTaskId=reference.id;
   }
   if(exercise==='resize-move'){
    if(!/\b(?:smaller|shrink)\b/i.test(text)||!/\bright\b/i.test(text)||!text.includes('40')||!text.includes('10%'))throw new Error('Specify the frozen smaller and rightward movement criteria in the task.');
    const signal=AbortSignal.timeout(15000),page=await bridge.request(c.profileId,'observe',{tabId},signal),top=await bridge.request(c.profileId,'element',{tabId,role:'button',name:'Resize selection from top left corner'},signal),bottom=await bridge.request(c.profileId,'element',{tabId,role:'button',name:'Resize selection from bottom right corner'},signal),shot=await bridge.request(c.profileId,'capture',{tabId},signal),geometry=canvaSelectionGeometry(top,bottom);
    if(page.url!==canvaEditing.designUrl||shot.url!==page.url||!geometry||!Number.isFinite(shot.width)||!Number.isFinite(shot.height)||!/^\s*- image "(?:Bright red|Vivid red), Heart"$/m.test(String(page.snapshot||'')))throw new Error('Select the red training heart and inspect its unchanged editor before starting.');
    const zoom=canvaZoom(page);if(!zoom)throw new Error('The training whiteboard zoom is unavailable; inspect it before starting.');
    canvaEditing.resizeMoveBaseline={...geometry,viewportWidth:shot.width,viewportHeight:shot.height,zoom};
   }
  }else if(lessonId==='lesson-08'&&a.environment==='live'){
   const requested=a.canvaCreation,profileId=String(requested?.profileId||''),homeTabId=requested?.homeTabId;
   if(!/^[0-9a-f-]{36}$/i.test(profileId)||!Number.isSafeInteger(homeTabId)||!text.includes('https://www.canva.com/')||!/whiteboard/i.test(text)||JSON.stringify(a.criteria)!==JSON.stringify(['new-design']))throw new Error('Canva creation requires its connected profile, observed home tab, and frozen new-design criterion.');
   const profile=(await tools.browser.listProfiles()).find(p=>p.id===profileId&&p.paired&&p.connected),bridge=tools.browser.bridge;
   if(!profile||!bridge)throw new Error('The Canva training profile is not connected.');
   const tabs=await bridge.request(profileId,'tabs',{},AbortSignal.timeout(10000));const home=tabs.find((t:any)=>t.id===homeTabId);
   let valid=false;try{const url=new URL(home?.url);valid=url.origin==='https://www.canva.com'&&url.pathname==='/';}catch{}
   if(!valid)throw new Error('The isolated Canva home tab changed; inspect it again.');
   canvaCreation={profileId,homeTabId,baselineTabIds:tabs.map((t:any)=>t.id).filter(Number.isSafeInteger)};
  }
  if(lessonId==='lesson-10'&&a.environment==='fixture'){
   const url=String(a.fixtureUrl||''),message=String(a.fixtureMessage||''),match=url.match(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/muon-message-([a-f0-9]{32})$/),folder=path.resolve(os.tmpdir(),'MuonMessageLesson-'+(match?.[1]||'')),receipt=path.resolve(String(a.fixtureReceipt||'')),same=(x:string,y:string)=>process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y;
   if(!match||!text.includes(url)||!message||message.length>500||/[\r\n]/.test(message)||!text.includes(message)||!same(receipt,path.join(folder,'sent.txt'))||JSON.stringify([...a.criteria].sort())!==JSON.stringify(['fixture-receipt','fixture-send']))throw new Error('The messaging fixture needs its exact local URL, message, receipt, and frozen criteria.');
   try{if(new URL(url).href!==url)throw new Error();}catch{throw new Error('The messaging fixture URL is invalid.');}
   const info=fs.lstatSync(folder);if(!info.isDirectory()||info.isSymbolicLink()||!same(fs.realpathSync(folder),folder)||fs.existsSync(receipt))throw new Error('The local messaging fixture must have a clean receipt.');
   fixtureUrl=url;fixtureMessage=message;fixtureReceipt=receipt;
  }
  if(lessonId==='lesson-03'&&a.environment==='live'){
   const document=path.resolve(String(a.trainingDocument||'')),folder=path.resolve(os.tmpdir(),'MuonTraining');
   const same=(x:string,y:string)=>process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y;
   if(!same(path.dirname(document),folder)||!/^Muon-Training-[a-f0-9]{32}\.txt$/i.test(path.basename(document))||!text.toLowerCase().includes(document.toLowerCase()))throw new Error('The Notepad lesson requires an explicitly requested isolated training document.');
   const parent=fs.lstatSync(folder),file=fs.lstatSync(document);
   if(!parent.isDirectory()||parent.isSymbolicLink()||!file.isFile()||file.isSymbolicLink()||file.size!==0||!same(fs.realpathSync(folder),folder))throw new Error('The isolated Notepad training document must be a new empty regular file.');
   trainingDocument=document;
  }
  if(lessonId==='lesson-04'&&a.environment==='live'){
   const folder=path.resolve(String(a.trainingFolder||'')),parent=path.resolve(os.tmpdir());
   const same=(x:string,y:string)=>process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y;
   if(!same(path.dirname(folder),parent)||!/^MuonFileLesson-[a-f0-9]{32}$/i.test(path.basename(folder))||!text.toLowerCase().includes(folder.toLowerCase()))throw new Error('The file lesson requires an explicitly requested isolated training folder.');
   const info=fs.lstatSync(folder);if(!info.isDirectory()||info.isSymbolicLink()||!same(fs.realpathSync(folder),folder)||fs.readdirSync(folder).length)throw new Error('The file lesson requires a new empty regular folder.');
   trainingFolder=folder;
   const spec=a.fileCriteria;
   if(!spec||typeof spec.source!=='string'||typeof spec.destination!=='string'||typeof spec.text!=='string'||!spec.text||spec.text.length>500||![spec.source,spec.destination].every((n:string)=>/^[a-z0-9][a-z0-9 ._-]{0,80}\.txt$/i.test(n)&&text.includes(n))||spec.source.toLowerCase()===spec.destination.toLowerCase()||!text.includes(spec.text))throw new Error('Freeze the source, destination and exact text for the file exercise.');
   fileCriteria={source:spec.source,destination:spec.destination,text:spec.text};
  }
  if(lessonId==='lesson-05'&&a.environment==='live'){
   const list=a.layoutWindows;if(!Array.isArray(list)||list.length!==4||JSON.stringify([...a.criteria].sort())!==JSON.stringify(['window-1','window-2','window-3','window-4']))throw new Error('The layout lesson needs four distinct frozen window criteria.');
   const actual=await nativeCall('windows') as any[],monitorInfo=await nativeCall('monitors') as any,monitor=monitorInfo.monitors?.find((m:any)=>m.id===a.monitorId);
   if(!monitor||!Array.isArray(monitor.workArea)||monitor.workArea.length!==4)throw new Error('The requested monitor is unavailable.');
   const [left,top,right,bottom]=monitor.workArea,midX=left+Math.floor((right-left)/2),midY=top+Math.floor((bottom-top)/2),quadrants=[[left,top,midX,midY],[midX,top,right,midY],[left,midY,midX,bottom],[midX,midY,right,bottom]];
   const handles=new Set<number>(),rectangles=new Set<string>();
   for(const item of list){
    if(!item||!/^window-[1-4]$/.test(item.id)||!Number.isSafeInteger(item.handle)||!Number.isSafeInteger(item.pid)||typeof item.title!=='string'||!item.title.includes('Muon')||!text.includes(item.title)||!Array.isArray(item.bounds)||item.bounds.length!==4||!item.bounds.every(Number.isSafeInteger)||handles.has(item.handle))throw new Error('Invalid training window identity or bounds.');
    const found=actual.find((w:any)=>w.handle===item.handle&&w.pid===item.pid&&w.title===item.title),key=JSON.stringify(item.bounds);
    if(!found||!quadrants.some(q=>JSON.stringify(q)===key)||rectangles.has(key))throw new Error('Training windows or monitor bounds changed; inspect them again.');
    handles.add(item.handle);rectangles.add(key);
   }
   if(new Set(list.map((x:any)=>x.id)).size!==4)throw new Error('Training window IDs must be distinct.');
   layoutWindows=list.map((x:any)=>({id:x.id,handle:x.handle,pid:x.pid,title:x.title,bounds:x.bounds}));
  }
  if(['lesson-06','lesson-07'].includes(lessonId)&&a.environment==='live'){
   const v=a.visualFixture,pattern=lessonId==='lesson-06'?/^Muon Visual Fixture ([a-f0-9]{32})$/i:/^Muon Drag Fixture ([a-f0-9]{32})$/i,match=typeof v?.title==='string'&&v.title.match(pattern),receipt=path.resolve(String(v?.receiptPath||''));
   const folder=path.resolve(os.tmpdir(),(lessonId==='lesson-06'?'MuonVisualLesson-':'MuonDragLesson-')+(match?.[1]||'')),same=(x:string,y:string)=>process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y,expectedCriteria=lessonId==='lesson-06'?['visual-click','window-screenshot']:['drag-receipt','window-screenshot'];
   if(!match||!Number.isSafeInteger(v.handle)||!Number.isSafeInteger(v.pid)||!same(path.dirname(receipt),folder)||path.basename(receipt)!=='receipt.txt'||!text.includes(v.title)||!text.toLowerCase().includes(receipt.toLowerCase())||JSON.stringify([...a.criteria].sort())!==JSON.stringify(expectedCriteria))throw new Error('The visual lesson needs its named isolated window and receipt.');
   const info=fs.lstatSync(folder);if(!info.isDirectory()||info.isSymbolicLink()||!same(fs.realpathSync(folder),folder)||fs.existsSync(receipt))throw new Error('The visual training fixture is not in its clean initial state.');
   const actual=await nativeCall('windows') as any[];if(!actual.some(w=>w.handle===v.handle&&w.pid===v.pid&&w.title===v.title))throw new Error('The visual training window changed; inspect it again.');
   visualFixture={handle:v.handle,pid:v.pid,title:v.title,receiptPath:receipt};
  }
  const browser=await store.call('config',{key:'browser'}),training={runId:randomUUID(),lessonId,criteria:a.criteria,environment:a.environment,startedAt:new Date().toISOString(),...(['select-stroke','stroke-practice'].includes(canvaEditing?.exercise||'')?{assistanceLevel:'guided'}:{}),...(trainingDocument?{trainingDocument}:{}),...(trainingFolder?{trainingFolder}:{}),...(fileCriteria?{fileCriteria}:{}),...(layoutWindows?{layoutWindows}:{}),...(visualFixture?{visualFixture}:{}),...(fixtureUrl?{fixtureUrl,fixtureMessage,fixtureReceipt}:{}),...(canvaCreation?{canvaCreation}:{}),...(canvaEditing?{canvaEditing}:{})};
  return (await brain.message(text,{browser,__training:training})).task||null;
 }
 case 'trainingAnswer':{const t=await brain.get(String(a.taskId||''));if(!t?.context.training)throw new Error('Not a training task');return brain.answer(a.taskId,a.questionId,a.value,'trainer');}
 case 'trainingGuidance':{if(!brain.current?.context.training)throw new Error('Not an active training task');return brain.message(String(a.text||''),{__trainerGuidance:true});}
 case 'trainingRetryResource':return brain.retryTrainingResource(String(a.taskId||''));
 case 'trainingInspect':{await brain.wait();const task=brain.current,allowed=['browser.observe','browser.element','browser.inputDetail','browser.controlState','browser.selection','browser.media','browser.capture','windows.inspect','windows.readControl','windows.monitors','screen.capture','files.inspect'];if(!task||task.id!==a.taskId||!['paused','evaluating'].includes(task.status)||!task.context.training||!allowed.includes(a.tool))throw new Error('Independent inspection requires the current paused or evaluating training task and a read-only tool');const signal=AbortSignal.timeout(30000);const result=await tools.run(a.tool,a.args||{},{taskId:task.id,signal,source:'agent',facts:{context:task.context,pendingAction:task.pendingAction},userAnswers:{},request:task.request,runId:task.context.training.runId,lessonId:task.context.training.lessonId},true);const id=randomUUID(),created=new Date().toISOString();await store.call('trainingEvidence',{id,taskId:task.id,created,tool:a.tool,content:JSON.parse(JSON.stringify(result,(key,value)=>key==='imageDataUrl'?undefined:value))});return {id,created,tool:a.tool,result};}
 case 'trainingBrowserTabs':return trainingBrowserTabs(tools.browser,String(a.origin||''),a.includeSubdomains===true);
 case 'trainingRebindCanva':{await brain.wait();const task=brain.current;if(!task||task.id!==a.taskId||task.status!=='paused'||task.pendingAction||!task.context.training?.canvaEditing)throw new Error('A paused Canva training task without an uncertain action is required.');const binding=await resolveTrainingCanvaTab(tools.browser,task.context.training.canvaEditing,AbortSignal.timeout(10000));return brain.rebindTrainingCanva(task.id,binding);}
 case 'trainingInspectSelection':return brain.inspectUncertainCanvaSelection(String(a.taskId||''),String(a.pageEvidenceId||''),String(a.shotEvidenceId||''),a.review);
 case 'trainingInspectMove':return brain.inspectUncertainCanvaMove(String(a.taskId||''),String(a.beforeEvidenceId||''),String(a.afterEvidenceId||''),String(a.shotEvidenceId||''),a.review);
 case 'trainingAssess':return brain.assessTraining(String(a.taskId||''),a.checks);
 case 'trainingExtract':return brain.extractCompletedTraining(String(a.taskId||''));
 case 'trainingAudit':return brain.auditRecoveredTraining(String(a.taskId||''));
 case 'trainingAuditVisual':return brain.auditVisualSelectionTraining(String(a.taskId||''));
 case 'trainingEvents':return store.call('eventsPage',{taskId:String(a.taskId||''),after:a.after,limit:a.limit});
 case 'trainingAssessments':return store.call('trainingAssessments',{taskId:String(a.taskId||'')});
 case 'recordUiTiming':{if(!['previewPaintMs','graphPaintMs'].includes(a.metric)||typeof a.taskId!=='string'||!Number.isFinite(a.latencyMs)||a.latencyMs<0||a.latencyMs>86400000)throw new Error('Invalid UI timing');if(!await brain.get(a.taskId))throw new Error('Task not found');await store.call('event',{taskId:a.taskId,kind:'timing.ui',data:{metric:a.metric,latencyMs:Math.round(a.latencyMs),from:'task-created',scope:'tasks-view'}});return true;}
 case 'answerQuestion':return brain.answer(a.taskId,a.questionId,a.value);
 case 'muonPromptTopmost':{const handle=Number(a.handle);if(!Number.isSafeInteger(handle)||handle<=0)throw new Error('Invalid Muon window handle.');return nativeCall('muon_topmost',{handle,ownerPid:process.ppid},5000);}
 case 'pauseTask':return brain.pause(a.taskId);
 case 'resumeTask':return brain.resume(a.taskId);
 case 'cancelTask':return brain.cancel(a.taskId);
 case 'getTask':return {task:await brain.get(a.taskId),events:await store.call('events',{taskId:a.taskId})};
 case 'getGraphSlice':return brain.slice(a.taskId);
 case 'listProcedures':return store.call('procedures');
 case 'getMemory':return store.call('memory');
 case 'forgetMemory':return store.call('memoryForget',a);
 case 'correctMemory':return store.call('remember',{...a,id:randomUUID(),source:'user',taskId:brain.current?.id||null});
 case 'browserBridgeStatus':return {profiles:await tools.browser.listProfiles(),associations:await tools.browserCoordinator.associations(),extensionPath:path.join(root,'browser-extension'),connectionHealth:tools.browser.bridge?.health()||null};
 case 'setupBrowserBridge':return installBrowserHost(root,dataDir);
 case 'mapBrowserProfile':{if(!tools.browser.bridge)throw new Error('Browser bridge unavailable');const id=String(a.id||''),legacy=String(a.legacyProfile||''),pair=tools.browser.bridge.list().find(p=>p.id===id);if(!pair)throw new Error('That browser profile is not paired.');if(legacy&&!(await tools.browser.listProfiles()).some(p=>p.channel===pair.channel&&p.profile===legacy))throw new Error('Choose an installed profile.');return tools.browser.bridge.updateProfile(id,String(a.label||''),legacy);}
 case 'mapBrowserSite':case 'forgetBrowserSite':case 'configureBrowser':throw new Error('Browser configuration has been replaced by shared Memory and Diagnostics.');
 case 'configureServices':{if(!Array.isArray(a.services))throw new Error('Expected service list');for(const s of a.services){if(!s.id||!s.documentationUrl||!['http:','https:'].includes(new URL(s.baseUrl).protocol)||!Array.isArray(s.methods))throw new Error('Every API needs ID, base URL, documentation URL and methods');}return store.call('setConfig',{key:'services',value:a.services});}
 case 'getServices':return store.call('config',{key:'services'});
 case 'fixtureSubmit':if(process.env.AGENT_TEST!=='1')throw new Error('Fixture operation is disabled');return brain.submit(a.text||'Fixture task',a.context||{},{procedure:validateGraph(a.procedure),inputs:a.inputs||{}});
 case 'command':if(process.env.AGENT_TEST!=='1')throw new Error('Submit a task to use command tools');return commandRun(String(a.command||''),String(a.directory||''));
 case 'chat':return chat(String(a.text||''),Number.isInteger(a.responseEpoch)?a.responseEpoch:undefined,a.questionAtStart,a.voiceTiming);
 case 'setModelKey':process.env.MODEL_API_KEY=String(a.key||'');return {configured:!!process.env.MODEL_API_KEY};
 case 'audioHostReady':audioHostReady=!!a.ready;if(audioHostReady)for(const ready of [...audioReadyWaiters])ready();return null;
 case 'voiceConfigure':voicePauseMs=Math.max(300,Math.min(3000,Number(a.pauseMs)||900));endPhrases=Array.isArray(a.endPhrases)?a.endPhrases.filter((p:any)=>typeof p==='string'&&p.trim()).slice(0,12):endPhrases;selectedVoice=String(a.voiceId||'');selectedProvider=a.provider||null;return null;
 case 'voiceList':return nativeCall('voices');
 case 'ttsTest':if(speaking||voiceRequested||speechDraining)throw new Error('Wait for speech to finish before testing a provider.');await queueSpeech('Hello, this is a test of the selected voice.',{provider:a.provider});return null;
 case 'questionErrorSpeech':{const q=brain.current?.status==='waiting'?brain.current.question:null;if(q&&q.id===a.questionId&&q.taskId===a.taskId)announce(String(a.message||'').slice(0,1000),q.id);return null;}
 case 'wakeStart':return startWake(String(a.sensitivity||'normal'));
 case 'wakeAudio':if(wakeProcess?.stdin.writable)wakeProcess.stdin.write(Buffer.from(a.base64,'base64'));return null;
 case 'wakeStop':stopWake();return null;
 case 'playbackDone':{const p=playbackPending.get(String(a.id));if(p){clearTimeout(p.timer);playbackPending.delete(String(a.id));a.error?p.reject(new Error(String(a.error))):p.resolve();}return null;}
 case 'voiceStart':return startVoice();
 case 'voiceAudio':if(voice?.readyState===WebSocket.OPEN){const audio=Buffer.from(a.base64,'base64');voice.send(speaking?Buffer.alloc(audio.length):audio);}return null;
 case 'voiceStop':{voiceRequested=false;voiceEpoch++;voiceProcessing=false;clearVoiceTurn();speaking=!!activeSpeech;if(!activeSpeech)emit('voiceSpeaking',false);emit('voiceProcessing',false);const ws=voice;if(!ws)return null;await new Promise<void>(resolve=>{let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timer);if(voice===ws)voice=null;resolve();};const timer=setTimeout(()=>{ws.terminate();finish();},1500);ws.once('close',finish);if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'endStream'}));else{ws.terminate();finish();}});return null;}
 case 'speak':await queueSpeech(String(a.text));return null;

 case 'shutdown':voiceRequested=false;voiceEpoch++;cancelAllSpeech();stopWake();clearVoiceTurn();if(voice)voice.terminate();await closeBrain();native?.kill();if(shell)await killTree(shell);setTimeout(()=>process.exit(0),100).unref();return null;
 default:throw new Error('Unknown operation');}}
async function main(){
 store=new Store(path.join(dataDir,'brain.sqlite'));await store.ready;
 tools=new Tools(root,dataDir,store,nativeCall,cancelNative,fn=>{takeover=fn;});
 if(process.env.AGENT_TEST!=='1'&&!process.env.MUON_TEST_USER_DATA)await installBrowserHost(root,dataDir).catch((e:any)=>emit('warning','Browser connection helper needs repair: '+e.message));
 await tools.browser.initializeBridge();
 let planner:Planner=new MetaPlanner(metaTransport(store),store);
 if(process.env.AGENT_TEST==='1'&&process.env.AGENT_TEST_MODEL!=='live')planner={plan:async(task,_c,_t,signal)=>{if(process.env.AGENT_TEST_MODEL==='delayed'&&task.request==='delayed test task')await new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,5000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('Cancelled'));},{once:true});});return {procedure:validateGraph({id:randomUUID(),version:1,title:'Fixture response',description:'Fixture only, no action performed',inputs:[],outputs:[],entry:'done',nodes:[{id:'done',kind:'return',label:'Reply',values:{},summary:'Test reply'}],origin:'fixture'}),inputs:{}};},reason:async()=>({})};
 const embeddingCache=fs.existsSync(path.join(root,'models','embeddings'))?path.join(root,'models','embeddings'):path.join(dataDir,'models');
 const retriever=new Retriever(store,embeddingCache,process.env.AGENT_TEST==='1',m=>emit('warning',m));
 // Load the already-cached encoder, without watching the desktop or downloading at startup.
 if(fs.existsSync(path.join(embeddingCache,'Xenova','all-MiniLM-L6-v2','751bff37182d3f1213fa05d7196b954e230abad9','onnx','model_quantized.onnx')))retriever.warm();
 brain=new Runtime(store,retriever,planner,tools,runtimeEvent);await brain.initialize();tools.browser.onProgress=message=>emit('reply',message);tools.browser.onUserStop=()=>{void brain.cancel().then(()=>emit('taskCancelled',{message:'Browser access stopped. Your browser remains open.'})).catch(()=>{});};
 process.on('message',async(msg:any)=>{try{const result=await dispatchTracked(msg.op,msg.args||{});if(msg.id)process.send?.({id:msg.id,result});}catch(e:any){if(msg.op==='submitTask')announce(String(e.message||e));if(msg.id)process.send?.({id:msg.id,error:e.message||String(e)});}});
 process.on('disconnect',()=>{void closeBrain().finally(()=>{stopWake();native?.kill();shell?.kill();process.exit(0);});});emit('ready',true);
}
main().catch(e=>{const message=String(e?.message||e);console.error('Agent startup failed:',message);if(process.send){const timer=setTimeout(()=>process.exit(1),250);timer.unref();process.send({event:'fatal',data:message},()=>process.exit(1));}else process.exit(1);});
