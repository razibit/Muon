import {spawn,ChildProcess} from 'node:child_process';
export async function killTree(proc:ChildProcess){if(proc.exitCode!==null||!proc.pid)return;if(process.platform==='win32')await new Promise<void>(resolve=>{const p=spawn('taskkill.exe',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});p.on('error',()=>{proc.kill();resolve();});p.on('exit',()=>resolve());});else proc.kill('SIGKILL');}
// The Windows helper may have launched user applications. Stop only the
// helper, never its process tree, so pausing cannot close those applications.
export async function stopNativeBridge(proc:ChildProcess){
 if(proc.exitCode!==null||proc.signalCode!==null||!proc.pid)return;
 await new Promise<void>(resolve=>{let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timer);proc.removeListener('exit',finish);resolve();};const timer=setTimeout(finish,3000);proc.once('exit',finish);try{if(!proc.kill())finish();}catch{finish();}});
}
export class Processes {
 private children=new Set<ChildProcess>();
 async run(command:string,args:string[],input:string,signal:AbortSignal,cwd:string,timeout=30000){
  signal.throwIfAborted();const env:Record<string,string>={ELECTRON_RUN_AS_NODE:'1'};for(const k of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA'])if(process.env[k])env[k]=process.env[k]!;
  return new Promise<{stdout:string;stderr:string;exitCode:number}>((resolve,reject)=>{
   const p=spawn(command,args,{cwd,windowsHide:true,env,stdio:'pipe'});this.children.add(p);let stdout='',stderr='',cause:Error|null=null;
   const abort=()=>{cause=new Error('Cancelled');void killTree(p);};signal.addEventListener('abort',abort,{once:true});const timer=setTimeout(()=>{cause=new Error('Process timed out');void killTree(p);},timeout);
   const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);this.children.delete(p);};
   p.on('error',e=>{finish();reject(e);});p.stdout.on('data',b=>{stdout+=b;if(stdout.length>1048576){cause=new Error('Output limit exceeded');void killTree(p);}});p.stderr.on('data',b=>{stderr=(stderr+b).slice(-16000);});p.stdin.on('error',()=>{});p.stdin.end(input);p.on('close',code=>{finish();cause?reject(cause):resolve({stdout,stderr,exitCode:code??1});});
  });
 }
 async cancel(){await Promise.allSettled([...this.children].map(killTree));}
}
