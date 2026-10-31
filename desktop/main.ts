import {app,BrowserWindow,ipcMain,dialog,screen,globalShortcut,Tray,Menu,nativeImage,safeStorage,session} from 'electron';
import {fork,spawn,ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {defaults,sanitizeSettings,restorePosition,sanitizeMascotScale,mascotSize,fitMascotSize,clampPosition,resizeScaleFromDrag,MuonSettings,VoiceState,Point,Rectangle} from './settings';
import type {Question} from '../worker/brain/graph';
import {startTrainerServer,trainerPipeName} from './trainer';
import type {Server} from 'node:net';

app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
if(process.env.MUON_TEST_USER_DATA)app.setPath('userData',process.env.MUON_TEST_USER_DATA);
const instanceLocked=process.env.MUON_TEST_INSTANCE==='1'||app.requestSingleInstanceLock();
if(!instanceLocked){console.error('Muon is already running. Quit it from the tray and start it again to load the latest build.');app.quit();}
const initialBuildTime=(()=>{try{return fs.statSync(__filename).mtimeMs;}catch{return 0;}})();
let mainWindow:BrowserWindow|null=null, mascot:BrowserWindow|null=null, audioHost:BrowserWindow|null=null,tray:Tray|null=null,worker:ChildProcess|null=null;
let trainerServer:Server|null=null;
let quitting=false,quitReady=false,quitPending=false,settings:MuonSettings={...defaults},phase:VoiceState='idle',speechReturnPhase:VoiceState|null=null,taskStatus='Ready',hasQuestion=false,workerReady=false,audioReady=false,wakeReady=false,paused=false,settingsLoadError='';
let voiceQueue:string[]=[],ring:string[]=[],audioTimer:NodeJS.Timeout|null=null,connectionTimer:NodeJS.Timeout|null=null,idleTimer:NodeJS.Timeout|null=null,mascotSaveTimer:NodeJS.Timeout|null=null,mascotSizeSaveTimer:NodeJS.Timeout|null=null;
let mascotReady=false;
let activeQuestion:Question|null=null,questionExpanded=false,questionDeferred=false,questionVersion=0;
let questionError:{taskId:string;questionId:string;message:string;id:string}|null=null;
let questionDraft:{taskId:string;questionId:string;revision:number;source:string;sequence:number;values:Record<string,unknown>}|null=null;
const questionDraftSequences=new Map<string,number>();
let focusTimer:NodeJS.Timeout|null=null,chooser:{owner:BrowserWindow;mainFocused:boolean;watcher:ChildProcess|null}|null=null;
let menuOpen=false,menuMainFocused=false,lastMainFocused=false,focusQuestionOnReady=false;
let promptBase:Rectangle|null=null,promptTarget:Rectangle|null=null,promptContentHeight=0,promptLayout={spriteWidth:180,spriteHeight:188,cardTop:117};
let mascotSizeInfo={scale:defaults.mascotScale,effectiveScale:defaults.mascotScale,limited:false};
let mascotResize:{source:'slider';anchor:Point}|{source:'handle';anchor:Point;start:Point;startScale:number}|null=null;
let startupKey:string|undefined;let captureActive=false,activeCaptureId='';let captureWaiter:{requestId:string;resolve:()=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}|null=null;let devices:any={microphones:[],speakers:[]};let reconnects=0;let explicitlyStopping=false,voiceLifecycle=0,stoppingTask:Promise<void>|null=null;
let workerStarting:Promise<void>|null=null,workerFailures=0,mascotTopmostPending:Promise<void>|null=null;
const pending=new Map<string,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
const settingsFile=()=>path.join(app.getPath('userData'),'muon-settings.json');
const keyFile=()=>path.join(app.getPath('userData'),'muon-model-key.bin');
function saveSettings(){if(settingsLoadError)throw new Error('Settings could not be loaded; the existing file was preserved.');const file=settingsFile(),tmp=file+'.tmp';fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify(settings,null,2));fs.renameSync(tmp,file);}
function loadSettings(){try{if(!fs.existsSync(settingsFile())){settings={...defaults};return;}const saved=JSON.parse(fs.readFileSync(settingsFile(),'utf8'));if(!saved||typeof saved!=='object'||Array.isArray(saved))throw new Error('Invalid settings');settings=sanitizeSettings({...defaults,...saved});if(saved.ttsProviders!==undefined&&(!Array.isArray(saved.ttsProviders)||saved.ttsProviders.length!==settings.ttsProviders.length))settingsLoadError='Some saved voice providers could not be loaded. The existing settings file was preserved.';}catch{settings={...defaults};settingsLoadError='Muon could not load its saved settings. The existing settings file was preserved.';}}
function saveSettingsNow(){if(mascotSizeSaveTimer)clearTimeout(mascotSizeSaveTimer);mascotSizeSaveTimer=null;saveSettings();}
function scheduleMascotSizeSave(){if(mascotSizeSaveTimer)clearTimeout(mascotSizeSaveTimer);mascotSizeSaveTimer=setTimeout(()=>{mascotSizeSaveTimer=null;try{saveSettings();}catch(error:any){emitMain('warning','Could not save mascot size: '+String(error?.message||error));}},400);}
function loadKey(){try{if(fs.existsSync(keyFile())&&safeStorage.isEncryptionAvailable())startupKey=safeStorage.decryptString(fs.readFileSync(keyFile()));}catch{startupKey=undefined;}}
const ttsKeyFile=(id:string)=>path.join(app.getPath('userData'),`muon-tts-${id}.bin`);
function ttsKey(id:string){try{return safeStorage.isEncryptionAvailable()?safeStorage.decryptString(fs.readFileSync(ttsKeyFile(id))):'';}catch{return '';}}
function settingsProblem(){if(settingsLoadError)return settingsLoadError;if(settings.voiceId.startsWith('tts:')){const provider=settings.ttsProviders.find(p=>`tts:${p.id}`===settings.voiceId);if(!provider)return 'The selected voice provider is unavailable. Choose a voice in Settings.';if(!ttsKey(provider.id))return 'The selected voice API key is unavailable. Edit its provider in Settings.';}return '';}
function voiceConfig(){const provider=settings.ttsProviders.find(p=>`tts:${p.id}`===settings.voiceId);return {pauseMs:settings.pauseMs,endPhrases:settings.endPhrases,voiceId:settings.voiceId,provider:provider?{...provider,key:ttsKey(provider.id)}:null};}
function configureVoice(){fire('voiceConfigure',voiceConfig());}
function emitMain(event:string,data:any){if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('agent:event',{event,data});}
function emitQuestionDraft(){for(const window of [mainWindow,mascot])if(window&&!window.isDestroyed())window.webContents.send('muon:question-draft',questionDraft);}
function mainQuestionFocused(){return !!mainWindow&&!mainWindow.isDestroyed()&&(mainWindow.isFocused()||menuOpen&&menuMainFocused||!!chooser&&chooser.owner===mainWindow&&chooser.mainFocused);}
function questionIndicator(){return !!activeQuestion&&questionDeferred&&!mainQuestionFocused();}
function emitMascot(){if(mascot&&!mascot.isDestroyed())mascot.webContents.send('muon:state',{phase,hasQuestion,questionIndicator:questionIndicator(),question:activeQuestion,questionError,questionExpanded,promptLayout,mode:settings.activation});}
function emitAudio(type:string,data:any={}){if(audioHost&&!audioHost.isDestroyed())audioHost.webContents.send('muon:audio',{type,...data});}
function state(voiceState:VoiceState,detail?:string){phase=voiceState;emitMascot();emitMain('muonState',{phase,taskStatus,hasQuestion,detail:detail||''});}
function clearTimers(){if(audioTimer)clearInterval(audioTimer);if(connectionTimer)clearTimeout(connectionTimer);if(idleTimer)clearTimeout(idleTimer);audioTimer=null;connectionTimer=null;idleTimer=null;}
function fire(op:string,args:any={}){if(worker&&worker.connected)worker.send({id:'',op,args});}
function rejectCaptureWaiter(error:Error){const waiter=captureWaiter;if(!waiter)return;captureWaiter=null;clearTimeout(waiter.timer);waiter.reject(error);}
function captureMicrophone(waitForReady=false):Promise<void>{
 const requestId=randomUUID();activeCaptureId=requestId;captureActive=false;
 if(!waitForReady){emitAudio('capture',{deviceId:settings.microphoneId,requestId});return Promise.resolve();}
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{if(captureWaiter?.requestId!==requestId)return;captureWaiter=null;activeCaptureId='';captureActive=false;emitAudio('stopCapture');reject(new Error('Microphone did not start. Check microphone permission and the selected input device, then try again.'));},12000);
  captureWaiter={requestId,resolve,reject,timer};emitAudio('capture',{deviceId:settings.microphoneId,requestId});
 });
}
function stopMicrophone(){activeCaptureId='';captureActive=false;rejectCaptureWaiter(new Error('Voice start was cancelled.'));emitAudio('stopCapture');}
function startWorker():Promise<void>{
 if(worker&&worker.connected&&workerReady)return Promise.resolve();if(workerStarting)return workerStarting;
 workerReady=false;
 workerStarting=new Promise<void>((resolve,reject)=>{
 worker=fork(path.join(app.getAppPath(),'dist','worker','index.cjs'),[],{cwd:app.getAppPath(),env:{...process.env,...(startupKey?{MODEL_API_KEY:startupKey}:{}),AGENT_ROOT:app.getAppPath(),AGENT_DATA:path.join(app.getPath('userData'),'runtime')},stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
 const running=worker;
 let settled=false;const startupTimer=setTimeout(()=>{if(!settled){settled=true;reject(new Error('Agent worker startup timed out.'));running.kill();}},30000);
 running.stderr?.on('data',(chunk:Buffer)=>{const message=chunk.toString().trim();if(message)console.error('[agent-worker]',message.slice(0,1000));});
 running.on('message',(m:any)=>{
  if(worker!==running)return;
  if(m.id){const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.result);}return;}
  if(!m.event)return;
  if(m.event==='fatal'){const message=String(m.data||'Agent startup failed.');if(!settled){settled=true;clearTimeout(startupTimer);reject(new Error(message));}emitMain('warning',message);return;}
  if(m.event==='ready'){workerReady=true;workerFailures=0;if(!settled){settled=true;clearTimeout(startupTimer);resolve();}const version=questionVersion;void call('state').then(s=>{if(worker===running&&questionVersion===version){const q=s.currentTask?.status==='waiting'?s.currentTask.question:null;setPendingQuestion(q);emitMain('question',q);}}).catch(()=>{});emitMain('ready',true);configureVoice();if(audioReady)fire('audioHostReady',{ready:true});if(audioReady&&settings.activation==='wake'&&!paused)startWake().catch(showError);return;}
  if(m.event==='voicePlayback'){emitAudio('play',{...m.data,speakerId:settings.speakerId,volume:settings.volume});return;}
  if(m.event==='voiceCancelPlayback'){emitAudio('stopPlayback');return;}
  if(m.event==='wakeReady'){wakeReady=true;if(phase==='wake')captureMicrophone().catch(showError);return;}
  if(m.event==='wakeDetected'){if(phase==='wake'&&!paused)beginVoice('wake').catch(showError);return;}
  if(m.event==='wakeError'){wakeReady=false;if(phase==='wake'){emitAudio('stopCapture');captureActive=false;state('error',String(m.data));}emitMain('warning',String(m.data));return;}
  if(m.event==='voice'&&m.data==='listening'){if(phase!=='connecting')return;reconnects=0;if(connectionTimer)clearTimeout(connectionTimer);connectionTimer=null;state('listening');startPump();armIdle();}
  if(m.event==='voice'&&m.data==='stopped'){
   if(phase==='connecting'||phase==='listening'){clearTimers();voiceQueue=[];if(!explicitlyStopping&&reconnects<1){reconnects++;state('idle');beginVoice('retry').catch(showError);}else if(!explicitlyStopping){showError(new Error('Voice connection ended. Try again.'));} }return;
  }
  if(m.event==='voiceProcessing'){if(m.data){state('processing');clearIdle();}else if(phase==='processing')state('listening');}
  if(m.event==='voiceSpeaking'){
   if(m.data){if(phase!=='speaking')speechReturnPhase=phase;clearIdle();if(phase==='wake'){fire('wakeStop');wakeReady=false;stopMicrophone();}state('speaking');}
   else if(phase==='speaking'){
    const previous=speechReturnPhase;speechReturnPhase=null;
    if(previous==='wake'&&!paused){state('idle');startWake().catch(showError);}
    else if(previous==='listening'){state('listening');armIdle();}
    else state(previous&&previous!=='speaking'?previous:paused?'muted':'idle');
   }else speechReturnPhase=null;
  }
  if(m.event==='voiceTurnComplete'){finishTurn().catch(showError);return;}
  if(m.event==='question'){questionVersion++;setPendingQuestion(m.data||null);}
  if(m.event==='questionError'){if(activeQuestion?.id!==m.data?.questionId||activeQuestion?.taskId!==m.data?.taskId)return;questionError={...m.data,id:randomUUID()};emitMascot();emitMain('questionError',questionError);return;}
  if(m.event==='status'){taskStatus=String(m.data?.text||'Ready');emitMascot();}
  emitMain(m.event,m.data);
 });
 running.on('error',(error)=>{console.error('[agent-worker] process error:',error.message);if(!settled){settled=true;clearTimeout(startupTimer);reject(new Error('Agent worker could not start: '+error.message));}});
 running.on('exit',(code,signal)=>{if(worker!==running){if(!settled){settled=true;clearTimeout(startupTimer);reject(new Error(`Agent worker exited during startup (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`));}return;}worker=null;workerReady=false;questionVersion++;setPendingQuestion(null);emitMain('question',null);if(workerStarting)workerStarting=null;if(!settled){settled=true;clearTimeout(startupTimer);reject(new Error(`Agent worker exited during startup (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`));}for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error(`Agent worker stopped (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`));}pending.clear();if(!quitting){clearTimers();emitAudio('stopCapture');captureActive=false;state('error','Agent stopped');emitMain('warning',`Agent worker stopped (code ${code ?? 'unknown'}). It will restart on the next request.`);}});
 });workerStarting=workerStarting.finally(()=>{workerStarting=null;});return workerStarting;
}
async function call(op:string,args:any={}):Promise<any>{if(!worker||!workerReady){if(workerFailures>=3)workerFailures=0;try{await startWorker();}catch(e){workerFailures++;throw e;}}const target=worker;if(!target?.connected)throw new Error('Agent worker is not connected.');const id=randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Operation timed out.'));},300000);pending.set(id,{resolve,reject,timer});try{target.send({id,op,args},error=>{if(error){clearTimeout(timer);pending.delete(id);reject(new Error('Could not send request to agent worker: '+error.message));}});}catch(error:any){clearTimeout(timer);pending.delete(id);reject(error);}});}
function showError(error:any){voiceLifecycle++;speechReturnPhase=null;clearTimers();voiceQueue=[];fire('voiceStop');fire('wakeStop');stopMicrophone();state('error',String(error?.message||error));emitMain('warning',String(error?.message||error));}
function clearIdle(){if(idleTimer)clearTimeout(idleTimer);idleTimer=null;}
function armIdle(){clearIdle();idleTimer=setTimeout(()=>{if(phase==='listening')finishTurn().catch(showError);},25000);}
async function startWake(){
 clearTimers();voiceQueue=[];ring=[];wakeReady=false;
 if(settings.activation!=='wake'||paused){stopMicrophone();state(paused?'muted':'idle');return;}
 if(!audioReady||!workerReady)return;
 state('wake');configureVoice();await call('wakeStart',{sensitivity:settings.wakeSensitivity});
}
async function beginVoice(trigger:'tap'|'wake'|'retry'){
 if(stoppingTask)await stoppingTask;const lifecycle=voiceLifecycle;
 if(!audioReady)throw new Error('Audio input is still starting. Please try again shortly.');if(!workerReady)await startWorker();if(lifecycle!==voiceLifecycle)return;
 if(phase==='processing'||phase==='speaking'||phase==='connecting'||phase==='listening')return;
 if(trigger!=='retry')reconnects=0;paused=false;clearTimers();explicitlyStopping=false;
 const buffered=trigger==='wake'?ring.slice(-10):[];ring=[];voiceQueue=buffered;fire('wakeStop');wakeReady=false;state('connecting');
 try{
  await captureMicrophone(true);if(lifecycle!==voiceLifecycle)return;
  configureVoice();
  await call('voiceStart');if(lifecycle!==voiceLifecycle){fire('voiceStop');return;}
  connectionTimer=setTimeout(()=>{if(phase==='connecting')showError(new Error('Voice connection timed out.'));},25000);
 }catch(error){if(lifecycle===voiceLifecycle)throw error;}
}
function startPump(){if(audioTimer)clearInterval(audioTimer);audioTimer=setInterval(()=>{if(!['listening','processing','speaking'].includes(phase))return;const frame=voiceQueue.shift();if(frame)fire('voiceAudio',{base64:frame});},80);}
async function finishTurn(){
 const lifecycle=++voiceLifecycle;clearTimers();voiceQueue=[];explicitlyStopping=true;await call('voiceStop');if(lifecycle!==voiceLifecycle)return;explicitlyStopping=false;
 if(settings.activation==='wake'&&!paused)await startWake();else {stopMicrophone();state(paused?'muted':'idle');}
}
async function pauseListening(){paused=true;const lifecycle=++voiceLifecycle;clearTimers();voiceQueue=[];ring=[];explicitlyStopping=true;fire('wakeStop');stopMicrophone();await call('voiceStop');if(lifecycle===voiceLifecycle)state('muted');}
function stopTask():Promise<void>{
 if(stoppingTask)return stoppingTask;
 voiceLifecycle++;speechReturnPhase=null;clearTimers();voiceQueue=[];ring=[];explicitlyStopping=true;emitAudio('stopPlayback');stopMicrophone();
 const task=(async()=>{
  await call('stop');taskStatus='Ready';emitMascot();
  if(settings.activation==='wake'&&!paused){explicitlyStopping=false;await startWake();}
  else state(paused?'muted':'idle');
  const message=paused?'Task cancelled. Listening is paused; click Talk to resume.':phase==='error'?'Task cancelled. Muon needs attention before it can listen.':phase==='wake'?'Task cancelled. Say “Hey Muon” or click Talk to continue.':'Task cancelled. Ready for a new instruction.';
  emitMain('taskCancelled',{message});
 })();stoppingTask=task;
 task.finally(()=>{if(stoppingTask===task)stoppingTask=null;}).catch(()=>{});return task;
}
function updateMenu(){
 const items:Electron.MenuItemConstructorOptions[]=[{label:'Open Muon',click:()=>showMain()},{label:'Settings',click:()=>showMain('settings')},{label:'Answer pending question',visible:!!activeQuestion,click:()=>answerPendingQuestion()},{label:'Show mascot',type:'checkbox',checked:settings.mascotVisible,click:item=>{try{setMascotVisible(item.checked);}catch(error:any){emitMain('warning','Could not save mascot visibility: '+String(error?.message||error));updateMenu();}}},{type:'separator'},{label:'Talk',click:()=>beginVoice('tap').catch(showError)},{label:'Pause listening',click:()=>pauseListening().catch(showError)},{label:'Stop task',click:()=>stopTask().catch(showError)},{type:'separator'},{label:'Quit',click:()=>{quitting=true;app.quit();}}];
 const create=()=>{const menu=Menu.buildFromTemplate(items);menu.on('menu-will-show',()=>{menuMainFocused=!!mainWindow&&!mainWindow.isDestroyed()&&(mainWindow.isFocused()||!!focusTimer&&lastMainFocused);menuOpen=true;});menu.on('menu-will-close',()=>{menuOpen=false;menuMainFocused=false;scheduleQuestionRoute();});return menu;};tray?.setContextMenu(create());return create();
}
function setMascotVisible(visible:boolean){
 settings={...settings,mascotVisible:visible};saveSettingsNow();
 if(mascot&&!mascot.isDestroyed()){if(visible&&mascotReady){applyMascotGeometry();mascot.showInactive();ensureMascotTopmost();emitMascot();}else if(!visible){mascotResize=null;if(questionExpanded){questionDeferred=true;collapseQuestion();}mascot.hide();}}
 emitMain('settings',settings);updateMenu();
}
function showMain(view?:string){if(!mainWindow||mainWindow.isDestroyed())return;mainWindow.setSkipTaskbar(false);mainWindow.show();mainWindow.focus();if(view)mainWindow.webContents.send('muon:navigate',view);}
function hideMain(){if(!mainWindow||mainWindow.isDestroyed())return;mainWindow.hide();mainWindow.setSkipTaskbar(true);}
function displayForMascot(bounds:Rectangle|null){
 const primary=screen.getPrimaryDisplay();if(!bounds)return {display:primary,intersects:false};
 let display=primary,overlap=0;
 for(const candidate of screen.getAllDisplays()){
  const d=candidate.bounds,width=Math.max(0,Math.min(bounds.x+bounds.width,d.x+d.width)-Math.max(bounds.x,d.x)),height=Math.max(0,Math.min(bounds.y+bounds.height,d.y+d.height)-Math.max(bounds.y,d.y));
  if(width*height>overlap){overlap=width*height;display=candidate;}
 }
 return {display,intersects:overlap>0};
}
function mascotAnchor():Point {if(questionExpanded&&promptBase){capturePromptMovement();return {x:promptBase.x+promptBase.width,y:promptBase.y+promptBase.height};}const b=mascot!.getBounds();return {x:b.x+b.width,y:b.y+b.height};}
function capturePromptMovement(){
 if(!questionExpanded||!promptBase||!promptTarget||!mascot||mascot.isDestroyed())return;
 const b=mascot.getBounds(),dx=b.x-promptTarget.x,dy=b.y-promptTarget.y;
 if(Math.abs(dx)>1||Math.abs(dy)>1){promptBase={...promptBase,x:promptBase.x+dx,y:promptBase.y+dy};settings={...settings,mascotPosition:{x:promptBase.x,y:promptBase.y}};}
 promptTarget=b;
}
function applyPromptGeometry(anchor?:Point,reset=false){
 if(!mascot||mascot.isDestroyed()||!promptBase)return;
 capturePromptMovement();const match=reset?{display:screen.getPrimaryDisplay(),intersects:false}:displayForMascot(promptBase),area=match.display.workArea;
 const fitted=fitMascotSize(settings.mascotScale,area),size={width:fitted.width,height:fitted.height};
 const desired=reset||!match.intersects?{x:area.x+area.width-size.width-20,y:area.y+area.height-size.height-20}:anchor?{x:anchor.x-size.width,y:anchor.y-size.height}:promptBase;
 promptBase={...clampPosition(desired,area,size),...size};settings={...settings,mascotPosition:{x:promptBase.x,y:promptBase.y}};
 const ratio=Math.min(1,area.width/size.width,Math.max(1,area.height*.4)/size.height),spriteWidth=Math.max(1,Math.round(size.width*ratio)),spriteHeight=Math.max(1,Math.round(size.height*ratio)),cardTop=Math.round(spriteHeight*.62);
 const options=activeQuestion?.choices?.length||activeQuestion?.options?.length||(activeQuestion?.outputType==='boolean'?2:0),rows=activeQuestion?.outputType==='boolean'&&!activeQuestion?.choices?.length&&!activeQuestion?.options?.length?1:options;
 const lines=Math.max(1,Math.ceil((activeQuestion?.question.length||0)/38)),formSpace=activeQuestion?.inputSchema?180:options?0:50,estimate=145+lines*20+rows*48+formSpace+(options&&activeQuestion?.allowOther!==false?48:0)+(activeQuestion?.inputHint==='file'||activeQuestion?.inputHint==='folder'?50:0),cardHeight=Math.max(170,Math.min(520,promptContentHeight||estimate));
 const width=Math.min(area.width,Math.max(360,spriteWidth)),height=Math.min(area.height,cardTop+cardHeight+5),position=clampPosition({x:promptBase.x+(size.width-width)/2,y:promptBase.y},area,{width,height});
 const target={...position,width,height},before=mascot.getBounds();promptLayout={spriteWidth,spriteHeight,cardTop};
 if(Math.abs(before.x-target.x)>1||Math.abs(before.y-target.y)>1||Math.abs(before.width-target.width)>1||Math.abs(before.height-target.height)>1)mascot.setBounds(target);
 promptTarget=mascot.getBounds();mascotSizeInfo={scale:settings.mascotScale,effectiveScale:Math.round(fitted.effectiveScale*ratio),limited:fitted.limited||ratio<1};
 emitMain('mascotSize',mascotSizeInfo);emitMascot();
}
function collapseQuestion(){
 if(questionExpanded&&mascot&&!mascot.isDestroyed()){
  capturePromptMovement();questionExpanded=false;mascotResize=null;
  if(promptBase){settings={...settings,mascotPosition:{x:promptBase.x,y:promptBase.y}};mascot.setBounds(promptBase);}
  promptBase=null;promptTarget=null;mascot.flashFrame(false);mascot.setFocusable(false);mascot.setSkipTaskbar(true);applyMascotGeometry();
  try{saveSettingsNow();}catch(error:any){emitMain('warning','Could not save mascot position: '+String(error?.message||error));}
 }
 emitMascot();
 if(mascot&&!mascot.isDestroyed()){if(settings.mascotVisible||questionIndicator())mascot.showInactive();else mascot.hide();}
}
function ensureMascotTopmost(){
 if(process.platform!=='win32'||!mascot||mascot.isDestroyed()||mascot.isAlwaysOnTop()||mascotTopmostPending)return;
 const target=mascot,handle=target.getNativeWindowHandle(),value=handle.length>=8?Number(handle.readBigUInt64LE()):handle.readUInt32LE();
 if(!Number.isSafeInteger(value)||value<=0)return;
 mascotTopmostPending=call('muonPromptTopmost',{handle:value}).then(result=>{if(!result?.topmost&&mascot===target&&!target.isDestroyed()&&target.isVisible())emitMain('warning','Windows could not keep Muon above other windows.');}).catch((error:any)=>{if(mascot===target&&!target.isDestroyed()&&target.isVisible())emitMain('warning','Windows could not keep Muon above other windows: '+String(error?.message||error));}).finally(()=>{mascotTopmostPending=null;});
}
function openPendingQuestion(focus=true){
 if(!activeQuestion||!mascot||mascot.isDestroyed())return;
 if(!mascotReady){emitMascot();return;}
 if(!questionExpanded){promptBase=mascot.getBounds();promptTarget=null;questionExpanded=true;}
 applyPromptGeometry();mascot.setFocusable(true);mascot.setSkipTaskbar(true);mascot.setAlwaysOnTop(true,'floating');if(focus){mascot.show();mascot.focus();}else mascot.showInactive();emitMascot();
 const id=activeQuestion.id;
 ensureMascotTopmost();
 if(focus)setTimeout(()=>{if(!activeQuestion||activeQuestion.id!==id||!questionExpanded||!mascot||mascot.isDestroyed())return;if(!mascot.isFocused()){try{tray?.displayBalloon({title:'Muon needs input',content:'Select the Muon prompt or the tray menu to answer.'});}catch{}mascot.flashFrame(true);}},300);
}
function routeQuestion(reason:'arrival'|'focus'|'handoff'|'explicit'|'ready'){
 if(quitting||!mascot||mascot.isDestroyed())return;
 if(!mascotReady){if(reason==='arrival'||reason==='explicit')focusQuestionOnReady=!!activeQuestion&&!mainQuestionFocused();else if(reason==='focus'||reason==='handoff')focusQuestionOnReady=false;return;}
 if(!activeQuestion||mainQuestionFocused()||questionDeferred){collapseQuestion();return;}
 if(!questionExpanded)openPendingQuestion(reason==='arrival'||reason==='explicit'||reason==='ready'&&focusQuestionOnReady);else emitMascot();
}
function scheduleQuestionRoute(){if(focusTimer)clearTimeout(focusTimer);focusTimer=setTimeout(()=>{focusTimer=null;if(!menuOpen)lastMainFocused=!!mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isFocused();routeQuestion('handoff');},100);}
function answerPendingQuestion(){if(!activeQuestion)return;if(mainQuestionFocused()){showMain();return;}questionDeferred=false;routeQuestion('explicit');}
function watchChooserFocus(current:NonNullable<typeof chooser>){
 if(process.platform!=='win32'||current.owner!==mainWindow||!mainWindow||mainWindow.isDestroyed())return;
 const buffer=mainWindow.getNativeWindowHandle(),handle=buffer.length>=8?Number(buffer.readBigUInt64LE()):buffer.readUInt32LE();if(!Number.isSafeInteger(handle)||handle<=0)return;
 const env:Record<string,string>={PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'};for(const key of ['PATH','SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES','PROGRAMFILES(X86)'])if(process.env[key])env[key]=process.env[key]!;
 const child=spawn('python',['-u',path.join(app.getAppPath(),'python','question_focus.py'),String(handle),String(process.pid)],{cwd:app.getAppPath(),env,windowsHide:true,stdio:['ignore','pipe','ignore']});current.watcher=child;let partial='',reported=false;
 child.stdout?.on('data',(data:Buffer)=>{partial+=data.toString();let end:number;while((end=partial.indexOf('\n'))>=0){const value=partial.slice(0,end).trim();partial=partial.slice(end+1);if(chooser===current&&(value==='0'||value==='1')){current.mainFocused=value==='1';routeQuestion('handoff');}}});
 const failed=()=>{if(!reported&&chooser===current&&!quitting){reported=true;emitMain('warning','Muon could not track focus while the chooser is open. Close the chooser to restore automatic question placement.');}};
 child.on('error',failed);child.on('exit',(code,signal)=>{if(current.watcher===child)current.watcher=null;if(code!==0||signal)failed();});
}
function setPendingQuestion(question:Question|null){
 const changed=question?.id!==activeQuestion?.id||question?.taskId!==activeQuestion?.taskId;if(changed){promptContentHeight=0;questionError=null;questionDraftSequences.clear();questionDraft=question?{taskId:question.taskId,questionId:question.id,revision:0,source:'',sequence:0,values:{}}:null;emitQuestionDraft();}activeQuestion=question;hasQuestion=!!question;
 if(changed)questionDeferred=false;routeQuestion(changed?'arrival':'focus');emitMascot();
 updateMenu();
}
function applyMascotGeometry(anchor?:Point,reset=false){
 if(!mascot||mascot.isDestroyed())return;
 if(questionExpanded){applyPromptGeometry(anchor,reset);return;}
 const before=mascot.getBounds(),match=reset?{display:screen.getPrimaryDisplay(),intersects:false}:displayForMascot(before),area=match.display.workArea;
 const fitted=fitMascotSize(settings.mascotScale,area),size={width:fitted.width,height:fitted.height};
 const desired=reset||!match.intersects?{x:area.x+area.width-size.width-20,y:area.y+area.height-size.height-20}:anchor?{x:anchor.x-size.width,y:anchor.y-size.height}:{x:before.x,y:before.y};
 const target={...clampPosition(desired,area,size),...size};
 if(Math.abs(before.x-target.x)>1||Math.abs(before.y-target.y)>1||Math.abs(before.width-target.width)>1||Math.abs(before.height-target.height)>1)mascot.setBounds(target);
 const actual=mascot.getBounds();settings={...settings,mascotPosition:{x:actual.x,y:actual.y}};
 mascotSizeInfo={scale:settings.mascotScale,effectiveScale:fitted.effectiveScale,limited:fitted.limited};emitMain('mascotSize',mascotSizeInfo);
}
function setMascotScale(value:number,commit:boolean,anchor:Point){
 settings={...settings,mascotScale:sanitizeMascotScale(value)};applyMascotGeometry(anchor);
 if(commit)saveSettingsNow();else scheduleMascotSizeSave();
}
function createWindows(){
 const root=app.getAppPath(),preload=path.join(__dirname,'preload.cjs');
 const common={preload,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false};
 mainWindow=new BrowserWindow({width:1080,height:740,minWidth:760,minHeight:560,show:false,title:'Muon',backgroundColor:'#f7f8fc',webPreferences:common});
 mainWindow.setMenuBarVisibility(false);mainWindow.webContents.once('did-finish-load',()=>{if(settingsLoadError)emitMain('warning',settingsLoadError);});mainWindow.loadFile(path.join(root,'dist','ui','index.html'));mainWindow.once('ready-to-show',()=>{mainWindow?.center();mainWindow?.show();});
 mainWindow.on('focus',()=>{lastMainFocused=true;if(focusTimer)clearTimeout(focusTimer);focusTimer=null;routeQuestion('focus');});mainWindow.on('blur',scheduleQuestionRoute);mainWindow.on('show',scheduleQuestionRoute);mainWindow.on('hide',scheduleQuestionRoute);
 mainWindow.on('minimize',()=>{hideMain();});mainWindow.on('close',e=>{if(!quitting){e.preventDefault();hideMain();}});
 const preferred=mascotSize(settings.mascotScale),initial=settings.mascotPosition?{...settings.mascotPosition,...preferred}:null,match=displayForMascot(initial),fitted=fitMascotSize(settings.mascotScale,match.display.workArea),size={width:fitted.width,height:fitted.height};
 const pos=restorePosition(match.intersects?settings.mascotPosition:null,[match.display.workArea],size);mascotSizeInfo={scale:settings.mascotScale,effectiveScale:fitted.effectiveScale,limited:fitted.limited};
 mascot=new BrowserWindow({...size,...pos,show:false,transparent:true,frame:false,resizable:false,hasShadow:false,alwaysOnTop:true,skipTaskbar:true,focusable:false,title:'Muon mascot',webPreferences:common});
 mascot.on('focus',()=>mascot?.flashFrame(false));
 mascot.setAlwaysOnTop(true,'floating');mascot.loadFile(path.join(root,'dist','ui','mascot.html'));mascot.once('ready-to-show',()=>{mascotReady=true;applyMascotGeometry();routeQuestion('ready');if(mascot?.isVisible())ensureMascotTopmost();emitMascot();});
 mascot.on('move',()=>{if(mascotSaveTimer)clearTimeout(mascotSaveTimer);mascotSaveTimer=setTimeout(()=>{mascotSaveTimer=null;if(!mascot||mascot.isDestroyed())return;if(questionExpanded)capturePromptMovement();else if(!mascotResize)applyMascotGeometry();else {const b=mascot.getBounds();settings={...settings,mascotPosition:{x:b.x,y:b.y}};}try{saveSettingsNow();}catch(error:any){emitMain('warning','Could not save mascot position: '+String(error?.message||error));}},400);});
 const adjust=()=>{mascotResize=null;applyMascotGeometry();scheduleMascotSizeSave();};
 screen.on('display-added',adjust);screen.on('display-removed',adjust);screen.on('display-metrics-changed',adjust);
 audioHost=new BrowserWindow({show:false,title:'Muon audio',webPreferences:common});audioHost.loadFile(path.join(root,'dist','ui','audio.html'));
 const icon=nativeImage.createFromPath(path.join(root,'dist','ui','muon-mascot.png')).resize({width:32,height:32});tray=new Tray(icon);tray.setToolTip('Muon');updateMenu();tray.on('double-click',()=>showMain());tray.on('click',()=>showMain());
}
function registerIpc(){
 session.defaultSession.setPermissionRequestHandler((_wc,permission,callback)=>callback(permission==='media'||permission==='speaker-selection'));
 ipcMain.handle('agent:call',(_e,op,args)=>{if(['muonPromptTopmost','voiceConfigure','ttsTest','questionErrorSpeech'].includes(op))throw new Error('This operation is internal.');return call(op,args);});
 ipcMain.handle('agent:choose',async(e,kind)=>{if(kind!=='file'&&kind!=='folder')throw new Error('Choose a file or folder.');if(chooser)throw new Error('Finish the open file or folder chooser first.');const owner=BrowserWindow.fromWebContents(e.sender)||mainWindow!;const current:{owner:BrowserWindow;mainFocused:boolean;watcher:ChildProcess|null}={owner,mainFocused:owner===mainWindow&&owner.isFocused(),watcher:null};chooser=current;watchChooserFocus(current);try{const r=await dialog.showOpenDialog(owner,{properties:kind==='folder'?['openDirectory']:['openFile']});return r.canceled?'':r.filePaths[0];}finally{if(chooser===current)chooser=null;current.watcher?.kill();current.watcher=null;scheduleQuestionRoute();}});
 ipcMain.handle('muon:state',()=>({settings,settingsError:settingsProblem(),mascotSize:mascotSizeInfo,phase,taskStatus,hasQuestion,questionIndicator:questionIndicator(),question:activeQuestion,questionError,questionDraft,questionExpanded,promptLayout,workerReady,audioReady,captureActive,devices}));
 ipcMain.handle('muon:settings',async(_e,patch:Partial<MuonSettings>)=>{
  if(settingsLoadError)throw new Error('Settings could not be loaded; the existing file was preserved.');
  const before=settings;const next=sanitizeSettings({...settings,...patch});
  if(next.startOnLogin!==before.startOnLogin){const options:any={openAtLogin:next.startOnLogin};if(!app.isPackaged){options.path=process.execPath;options.args=[app.getAppPath()];}app.setLoginItemSettings(options);const observed=app.getLoginItemSettings(options);if(observed.openAtLogin!==next.startOnLogin)throw new Error('Windows could not update startup behavior.');}
  const anchor=mascot&&!mascot.isDestroyed()?mascotAnchor():undefined;settings=next;if(next.mascotScale!==before.mascotScale){mascotResize=null;applyMascotGeometry(anchor);}if(next.mascotVisible!==before.mascotVisible){setMascotVisible(next.mascotVisible);}else saveSettingsNow();configureVoice();
  emitAudio('settings',{settings});emitMain('settings',settings);emitMascot();updateMenu();
  if(before.activation!==settings.activation||before.microphoneId!==settings.microphoneId||before.wakeSensitivity!==settings.wakeSensitivity){paused=false;await pauseListening();paused=false;explicitlyStopping=false;if(settings.activation==='wake')await startWake();else state('idle');}
  return settings;
 });
 ipcMain.handle('muon:key',async(_e,key:string)=>{const clean=String(key||'').trim();if(!clean)throw new Error('Enter an API key.');if(!safeStorage.isEncryptionAvailable())throw new Error('Windows encryption is unavailable.');fs.writeFileSync(keyFile(),safeStorage.encryptString(clean));startupKey=clean;await call('setModelKey',{key:clean});return {configured:true};});
 ipcMain.handle('muon:tts-save',async(_e,value:any)=>{
  if(settingsLoadError)throw new Error('Settings could not be loaded; the existing file was preserved.');
  const id=String(value.id||randomUUID());if(!/^[a-zA-Z0-9-]{1,80}$/.test(id))throw new Error('Invalid provider ID.');
  const name=String(value.name||'').trim(),baseUrl=String(value.baseUrl||'').trim().replace(/\/+$/,''),model=String(value.model||'').trim(),voice=String(value.voice||'').trim(),key=String(value.key||'').trim();
  let url:URL;try{url=new URL(baseUrl);}catch{throw new Error('Enter a valid base URL.');}if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','::1'].includes(url.hostname)))throw new Error('Use HTTPS for remote providers.');
  if(url.username||url.password||url.search||url.hash||!name||!model||!voice)throw new Error('Enter a name, base URL, model and voice.');
  if(key){if(!safeStorage.isEncryptionAvailable())throw new Error('Windows encryption is unavailable.');fs.writeFileSync(ttsKeyFile(id),safeStorage.encryptString(key));}
  if(!ttsKey(id))throw new Error('Enter an API key.');
  settings=sanitizeSettings({...settings,ttsProviders:[...settings.ttsProviders.filter(p=>p.id!==id),{id,name,baseUrl,model,voice}]});saveSettingsNow();configureVoice();emitMain('settings',settings);return settings;
 });
 ipcMain.handle('muon:tts-remove',(_e,id:string)=>{if(settingsLoadError)throw new Error('Settings could not be loaded; the existing file was preserved.');if(!settings.ttsProviders.some(p=>p.id===id))throw new Error('Provider not found.');settings={...settings,ttsProviders:settings.ttsProviders.filter(p=>p.id!==id),voiceId:settings.voiceId===`tts:${id}`?'':settings.voiceId};try{fs.unlinkSync(ttsKeyFile(id));}catch{}saveSettingsNow();configureVoice();emitMain('settings',settings);return settings;});
 ipcMain.handle('muon:tts-test',async(_e,id:string)=>{const provider=settings.ttsProviders.find(p=>p.id===id);if(!provider)throw new Error('Provider not found.');return call('ttsTest',{provider:{...provider,key:ttsKey(id)}});});
 ipcMain.handle('muon:voices',()=>call('voiceList'));
 ipcMain.handle('muon:talk',async()=>{try{return await beginVoice('tap');}catch(error){showError(error);throw error;}});
 ipcMain.handle('muon:pause',()=>pauseListening());
 ipcMain.handle('muon:stop',()=>stopTask());
 ipcMain.handle('muon:open',(_e,view)=>showMain(view));
 ipcMain.handle('muon:menu',()=>{if(mascot)updateMenu().popup({window:mascot});});
 ipcMain.handle('muon:question-later',e=>{if(e.sender!==mascot?.webContents||!activeQuestion)return;questionDeferred=true;collapseQuestion();});
 ipcMain.handle('muon:question-open',e=>{if(e.sender!==mascot?.webContents&&e.sender!==mainWindow?.webContents)return;answerPendingQuestion();});
 ipcMain.handle('muon:question-error-speech',(e,value)=>{if(e.sender!==mascot?.webContents&&e.sender!==mainWindow?.webContents)return;const q=activeQuestion;if(!q||q.id!==value?.questionId||q.taskId!==value?.taskId)return;fire('questionErrorSpeech',{taskId:q.taskId,questionId:q.id,message:String(value?.message||'').slice(0,1000)});});
 ipcMain.on('muon:question-draft',(e,value)=>{
  if(e.sender!==mascot?.webContents&&e.sender!==mainWindow?.webContents)return;
  const q=activeQuestion,draft=questionDraft;if(!q||!draft||value?.taskId!==q.taskId||value?.questionId!==q.id||typeof value?.source!=='string'||value.source.length>100||!Number.isSafeInteger(value.sequence)||value.sequence<1||!value.patch||typeof value.patch!=='object'||Array.isArray(value.patch))return;
  const key=`${e.sender.id}:${value.source}`,previous=questionDraftSequences.get(key)||0;if(value.sequence<=previous)return;
  const allowed=['raw','other','selected','error','anyType','otherType','otherStructured','structured'],patch=Object.fromEntries(Object.entries(value.patch).filter(([name])=>allowed.includes(name)));if(!Object.keys(patch).length)return;
  questionDraftSequences.set(key,value.sequence);questionDraft={...draft,revision:draft.revision+1,source:value.source,sequence:value.sequence,values:{...draft.values,...patch}};emitQuestionDraft();
 });
 ipcMain.on('muon:question-height',(e,value)=>{if(e.sender!==mascot?.webContents||!questionExpanded||value?.id!==activeQuestion?.id||typeof value?.height!=='number'||!Number.isFinite(value.height))return;const height=Math.max(170,Math.min(520,Math.ceil(value.height)+4));if(Math.abs(height-promptContentHeight)>3){promptContentHeight=height;applyPromptGeometry();}});
 ipcMain.handle('muon:reset-position',()=>{if(!mascot)return;mascotResize=null;applyMascotGeometry(undefined,true);saveSettingsNow();});
 ipcMain.on('muon:mascot-size',(e,value)=>{
  if(e.sender!==mainWindow?.webContents||!mascot||mascot.isDestroyed()||typeof value?.scale!=='number'||!Number.isFinite(value.scale))return;
  if(mascotResize?.source!=='slider')mascotResize={source:'slider',anchor:mascotAnchor()};
  const commit=value.commit===true;
  try{setMascotScale(value.scale,commit,mascotResize.anchor);if(commit)mascotResize=null;}catch(error:any){mascotResize=null;emitMain('warning','Could not save mascot size: '+String(error?.message||error));}
 });
 ipcMain.on('muon:mascot-resize',(e,phase)=>{
  if(e.sender!==mascot?.webContents||!mascot||mascot.isDestroyed())return;
  if(phase==='start'){mascotResize={source:'handle',anchor:mascotAnchor(),start:screen.getCursorScreenPoint(),startScale:mascotSizeInfo.limited?mascotSizeInfo.effectiveScale:settings.mascotScale};return;}
  if((phase!=='move'&&phase!=='end')||mascotResize?.source!=='handle')return;
  const session=mascotResize,scale=resizeScaleFromDrag(session.startScale,session.start,screen.getCursorScreenPoint());
  try{setMascotScale(scale,phase==='end',session.anchor);if(phase==='end')mascotResize=null;}catch(error:any){mascotResize=null;emitMain('warning','Could not save mascot size: '+String(error?.message||error));}
 });
 ipcMain.on('muon:audio-ready',e=>{if(e.sender!==audioHost?.webContents)return;audioReady=true;fire('audioHostReady',{ready:true});emitAudio('settings',{settings});emitAudio('enumerate');emitMain('audioReady',true);if(workerReady&&settings.activation==='wake'&&!paused)startWake().catch(showError);});
 audioHost?.webContents.on('did-fail-load',(_e,code,description)=>{audioReady=false;captureActive=false;fire('audioHostReady',{ready:false});emitMain('warning',`Audio component failed to load (${code}): ${description}`);});
 audioHost?.webContents.on('render-process-gone',(_e,details)=>{audioReady=false;captureActive=false;fire('audioHostReady',{ready:false});emitMain('warning',`Audio component stopped (${details.reason}).`);});
 ipcMain.on('muon:audio-devices',(e,data)=>{if(e.sender===audioHost?.webContents){devices=data;emitMain('devices',data);}});
 ipcMain.on('muon:audio-notice',(e,message)=>{if(e.sender===audioHost?.webContents)emitMain('warning',String(message));});
 ipcMain.on('muon:audio-error',(e,value)=>{if(e.sender!==audioHost?.webContents)return;const requestId=String(value?.requestId||''),message=String(value?.message||'Microphone unavailable.');if(requestId&&requestId!==activeCaptureId)return;const waiter=captureWaiter;if(waiter&&waiter.requestId===requestId){captureWaiter=null;clearTimeout(waiter.timer);activeCaptureId='';captureActive=false;waiter.reject(new Error(message));return;}captureActive=false;showError(new Error(message));});
 ipcMain.on('muon:audio-capture',(e,value)=>{if(e.sender!==audioHost?.webContents)return;const active=!!value?.active,requestId=String(value?.requestId||'');if(requestId!==activeCaptureId)return;captureActive=active;if(active&&captureWaiter?.requestId===requestId){const waiter=captureWaiter;captureWaiter=null;clearTimeout(waiter.timer);waiter.resolve();}});
 ipcMain.on('muon:audio-frame',(e,value)=>{
  if(e.sender!==audioHost?.webContents||typeof value?.base64!=='string'||value.base64.length>12000||String(value.requestId||'')!==activeCaptureId)return;
  const base64=value.base64;
  if(phase==='wake'&&wakeReady){ring.push(base64);if(ring.length>10)ring.shift();fire('wakeAudio',{base64});return;}
  if(['connecting','listening','processing','speaking'].includes(phase)){
   const value=phase==='processing'||phase==='speaking'?Buffer.alloc(Buffer.from(base64,'base64').length).toString('base64'):base64;
   voiceQueue.push(value);if(voiceQueue.length>100)showError(new Error('Voice connection was too slow; please try again.'));
  }
 });
 ipcMain.on('muon:playback-done',(e,data)=>{if(e.sender===audioHost?.webContents)fire('playbackDone',data);});
}
if(instanceLocked){app.on('second-instance',()=>{showMain();try{if(fs.statSync(__filename).mtimeMs!==initialBuildTime)emitMain('warning','Muon is already running an older build. Quit it from the tray and start it again to load the latest changes.');}catch{}});app.whenReady().then(()=>{loadSettings();loadKey();const headlessTest=process.env.MUON_TEST_INSTANCE==='1'&&process.env.MUON_TEST_HEADLESS==='1',headlessTrainer=!!process.env.MUON_TRAINER_PIPE&&process.env.MUON_TRAINER_HEADLESS==='1';if(!headlessTest&&!headlessTrainer)createWindows();registerIpc();if(process.env.MUON_TRAINER_PIPE){const pipe=process.env.MUON_TRAINER_PIPE==='1'?trainerPipeName():process.env.MUON_TRAINER_PIPE;trainerServer=startTrainerServer(pipe,async(op,args)=>{if(op==='trainingQuit'){setTimeout(()=>app.quit(),100);return {quitting:true};}return call(op,args);});trainerServer.on('error',error=>console.error('Training interface unavailable:',error.message));}const ok=globalShortcut.register('CommandOrControl+Alt+Shift+S',()=>{stopTask().catch(showError);});if(!ok)mainWindow?.webContents.once('did-finish-load',()=>emitMain('warning','Global Stop shortcut unavailable.'));void startWorker().catch(showError);});}
app.on('window-all-closed',()=>{if(quitting)app.quit();});
app.on('before-quit',event=>{
 if(!quitReady&&worker?.connected){event.preventDefault();if(quitPending)return;quitPending=true;quitting=true;const child=worker;
  void (async()=>{try{await Promise.race([call('shutdown'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Agent shutdown timed out.')),10000))]);if(child.exitCode===null)await Promise.race([new Promise<void>(resolve=>child.once('exit',()=>resolve())),new Promise<void>(resolve=>setTimeout(resolve,2000))]);}catch(error:any){console.error('Agent shutdown:',error.message);if(child.exitCode===null)child.kill();}finally{quitReady=true;app.quit();}})();return;}
 quitting=true;trainerServer?.close();clearTimers();if(focusTimer)clearTimeout(focusTimer);focusTimer=null;chooser?.watcher?.kill();chooser=null;globalShortcut.unregisterAll();if(mascotSaveTimer||mascotSizeSaveTimer||mascotResize||questionExpanded){if(mascotSaveTimer)clearTimeout(mascotSaveTimer);mascotSaveTimer=null;if(questionExpanded)capturePromptMovement();else if(mascot&&!mascot.isDestroyed()){const b=mascot.getBounds();settings={...settings,mascotPosition:{x:b.x,y:b.y}};}try{saveSettingsNow();}catch(error){console.error('Could not save mascot settings on exit:',error);}}
});
