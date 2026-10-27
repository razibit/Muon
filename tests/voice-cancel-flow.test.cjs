const {fork}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {WebSocketServer}=require('ws');
const root=path.resolve(__dirname,'..');

test('stopping a voice task resets audio state and lets later work start',async t=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});t.after(()=>{for(const client of server.clients)client.terminate();server.close();});
 await once(server,'listening');
 const address=server.address();
 const sessions=[];const audioFrames=[];
 server.on('connection',socket=>{
  const session=sessions.length;sessions.push(socket);let acknowledged=false;
  socket.on('message',(data,isBinary)=>{
   if(isBinary){audioFrames.push({session,bytes:Buffer.from(data)});return;}
   if(!acknowledged){acknowledged=true;socket.send(JSON.stringify({sessionId:`fixture-${session}`}));}
  });
 });
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-voice-cancel-'));
 const child=fork(path.join(root,'dist','worker','index.cjs'),[],{cwd:root,env:{...process.env,AGENT_ROOT:root,AGENT_DATA:data,AGENT_TEST:'1',AGENT_TEST_MODEL:'delayed',MODEL_API_KEY:'fixture-key',AGENT_TEST_VOICE_URL:`ws://127.0.0.1:${address.port}`},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
 const pending=new Map(),events=[];
 const call=(op,args={})=>new Promise((resolve,reject)=>{const id=randomUUID();pending.set(id,{resolve,reject});child.send({id,op,args},error=>{if(error){pending.delete(id);reject(error);}});});
 const waitFor=(predicate,timeout=6000)=>new Promise((resolve,reject)=>{
  const prior=events.find(predicate);if(prior)return resolve(prior);
  const timer=setTimeout(()=>{child.off('message',listener);reject(new Error('Timed out waiting for worker event.'));},timeout);
  const listener=message=>{if(predicate(message)){clearTimeout(timer);child.off('message',listener);resolve(message);}};child.on('message',listener);
 });
 child.on('message',message=>{if(message.event)events.push(message);if(message.id){const item=pending.get(message.id);if(item){pending.delete(message.id);message.error?item.reject(new Error(message.error)):item.resolve(message.result);}}});
 t.after(async()=>{if(child.connected)await call('shutdown').catch(()=>{});if(child.exitCode===null)await new Promise(resolve=>child.once('exit',resolve));});
 await waitFor(message=>message.event==='ready');
 await call('voiceConfigure',{pauseMs:300,endPhrases:[]});
 await call('voiceStart');
 await waitFor(message=>message.event==='voice'&&message.data==='listening');
 sessions[0].send(JSON.stringify({type:'speechComplete',turnId:'cancelled-turn',transcript:'delayed test task'}));
 await waitFor(message=>message.event==='utterance'&&message.data==='delayed test task');
 const stopped=await call('stop');
 assert.equal(stopped.stopped,true);
 await waitFor(message=>message.event==='status'&&message.data.text==='Ready');
 assert.equal(await call('chat',{text:'a task after cancellation'}),'Test reply');

 await call('voiceStart');
 await waitFor(message=>message.event==='voice'&&message.data==='listening'&&sessions.length>=2);
 const audio=Buffer.alloc(3840,0x5a);
 await call('voiceAudio',{base64:audio.toString('base64')});
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Fresh voice session did not receive microphone audio.')),3000);const check=()=>{if(audioFrames.some(frame=>frame.session===1)){clearTimeout(timer);resolve();}else setTimeout(check,20);};check();});
 const received=audioFrames.find(frame=>frame.session===1).bytes;
 assert.deepEqual(received,audio,'new voice session audio is not silenced by stale cancellation state');
 console.log('PASS voice cancellation releases the agent and accepts new voice audio');
});
