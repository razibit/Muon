import {app,BrowserWindow,ipcMain,dialog,screen,globalShortcut,Tray,Menu,nativeImage,safeStorage,session} from 'electron';
import {fork,ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {defaults,sanitizeSettings,restorePosition,MuonSettings,VoiceState} from './settings';

app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
if(process.env.MUON_TEST_USER_DATA)app.setPath('userData',process.env.MUON_TEST_USER_DATA);
const instanceLocked=process.env.MUON_TEST_INSTANCE==='1'||app.requestSingleInstanceLock();
if(!instanceLocked)app.quit();
let mainWindow:BrowserWindow|null=null, mascot:BrowserWindow|null=null, audioHost:BrowserWindow|null=null,tray:Tray|null=null,worker:ChildProcess|null=null;
let quitting=false,settings:MuonSettings={...defaults},phase:VoiceState='idle',taskStatus='Ready',hasQuestion=false,workerReady=false,audioReady=false,wakeReady=false,paused=false;
let voiceQueue:string[]=[],ring:string[]=[],audioTimer:NodeJS.Timeout|null=null,connectionTimer:NodeJS.Timeout|null=null,idleTimer:NodeJS.Timeout|null=null,mascotSaveTimer:NodeJS.Timeout|null=null;
let startupKey:string|undefined;let captureActive=false;let devices:any={microphones:[],speakers:[]};let reconnects=0;let explicitlyStopping=false;
let workerStarting:Promise<void>|null=null,workerFailures=0;
const pending=new Map<string,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
const settingsFile=()=>path.join(app.getPath('userData'),'muon-settings.json');
const keyFile=()=>path.join(app.getPath('userData'),'muon-model-key.bin');
function saveSettings(){const file=settingsFile(),tmp=file+'.tmp';fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify(settings,null,2));fs.renameSync(tmp,file);}
function loadSettings(){try{settings=sanitizeSettings({...defaults,...JSON.parse(fs.readFileSync(settingsFile(),'utf8'))});}catch{settings={...defaults};}}
function loadKey(){try{if(fs.existsSync(keyFile())&&safeStorage.isEncryptionAvailable())startupKey=safeStorage.decryptString(fs.readFileSync(keyFile()));}catch{startupKey=undefined;}}
function emitMain(event:string,data:any){if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('agent:event',{event,data});}
function emitMascot(){if(mascot&&!mascot.isDestroyed())mascot.webContents.send('muon:state',{phase,hasQuestion,mode:settings.activation});}
function emitAudio(type:string,data:any={}){if(audioHost&&!audioHost.isDestroyed())audioHost.webContents.send('muon:audio',{type,...data});}
function state(voiceState:VoiceState,detail?:string){phase=voiceState;emitMascot();emitMain('muonState',{phase,taskStatus,hasQuestion,detail:detail||''});}
function clearTimers(){if(audioTimer)clearInterval(audioTimer);if(connectionTimer)clearTimeout(connectionTimer);if(idleTimer)clearTimeout(idleTimer);audioTimer=null;connectionTimer=null;idleTimer=null;}
function fire(op:string,args:any={}){if(worker&&worker.connected)worker.send({id:'',op,args});}
function startWorker():Promise<void>{
 if(worker&&worker.connected&&workerReady)return Promise.resolve();if(workerStarting)return workerStarting;
 workerReady=false;
 workerStarting=new Promise<void>((resolve,reject)=>{
 worker=fork(path.join(app.getAppPath(),'dist','worker','index.cjs'),[],{cwd:app.getAppPath(),env:{...process.env,...(startupKey?{MODEL_API_KEY:startupKey}:{}),AGENT_ROOT:app.getAppPath(),AGENT_DATA:path.join(app.getPath('userData'),'runtime')},stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
 const running=worker;
 let settled=false;const startupTimer=setTimeout(()=>{if(!settled){settled=true;reject(new Error('Agent worker startup timed out.'));running.kill();}},30000);
 running.stderr?.on('data',(chunk:Buffer)=>{const message=chunk.toString().trim();if(message)console.error('[agent-worker]',message.slice(0,1000));});
 running.on('message',(m:any)=>{
  if(m.id){const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.result);}return;}
  if(!m.event)return;
  if(m.event==='ready'){workerReady=true;workerFailures=0;if(!settled){settled=true;clearTimeout(startupTimer);resolve();}emitMain('ready',true);fire('voiceConfigure',{pauseMs:settings.pauseMs,endPhrases:settings.endPhrases,voiceId:settings.voiceId});if(audioReady)fire('audioHostReady',{ready:true});if(audioReady&&settings.activation==='wake'&&!paused)startWake().catch(showError);return;}
  if(m.event==='voicePlayback'){emitAudio('play',{...m.data,speakerId:settings.speakerId,volume:settings.volume});return;}
  if(m.event==='voiceCancelPlayback'){emitAudio('stopPlayback');return;}
  if(m.event==='wakeReady'){wakeReady=true;if(phase==='wake')emitAudio('capture',{deviceId:settings.microphoneId});return;}
  if(m.event==='wakeDetected'){if(phase==='wake'&&!paused)beginVoice('wake').catch(showError);return;}
  if(m.event==='wakeError'){wakeReady=false;if(phase==='wake'){emitAudio('stopCapture');captureActive=false;state('error',String(m.data));}emitMain('warning',String(m.data));return;}
  if(m.event==='voice'&&m.data==='listening'){if(phase!=='connecting')return;reconnects=0;if(connectionTimer)clearTimeout(connectionTimer);connectionTimer=null;state('listening');startPump();armIdle();}
  if(m.event==='voice'&&m.data==='stopped'){
   if(phase==='connecting'||phase==='listening'){clearTimers();voiceQueue=[];if(!explicitlyStopping&&reconnects<1){reconnects++;state('idle');beginVoice('retry').catch(showError);}else if(!explicitlyStopping){showError(new Error('Voice connection ended. Try again.'));} }return;
  }
  if(m.event==='voiceProcessing'){if(m.data){state('processing');clearIdle();}else if(phase==='processing')state('listening');}
  if(m.event==='voiceSpeaking'){if(m.data)state('speaking');else if(phase==='speaking')state('processing');}
  if(m.event==='voiceTurnComplete'){finishTurn().catch(showError);return;}
  if(m.event==='question'){hasQuestion=!!m.data;emitMascot();}
  if(m.event==='status'){taskStatus=String(m.data?.text||'Ready');emitMascot();}
  emitMain(m.event,m.data);
 });
 running.on('error',(error)=>{console.error('[agent-worker] process error:',error.message);if(!settled){settled=true;clearTimeout(startupTimer);reject(new Error('Agent worker could not start: '+error.message));}});
 running.on('exit',(code,signal)=>{if(worker===running)worker=null;workerReady=false;if(workerStarting)workerStarting=null;if(!settled){settled=true;clearTimeout(startupTimer);reject(new Error(`Agent worker exited during startup (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`));}for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error(`Agent worker stopped (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`));}pending.clear();if(!quitting){clearTimers();emitAudio('stopCapture');captureActive=false;state('error','Agent stopped');emitMain('warning',`Agent worker stopped (code ${code ?? 'unknown'}). It will restart on the next request.`);}});
 });workerStarting=workerStarting.finally(()=>{workerStarting=null;});return workerStarting;
}
async function call(op:string,args:any={}):Promise<any>{if(!worker||!workerReady){if(workerFailures>=3)workerFailures=0;try{await startWorker();}catch(e){workerFailures++;throw e;}}const target=worker;if(!target?.connected)throw new Error('Agent worker is not connected.');const id=randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Operation timed out.'));},120000);pending.set(id,{resolve,reject,timer});try{target.send({id,op,args},error=>{if(error){clearTimeout(timer);pending.delete(id);reject(new Error('Could not send request to agent worker: '+error.message));}});}catch(error:any){clearTimeout(timer);pending.delete(id);reject(error);}});}
function showError(error:any){clearTimers();voiceQueue=[];fire('voiceStop');fire('wakeStop');emitAudio('stopCapture');captureActive=false;state('error',String(error?.message||error));emitMain('warning',String(error?.message||error));}
function clearIdle(){if(idleTimer)clearTimeout(idleTimer);idleTimer=null;}
function armIdle(){clearIdle();idleTimer=setTimeout(()=>{if(phase==='listening')finishTurn().catch(showError);},25000);}
async function startWake(){
 clearTimers();voiceQueue=[];ring=[];wakeReady=false;
 if(settings.activation!=='wake'||paused){emitAudio('stopCapture');captureActive=false;state(paused?'muted':'idle');return;}
 if(!audioReady||!workerReady)return;
 state('wake');fire('voiceConfigure',{pauseMs:settings.pauseMs,endPhrases:settings.endPhrases,voiceId:settings.voiceId});await call('wakeStart',{sensitivity:settings.wakeSensitivity});
}
async function beginVoice(trigger:'tap'|'wake'|'retry'){
 if(!audioReady)throw new Error('Audio input is still starting. Please try again shortly.');if(!workerReady)await startWorker();
 if(phase==='processing'||phase==='speaking'||phase==='connecting'||phase==='listening')return;
 if(trigger!=='retry')reconnects=0;paused=false;clearTimers();explicitlyStopping=false;
 const buffered=trigger==='wake'?ring.slice(-10):[];ring=[];voiceQueue=buffered;fire('wakeStop');wakeReady=false;state('connecting');
 emitAudio('capture',{deviceId:settings.microphoneId});
 fire('voiceConfigure',{pauseMs:settings.pauseMs,endPhrases:settings.endPhrases,voiceId:settings.voiceId});
 await call('voiceStart');connectionTimer=setTimeout(()=>{if(phase==='connecting')showError(new Error('Voice connection timed out.'));},25000);
}
function startPump(){if(audioTimer)clearInterval(audioTimer);audioTimer=setInterval(()=>{if(!['listening','processing','speaking'].includes(phase))return;const frame=voiceQueue.shift();if(frame)fire('voiceAudio',{base64:frame});},80);}
async function finishTurn(){
 clearTimers();voiceQueue=[];explicitlyStopping=true;await call('voiceStop');explicitlyStopping=false;
 if(settings.activation==='wake'&&!paused)await startWake();else {emitAudio('stopCapture');captureActive=false;state(paused?'muted':'idle');}
}
async function pauseListening(){paused=true;clearTimers();voiceQueue=[];ring=[];explicitlyStopping=true;fire('wakeStop');await call('voiceStop');emitAudio('stopCapture');captureActive=false;state('muted');}
async function stopTask(){clearTimers();voiceQueue=[];ring=[];explicitlyStopping=true;emitAudio('stopPlayback');await call('stop');if(settings.activation==='wake'&&!paused){explicitlyStopping=false;await startWake();}else{emitAudio('stopCapture');captureActive=false;state(paused?'muted':'idle');}}
function updateMenu(){
 const items:Electron.MenuItemConstructorOptions[]=[{label:'Open Muon',click:()=>showMain()},{label:'Settings',click:()=>showMain('settings')},{type:'separator'},{label:'Talk',click:()=>beginVoice('tap').catch(showError)},{label:'Pause listening',click:()=>pauseListening().catch(showError)},{label:'Stop task',click:()=>stopTask().catch(showError)},{type:'separator'},{label:'Quit',click:()=>{quitting=true;app.quit();}}];
 tray?.setContextMenu(Menu.buildFromTemplate(items));return Menu.buildFromTemplate(items);
}
function showMain(view?:string){if(!mainWindow||mainWindow.isDestroyed())return;mainWindow.setSkipTaskbar(false);mainWindow.show();mainWindow.focus();if(view)mainWindow.webContents.send('muon:navigate',view);}
function hideMain(){if(!mainWindow||mainWindow.isDestroyed())return;mainWindow.hide();mainWindow.setSkipTaskbar(true);}
function createWindows(){
 const root=app.getAppPath(),preload=path.join(__dirname,'preload.cjs');
 const common={preload,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false};
 mainWindow=new BrowserWindow({width:1080,height:740,minWidth:760,minHeight:560,show:false,title:'Muon',backgroundColor:'#f7f8fc',webPreferences:common});
 mainWindow.setMenuBarVisibility(false);mainWindow.loadFile(path.join(root,'dist','ui','index.html'));mainWindow.once('ready-to-show',()=>{mainWindow?.center();mainWindow?.show();});
 mainWindow.on('minimize',()=>{hideMain();});mainWindow.on('close',e=>{if(!quitting){e.preventDefault();hideMain();}});
 const displays=screen.getAllDisplays().map(x=>x.bounds),size={width:180,height:188};const pos=restorePosition(settings.mascotPosition,displays,size);
 mascot=new BrowserWindow({...size,...pos,show:false,transparent:true,frame:false,resizable:false,hasShadow:false,alwaysOnTop:true,skipTaskbar:true,focusable:false,title:'Muon mascot',webPreferences:common});
 mascot.setAlwaysOnTop(true,'floating');mascot.loadFile(path.join(root,'dist','ui','mascot.html'));mascot.once('ready-to-show',()=>{mascot?.showInactive();emitMascot();});
 mascot.on('move',()=>{if(mascotSaveTimer)clearTimeout(mascotSaveTimer);mascotSaveTimer=setTimeout(()=>{if(!mascot||mascot.isDestroyed())return;const b=mascot.getBounds();settings={...settings,mascotPosition:{x:b.x,y:b.y}};saveSettings();},400);});
 const adjust=()=>{if(!mascot||mascot.isDestroyed())return;const b=mascot.getBounds();const p=restorePosition({x:b.x,y:b.y},screen.getAllDisplays().map(d=>d.bounds),size);mascot.setPosition(p.x,p.y);};
 screen.on('display-removed',adjust);screen.on('display-metrics-changed',adjust);
 audioHost=new BrowserWindow({show:false,title:'Muon audio',webPreferences:common});audioHost.loadFile(path.join(root,'dist','ui','audio.html'));
 const icon=nativeImage.createFromPath(path.join(root,'dist','ui','muon-mascot.png')).resize({width:32,height:32});tray=new Tray(icon);tray.setToolTip('Muon');updateMenu();tray.on('double-click',()=>showMain());tray.on('click',()=>showMain());
}
function registerIpc(){
 session.defaultSession.setPermissionRequestHandler((_wc,permission,callback)=>callback(permission==='media'||permission==='speaker-selection'));
 ipcMain.handle('agent:call',(_e,op,args)=>call(op,args));
 ipcMain.handle('agent:choose',async(_e,kind)=>{const r=await dialog.showOpenDialog(mainWindow!,{properties:kind==='folder'?['openDirectory']:['openFile']});return r.canceled?'':r.filePaths[0];});
 ipcMain.handle('muon:state',()=>({settings,phase,taskStatus,hasQuestion,workerReady,audioReady,devices}));
 ipcMain.handle('muon:settings',async(_e,patch:Partial<MuonSettings>)=>{
  const before=settings;const next=sanitizeSettings({...settings,...patch});
  if(next.startOnLogin!==before.startOnLogin){const options:any={openAtLogin:next.startOnLogin};if(!app.isPackaged){options.path=process.execPath;options.args=[app.getAppPath()];}app.setLoginItemSettings(options);const observed=app.getLoginItemSettings(options);if(observed.openAtLogin!==next.startOnLogin)throw new Error('Windows could not update startup behavior.');}
  settings=next;saveSettings();fire('voiceConfigure',{pauseMs:settings.pauseMs,endPhrases:settings.endPhrases,voiceId:settings.voiceId});
  emitAudio('settings',{settings});emitMain('settings',settings);emitMascot();updateMenu();
  if(before.activation!==settings.activation||before.microphoneId!==settings.microphoneId||before.wakeSensitivity!==settings.wakeSensitivity){paused=false;await pauseListening();paused=false;explicitlyStopping=false;if(settings.activation==='wake')await startWake();else state('idle');}
  return settings;
 });
 ipcMain.handle('muon:key',async(_e,key:string)=>{const clean=String(key||'').trim();if(!clean)throw new Error('Enter an API key.');if(!safeStorage.isEncryptionAvailable())throw new Error('Windows encryption is unavailable.');fs.writeFileSync(keyFile(),safeStorage.encryptString(clean));startupKey=clean;await call('setModelKey',{key:clean});return {configured:true};});
 ipcMain.handle('muon:voices',()=>call('voiceList'));
 ipcMain.handle('muon:talk',async()=>{try{return await beginVoice('tap');}catch(error){showError(error);throw error;}});
 ipcMain.handle('muon:pause',()=>pauseListening());
 ipcMain.handle('muon:stop',()=>stopTask());
 ipcMain.handle('muon:open',(_e,view)=>showMain(view));
 ipcMain.handle('muon:menu',()=>{if(mascot)updateMenu().popup({window:mascot});});
 ipcMain.handle('muon:reset-position',()=>{if(!mascot)return;const p=restorePosition(null,screen.getAllDisplays().map(x=>x.bounds),{width:180,height:188});mascot.setPosition(p.x,p.y);settings={...settings,mascotPosition:p};saveSettings();});
 ipcMain.on('muon:audio-ready',e=>{if(e.sender!==audioHost?.webContents)return;audioReady=true;fire('audioHostReady',{ready:true});emitAudio('settings',{settings});emitAudio('enumerate');emitMain('audioReady',true);if(workerReady&&settings.activation==='wake'&&!paused)startWake().catch(showError);});
 audioHost?.webContents.on('did-fail-load',(_e,code,description)=>{audioReady=false;captureActive=false;emitMain('warning',`Audio component failed to load (${code}): ${description}`);});
 audioHost?.webContents.on('render-process-gone',(_e,details)=>{audioReady=false;captureActive=false;emitMain('warning',`Audio component stopped (${details.reason}).`);});
 ipcMain.on('muon:audio-devices',(e,data)=>{if(e.sender===audioHost?.webContents){devices=data;emitMain('devices',data);}});
 ipcMain.on('muon:audio-notice',(e,message)=>{if(e.sender===audioHost?.webContents)emitMain('warning',String(message));});
 ipcMain.on('muon:audio-error',(e,message)=>{if(e.sender!==audioHost?.webContents)return;captureActive=false;showError(new Error(String(message)));});
 ipcMain.on('muon:audio-capture',(e,active)=>{if(e.sender===audioHost?.webContents)captureActive=!!active;});
 ipcMain.on('muon:audio-frame',(e,base64:string)=>{
  if(e.sender!==audioHost?.webContents||typeof base64!=='string'||base64.length>12000)return;
  if(phase==='wake'&&wakeReady){ring.push(base64);if(ring.length>10)ring.shift();fire('wakeAudio',{base64});return;}
  if(['connecting','listening','processing','speaking'].includes(phase)){
   const value=phase==='processing'||phase==='speaking'?Buffer.alloc(Buffer.from(base64,'base64').length).toString('base64'):base64;
   voiceQueue.push(value);if(voiceQueue.length>100)showError(new Error('Voice connection was too slow; please try again.'));
  }
 });
 ipcMain.on('muon:playback-done',(e,data)=>{if(e.sender===audioHost?.webContents)fire('playbackDone',data);});
}
if(instanceLocked){app.on('second-instance',()=>showMain());app.whenReady().then(()=>{loadSettings();loadKey();createWindows();registerIpc();const ok=globalShortcut.register('CommandOrControl+Alt+Shift+S',()=>{stopTask().catch(showError);});if(!ok)mainWindow?.webContents.once('did-finish-load',()=>emitMain('warning','Global Stop shortcut unavailable.'));startWorker();});}
app.on('window-all-closed',()=>{if(quitting)app.quit();});
app.on('before-quit',()=>{quitting=true;clearTimers();globalShortcut.unregisterAll();if(worker?.connected)worker.send({id:randomUUID(),op:'shutdown'});});
