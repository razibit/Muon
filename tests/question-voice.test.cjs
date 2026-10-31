const {fork}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{once}=require('node:events'),{test}=require('node:test'),assert=require('node:assert/strict');
const {WebSocketServer}=require('ws');
const root=path.resolve(__dirname,'..');

test('voice answers typed choices and rejects an utterance for a replaced question',async t=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await once(server,'listening');
 const sessions=[];server.on('connection',socket=>{sessions.push(socket);socket.once('message',()=>socket.send(JSON.stringify({sessionId:'fixture'})));});
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-question-voice-'));
 const child=fork(path.join(root,'dist/worker/index.cjs'),[],{cwd:root,env:{...process.env,AGENT_ROOT:root,AGENT_DATA:data,AGENT_TEST:'1',MODEL_API_KEY:'fixture-key',AGENT_TEST_VOICE_URL:`ws://127.0.0.1:${server.address().port}`},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
 const pending=new Map(),events=[];
 const call=(op,args={})=>new Promise((resolve,reject)=>{const id=randomUUID();pending.set(id,{resolve,reject});child.send({id,op,args},error=>{if(error){pending.delete(id);reject(error);}});});
 child.on('message',m=>{if(m.event){events.push(m);if(m.event==='voicePlayback')void call('playbackDone',{id:m.data.id}).catch(()=>{});}if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.result);}}});
 async function wait(predicate,label,timeout=10000){const until=Date.now()+timeout;while(Date.now()<until){const match=events.find(predicate);if(match)return match;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
 async function stateUntil(predicate,label){const until=Date.now()+10000;while(Date.now()<until){const s=await call('state');if(predicate(s))return s;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out: '+label);}
 async function startVoice(){for(let i=0;i<100;i++){try{return await call('voiceStart');}catch(error){if(!String(error.message).includes('still finishing'))throw error;await new Promise(r=>setTimeout(r,25));}}throw Error('Voice did not become ready');}
 async function submitFixture(args){for(let i=0;i<200;i++){try{return await call('fixtureSubmit',args);}catch(error){if(!/Finish or cancel|Pause the current task/.test(String(error.message)))throw error;await new Promise(r=>setTimeout(r,25));}}throw Error('Previous task did not finish');}
 const fixture=()=>({id:randomUUID(),version:1,title:'Voice question',description:'Controlled fixture',inputs:[],outputs:[{name:'result',type:'boolean',description:'result'}],entry:'ask',nodes:[{id:'ask',kind:'ask',label:'Ask',question:'Proceed?',output:'answer',outputType:'boolean',choices:[{label:'Yes',value:true},{label:'No',value:false}],allowOther:false,next:'done'},{id:'done',kind:'return',label:'Done',values:{result:{$ref:'locals.answer'}},summary:'Completed'}],origin:'fixture'});
 t.after(async()=>{if(child.connected)await call('shutdown').catch(()=>{});if(child.exitCode===null)await new Promise(resolve=>child.once('exit',resolve));for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));const target=path.resolve(data);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('muon-question-voice-'))throw Error('Unexpected test profile');fs.rmSync(target,{recursive:true,force:true});});
 await wait(m=>m.event==='ready','worker ready');await call('voiceConfigure',{pauseMs:300,endPhrases:[]});await call('audioHostReady',{ready:true});
 await submitFixture({procedure:fixture(),text:'first'});let state=await stateUntil(s=>s.currentTask?.status==='waiting','first question'),first=state.currentTask.question;
 await startVoice();await wait(m=>m.event==='voice'&&m.data==='listening','voice session');
 sessions[0].send(JSON.stringify({type:'speechStart',turnId:'stale'}));sessions[0].send(JSON.stringify({type:'transcript',transcript:'fixture start acknowledged',final:false}));await wait(m=>m.event==='transcript'&&m.data.text==='fixture start acknowledged','voice start observed');
 await call('answerQuestion',{taskId:first.taskId,questionId:first.id,value:true});await stateUntil(s=>s.currentTask?.status==='completed','first completed');
 await submitFixture({procedure:fixture(),text:'second'});state=await stateUntil(s=>s.currentTask?.status==='waiting','second question');const second=state.currentTask.question;
 sessions[0].send(JSON.stringify({type:'speechEnd',turnId:'stale'}));sessions[0].send(JSON.stringify({type:'speechComplete',turnId:'stale',transcript:'Yes'}));
 await wait(m=>m.event==='warning'&&String(m.data).includes('question changed'),'stale voice rejected');state=await call('state');assert.equal(state.currentTask.question.id,second.id);
 await call('voiceStop');await startVoice();await wait(()=>sessions.length>=2,'second voice session');
 sessions[1].send(JSON.stringify({type:'speechStart',turnId:'invalid'}));sessions[1].send(JSON.stringify({type:'speechEnd',turnId:'invalid'}));sessions[1].send(JSON.stringify({type:'speechComplete',turnId:'invalid',transcript:'Maybe'}));
 const error=await wait(m=>m.event==='questionError','invalid voice answer');assert.equal(error.data.questionId,second.id);assert.match(error.data.message,/Yes or No/);state=await call('state');assert.equal(state.currentTask.question.id,second.id);
 await call('voiceStop');await startVoice();await wait(()=>sessions.length>=3,'third voice session');
 sessions[2].send(JSON.stringify({type:'speechStart',turnId:'answer'}));sessions[2].send(JSON.stringify({type:'speechEnd',turnId:'answer'}));sessions[2].send(JSON.stringify({type:'speechComplete',turnId:'answer',transcript:'Yes'}));
 state=await stateUntil(s=>s.currentTask?.status==='completed','voice answer');assert.equal(state.currentTask.result.values.result,true);
 await call('voiceStop');await startVoice();await wait(()=>sessions.length>=4,'new task voice session');
 sessions[3].send(JSON.stringify({type:'speechStart',turnId:'new-task'}));sessions[3].send(JSON.stringify({type:'speechEnd',turnId:'new-task'}));sessions[3].send(JSON.stringify({type:'speechComplete',turnId:'new-task',transcript:'A fresh fixture task'}));
 state=await stateUntil(s=>s.currentTask?.request==='A fresh fixture task'&&s.currentTask.status==='completed','new voice task');
 const taskInfo=await call('getTask',{taskId:state.currentTask.id});const timing=taskInfo.events.find(e=>e.kind==='voice.timing');assert.ok(timing);assert.ok(timing.content.speechEndToTaskMs>=0);assert.ok(timing.content.pauseAfterTranscriptMs>=0);
});
