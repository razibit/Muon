import {spawn,ChildProcessWithoutNullStreams} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {parseEndPhrase} from './voice';
import {Store} from './brain/store';
import {Retriever} from './brain/retrieval';
import {MetaPlanner,metaTransport,Planner} from './brain/model';
import {Runtime} from './brain/runtime';
import {Tools} from './brain/tools';
import {installBrowserHost} from './brain/browser-bridge';
import {validateGraph,parseQuestionAnswer} from './brain/graph';
import {killTree} from './brain/process';
const root=process.env.AGENT_ROOT||process.cwd(),dataDir=process.env.AGENT_DATA||path.join(root,'user-data');
fs.mkdirSync(dataDir,{recursive:true});
if(process.env.AGENT_TEST!=='1')try{for(const line of fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/)){const m=line.match(/^([A-Z_]+)=(.*)$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2];}}catch{}
const emit=(event:string,data:any)=>process.send?.({event,data});
let store:Store,brain:Runtime,tools:Tools;
let native:ChildProcessWithoutNullStreams|null=null,nativeBuffer='',takeover:(()=>void)|null=null;
const nativePending=new Map<string,{resolve:(x:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
let voice:WebSocket|null=null,speaking=false,voiceRequested=false,voiceEpoch=0;
let wakeProcess:ChildProcessWithoutNullStreams|null=null,audioHostReady=false;
let turnTimer:NodeJS.Timeout|null=null,turnText='',voicePauseMs=900,endPhrases=['go ahead','go','yeah','do something'],selectedVoice='';
const voiceCompletedTurns=new Set<string>();
const playbackPending=new Map<string,{resolve:()=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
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
async function cancelNative(){const p=native;native=null;for(const req of nativePending.values()){clearTimeout(req.timer);req.reject(new Error('Windows helper cancelled'));}nativePending.clear();if(p)await killTree(p);if(process.platform==='win32')await new Promise<void>(resolve=>{const release=spawn('python',['-c','import ctypes; ctypes.windll.user32.mouse_event(4,0,0,0,0)'],{windowsHide:true,stdio:'ignore',env:nativeEnvironment()});release.on('exit',()=>resolve());release.on('error',()=>resolve());});}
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
async function say(text:string,expectedEpoch=voiceEpoch){
 if(expectedEpoch!==voiceEpoch)return;
 speaking=true;emit('voiceSpeaking',true);const epoch=expectedEpoch;
 try{
  if(!audioHostReady){await nativeCall('speak',{text},60000);return;}
  const audio=await nativeCall('synthesize',{text,voiceId:selectedVoice},60000);if(epoch!==voiceEpoch)return;
  const id=randomUUID();await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{playbackPending.delete(id);reject(new Error('Audio playback timed out'));},60000);playbackPending.set(id,{resolve,reject,timer});emit('voicePlayback',{id,wav:audio.wav});});
 }finally{if(epoch===voiceEpoch){speaking=false;emit('voiceSpeaking',false);}}
}
function startVoice(){
 if(voice)throw new Error('Voice is already active.');if(brain?.isRunning)throw new Error('Muon is still finishing the previous task. Wait for it to finish or stop it before starting another voice request.');if(!process.env.MODEL_API_KEY)throw new Error('Meta API key not configured.');
 speaking=false;emit('voiceSpeaking',false);
 const endpoint=process.env.AGENT_TEST==='1'&&process.env.AGENT_TEST_VOICE_URL?process.env.AGENT_TEST_VOICE_URL:'wss://api.meta.ai/v1/asr/realtime';
 const ws=new WebSocket(endpoint,{handshakeTimeout:20000});voice=ws;voiceRequested=true;clearVoiceTurn();const epoch=++voiceEpoch;const activeTurns=new Set<string>(),turnOrder=new Map<string,number>(),completed=new Map<string,string>();let nextOrder=0;let turnQuestion:{taskId:string;id:string}|null|undefined;
 const captureQuestion=()=>{const q=brain.current?.status==='waiting'?brain.current.question:null;return q?{taskId:q.taskId,id:q.id}:null;};
 const sessionQuestion=captureQuestion();
 const commit=()=>{if(turnTimer)clearTimeout(turnTimer);turnTimer=null;const text=turnText.trim();turnText='';if(!text||!voiceRequested||epoch!==voiceEpoch||speaking)return;completed.clear();activeTurns.clear();turnOrder.clear();
   const questionAtStart=turnQuestion===undefined?captureQuestion():turnQuestion;turnQuestion=undefined;speaking=true;emit('voiceProcessing',true);emit('utterance',text);
   dispatchTracked('chat',{text,responseEpoch:epoch,questionAtStart}).catch(err=>{if(epoch!==voiceEpoch)return;const q=brain.current?.status==='waiting'?brain.current.question:null;if(questionAtStart&&q?.id===questionAtStart.id&&q.taskId===questionAtStart.taskId)emit('questionError',{taskId:q.taskId,questionId:q.id,message:err.message});else emit('warning',err.message);}).finally(()=>{if(epoch!==voiceEpoch)return;speaking=false;emit('voiceProcessing',false);emit('voiceTurnComplete',true);});
 };
 ws.on('open',()=>{ws.send(JSON.stringify({authorization:{accessToken:`Bearer ${process.env.MODEL_API_KEY}`},audioEncoding:'PCM_24KHZ',model:'muse-voice-transcribe-1.0',mode:'ENDPOINTING'}));});
 ws.on('message',data=>{try{if(epoch!==voiceEpoch)return;const e=JSON.parse(data.toString());
  if(e.sessionId)emit('voice','listening');
  if(e.type==='speechStart'){if(turnQuestion===undefined)turnQuestion=captureQuestion();const turn=String(e.turnId??'');if(turn){activeTurns.add(turn);if(!turnOrder.has(turn))turnOrder.set(turn,nextOrder++);}if(turnTimer){clearTimeout(turnTimer);turnTimer=null;}}
  if(e.type==='speechEnd'){activeTurns.delete(String(e.turnId??''));if(!activeTurns.size&&turnText&&!turnTimer&&!speaking)turnTimer=setTimeout(commit,voicePauseMs);}
  if(e.type==='transcript')emit('transcript',{text:e.transcript,final:e.final});
  if(e.type==='speechComplete'&&e.transcript&&!speaking&&voiceRequested){if(turnQuestion===undefined)turnQuestion=sessionQuestion;const turn=String(e.turnId??'');if(turn&&voiceCompletedTurns.has(turn))return;if(turn)voiceCompletedTurns.add(turn);if(!turnOrder.has(turn))turnOrder.set(turn,nextOrder++);completed.set(turn,String(e.transcript));let text='',shouldCommit=false;for(const [id,segment] of [...completed.entries()].sort((a,b)=>(turnOrder.get(a[0])??0)-(turnOrder.get(b[0])??0))){const parsed=parseEndPhrase(text,segment,endPhrases);text=parsed.text;shouldCommit=shouldCommit||parsed.commit;}turnText=text;if(turnTimer){clearTimeout(turnTimer);turnTimer=null;}if(!activeTurns.size&&turnText){if(shouldCommit)commit();else turnTimer=setTimeout(commit,voicePauseMs);}}
  if(e.type==='error')emit('warning',`Voice service error: ${String(e.message||'unknown')}`);
 }catch{}});
 ws.on('error',()=>{if(epoch===voiceEpoch)emit('warning','Voice connection failed.');});
 ws.on('close',()=>{if(voice===ws)voice=null;if(epoch===voiceEpoch){clearVoiceTurn();emit('voice','stopped');}});return {starting:true};
}


async function chat(text:string,responseEpoch?:number,questionAtStart?:{taskId:string;id:string}|null){
 const startGeneration=generation;
 const current=brain.current?.status==='waiting'?brain.current.question:null;
 if(responseEpoch!==undefined&&questionAtStart!==undefined&&((questionAtStart?.id||null)!==(current?.id||null)||(questionAtStart?.taskId||null)!==(current?.taskId||null)))throw new Error('The question changed while you were speaking. Please answer the current question.');
 if(current){const q=current;await brain.answer(q.taskId,q.id,parseQuestionAnswer(q,text));}
 else {const browser=await store.call('config',{key:'browser'});if(startGeneration!==generation)return 'Cancelled.';await brain.submit(text,{browser});}
 await brain.wait();const task=brain.current;const reply=task?.result?.summary||task?.question?.question||task?.error||'Task started.';
 if(responseEpoch!==undefined&&responseEpoch===voiceEpoch)await say(reply,responseEpoch);return reply;
}
let stopPromise:Promise<any>|null=null;
async function stopActiveWork(){
 if(stopPromise)return stopPromise;
 stopPromise=(async()=>{voiceRequested=false;voiceEpoch++;clearVoiceTurn();speaking=false;stopWake();emit('voiceSpeaking',false);emit('voiceProcessing',false);emit('voiceCancelPlayback',true);
 for(const p of playbackPending.values()){clearTimeout(p.timer);p.reject(new Error('Playback cancelled'));}playbackPending.clear();if(voice){voice.terminate();voice=null;}
 generation++;if(shell)await killTree(shell);await brain.cancel();emit('status',{text:'Ready'});return {stopped:true};})().finally(()=>{stopPromise=null;});return stopPromise;
}
async function dispatchTracked(op:string,a:any={}){if(op==='stop')return stopActiveWork();if(stopPromise)await stopPromise;return dispatch(op,a);}
async function dispatch(op:string,a:any={}){switch(op){
 case 'state':return {tasks:await brain.list(),currentTask:brain.current,configured:!!process.env.MODEL_API_KEY,browser:tools.browser.connected,browserConfig:await store.call('config',{key:'browser'}),memory:await store.call('memory')};
 case 'submitTask':{const startGeneration=generation,browser=await store.call('config',{key:'browser'});if(startGeneration!==generation)throw new Error('Task cancelled before execution');return brain.submit(String(a.text||''),{browser,...a.context});}
 case 'answerQuestion':return brain.answer(a.taskId,a.questionId,a.value);
 case 'muonPromptTopmost':{const handle=Number(a.handle);if(!Number.isSafeInteger(handle)||handle<=0)throw new Error('Invalid Muon window handle.');return nativeCall('muon_topmost',{handle,ownerPid:process.ppid},5000);}
 case 'pauseTask':return brain.pause(a.taskId);
 case 'resumeTask':return brain.resume(a.taskId);
 case 'cancelTask':return brain.cancel(a.taskId);
 case 'getTask':return {task:await brain.get(a.taskId),events:await store.call('events',{taskId:a.taskId})};
 case 'getGraphSlice':return brain.slice(a.taskId);
 case 'listProcedures':return store.call('procedures');
 case 'getMemory':return store.call('memory');
 case 'correctMemory':if(brain.isRunning)throw new Error('Pause the current task before correcting memory');return store.call('remember',{...a,id:randomUUID(),source:'user',taskId:brain.current?.id||null});
 case 'browserBridgeStatus':return {profiles:await tools.browser.listProfiles(),extensionPath:path.join(root,'browser-extension')};
 case 'setupBrowserBridge':return installBrowserHost(root,dataDir);
 case 'mapBrowserProfile':{if(!tools.browser.bridge)throw new Error('Browser bridge unavailable');const legacy=String(a.legacyProfile||'');if(legacy&&!/^(Default|Profile \d+)$/.test(legacy))throw new Error('Choose an installed profile.');return tools.browser.bridge.updateProfile(String(a.id||''),String(a.label||''),legacy);}
 case 'configureBrowser':{if(brain.isRunning)throw new Error('Pause the current task first');const mode=a.mode||'auto';if(!['chrome','msedge'].includes(a.channel))throw new Error('Use Chrome or Edge');if(!['auto','existing','fresh','extension','cdp'].includes(mode))throw new Error('Choose a supported browser mode');if(a.profile&&!/^(Default|Profile \d+)$/.test(a.profile))throw new Error('Choose an installed legacy profile');if(a.profileId&&!/^[0-9a-f-]{36}$/.test(a.profileId))throw new Error('Choose a paired browser profile');if(a.profileId&&!tools.browser.bridge?.list().some(p=>p.id===a.profileId))throw new Error('That browser profile is not paired');if(a.cdpEndpoint){const u=new URL(a.cdpEndpoint);if(u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname))throw new Error('Debugging endpoint must be local, such as http://127.0.0.1:9222');}await tools.browser.close();return store.call('setConfig',{key:'browser',value:{profile:a.profileId?'':a.profile||'',profileId:a.profileId||'',channel:a.channel,mode,cdpEndpoint:a.cdpEndpoint||''}});}
 case 'configureServices':{if(!Array.isArray(a.services))throw new Error('Expected service list');for(const s of a.services){if(!s.id||!s.documentationUrl||!['http:','https:'].includes(new URL(s.baseUrl).protocol)||!Array.isArray(s.methods))throw new Error('Every API needs ID, base URL, documentation URL and methods');}return store.call('setConfig',{key:'services',value:a.services});}
 case 'getServices':return store.call('config',{key:'services'});
 case 'fixtureSubmit':if(process.env.AGENT_TEST!=='1')throw new Error('Fixture operation is disabled');return brain.submit(a.text||'Fixture task',a.context||{},{procedure:validateGraph(a.procedure),inputs:a.inputs||{}});
 case 'command':if(process.env.AGENT_TEST!=='1')throw new Error('Submit a task to use command tools');return commandRun(String(a.command||''),String(a.directory||''));
 case 'chat':return chat(String(a.text||''),Number.isInteger(a.responseEpoch)?a.responseEpoch:undefined,a.questionAtStart);
 case 'setModelKey':process.env.MODEL_API_KEY=String(a.key||'');return {configured:!!process.env.MODEL_API_KEY};
 case 'audioHostReady':audioHostReady=!!a.ready;return null;
 case 'voiceConfigure':voicePauseMs=Math.max(300,Math.min(3000,Number(a.pauseMs)||900));endPhrases=Array.isArray(a.endPhrases)?a.endPhrases.filter((p:any)=>typeof p==='string'&&p.trim()).slice(0,12):endPhrases;selectedVoice=String(a.voiceId||'');return null;
 case 'voiceList':return nativeCall('voices');
 case 'wakeStart':return startWake(String(a.sensitivity||'normal'));
 case 'wakeAudio':if(wakeProcess?.stdin.writable)wakeProcess.stdin.write(Buffer.from(a.base64,'base64'));return null;
 case 'wakeStop':stopWake();return null;
 case 'playbackDone':{const p=playbackPending.get(String(a.id));if(p){clearTimeout(p.timer);playbackPending.delete(String(a.id));a.error?p.reject(new Error(String(a.error))):p.resolve();}return null;}
 case 'voiceStart':return startVoice();
 case 'voiceAudio':if(voice?.readyState===WebSocket.OPEN){const audio=Buffer.from(a.base64,'base64');voice.send(speaking?Buffer.alloc(audio.length):audio);}return null;
 case 'voiceStop':{voiceRequested=false;voiceEpoch++;clearVoiceTurn();speaking=false;emit('voiceSpeaking',false);emit('voiceProcessing',false);const ws=voice;if(!ws)return null;await new Promise<void>(resolve=>{let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timer);if(voice===ws)voice=null;resolve();};const timer=setTimeout(()=>{ws.terminate();finish();},1500);ws.once('close',finish);if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'endStream'}));else{ws.terminate();finish();}});return null;}
 case 'speak':await say(String(a.text));return null;

 case 'shutdown':voiceRequested=false;voiceEpoch++;stopWake();clearVoiceTurn();if(voice)voice.terminate();await brain.close();native?.kill();if(shell)await killTree(shell);setTimeout(()=>process.exit(0),100).unref();return null;
 default:throw new Error('Unknown operation');}}
async function main(){
 store=new Store(path.join(dataDir,'brain.sqlite'));await store.ready;
 tools=new Tools(root,dataDir,store,nativeCall,cancelNative,fn=>{takeover=fn;});
 await tools.browser.initializeBridge();
 let planner:Planner=new MetaPlanner(metaTransport(store),store);
 if(process.env.AGENT_TEST==='1'&&process.env.AGENT_TEST_MODEL!=='live')planner={plan:async(task,_c,_t,signal)=>{if(process.env.AGENT_TEST_MODEL==='delayed'&&task.request==='delayed test task')await new Promise<void>((resolve,reject)=>{const timer=setTimeout(resolve,5000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('Cancelled'));},{once:true});});return {procedure:validateGraph({id:randomUUID(),version:1,title:'Fixture response',description:'Fixture only, no action performed',inputs:[],outputs:[],entry:'done',nodes:[{id:'done',kind:'return',label:'Reply',values:{},summary:'Test reply'}],origin:'fixture'}),inputs:{}};},reason:async()=>({})};
 const embeddingCache=fs.existsSync(path.join(root,'models','embeddings'))?path.join(root,'models','embeddings'):path.join(dataDir,'models');
 const retriever=new Retriever(store,embeddingCache,process.env.AGENT_TEST==='1',m=>emit('warning',m));
 brain=new Runtime(store,retriever,planner,tools,emit);await brain.initialize();tools.browser.onUserStop=()=>{void brain.cancel().then(()=>emit('taskCancelled',{message:'Browser access stopped. Your browser remains open.'})).catch(()=>{});};
 process.on('message',async(msg:any)=>{try{const result=await dispatchTracked(msg.op,msg.args||{});if(msg.id)process.send?.({id:msg.id,result});}catch(e:any){if(msg.id)process.send?.({id:msg.id,error:e.message||String(e)});}});
 process.on('disconnect',()=>{void brain.close().finally(()=>{stopWake();native?.kill();shell?.kill();process.exit(0);});});emit('ready',true);
}
main().catch(e=>{emit('fatal',e.message);process.exit(1);});
