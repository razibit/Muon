const {fork}=require('node:child_process');const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const {randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'), sample=process.argv[2]||path.join(os.tmpdir(),'learning-agent-speech-probe.pcm');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-voice-live-'));const child=fork(path.join(root,'dist/worker/index.cjs'),[],{cwd:root,env:{...process.env,AGENT_ROOT:root,AGENT_DATA:data,AGENT_TEST:'1'},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});let pending=new Map(),sent=false,utterance=false,done=false,timer;
function call(op,args={}){return new Promise((resolve,reject)=>{const id=randomUUID();pending.set(id,{resolve,reject});child.send({id,op,args})})}
async function finish(error){if(done)return;done=true;clearTimeout(timer);if(error){console.error('FAIL:',error);process.exitCode=1}else console.log('PASS Meta streaming recognized generated speech and automatically submitted after a pause (no physical microphone)');await call('shutdown').catch(()=>{});}
timer=setTimeout(()=>finish('timed out waiting for an automatic voice turn'),40000);
child.on('message',async m=>{if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.result)}return}if(m.event==='ready')try{await call('voiceConfigure',{pauseMs:900,endPhrases:['go ahead']});await call('voiceStart')}catch(e){finish(e.message)}
if(m.event==='voice'&&m.data==='listening'&&!sent){sent=true;const bytes=Buffer.concat([fs.readFileSync(sample),Buffer.alloc(24000*2*4)]);let pos=0;const pump=setInterval(()=>{if(done||pos>=bytes.length){clearInterval(pump);return}child.send({id:'',op:'voiceAudio',args:{base64:bytes.subarray(pos,pos+3840).toString('base64')}});pos+=3840},80)}
if(m.event==='utterance')utterance=!!m.data;
if(m.event==='voiceTurnComplete')finish(utterance?null:'no recognized utterance');
});child.on('error',e=>finish(e.message));
