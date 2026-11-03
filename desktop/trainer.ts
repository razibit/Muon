import net from 'node:net';

const operations=new Set(['trainingState','trainingHealth','trainingSubmit','trainingAnswer','trainingGuidance','trainingRetryResource','trainingInspect','trainingBrowserTabs','trainingRebindCanva','trainingInspectSelection','trainingInspectMove','trainingAssess','trainingExtract','trainingAudit','trainingAuditVisual','trainingEvents','trainingAssessments','trainingQuit','getTask','getGraphSlice','pauseTask','resumeTask','cancelTask','browserBridgeStatus']);
export function trainerPipeName(){return process.platform==='win32'?`\\\\.\\pipe\\muon-trainer-${String(process.env.USERNAME||'user').replace(/[^a-z0-9_-]/gi,'_')}`:`/tmp/muon-trainer-${process.getuid?.()||0}.sock`;}

/** An explicitly enabled, local-only adapter to the already-running main process. */
export function startTrainerServer(pipe:string,call:(op:string,args:any)=>Promise<any>){
 const server=net.createServer(socket=>{
  let buffer='',queue=Promise.resolve();socket.setEncoding('utf8');
  socket.on('data',chunk=>{
   buffer+=chunk;if(buffer.length>1024*1024){socket.destroy();return;}
   let newline:number;while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);
    queue=queue.then(async()=>{let request:any;try{request=JSON.parse(line);if(!request||!operations.has(request.op)||!request.args||typeof request.args!=='object'||Array.isArray(request.args))throw new Error('Invalid trainer operation');const result=await call(request.op,request.args);if(!socket.destroyed)socket.write(JSON.stringify({id:request.id,result})+'\n');}catch(error:any){if(!socket.destroyed)socket.write(JSON.stringify({id:request?.id,error:String(error?.message||error)})+'\n');}});
   }
  });socket.on('error',()=>{});
 });
 server.listen(pipe);return server;
}
