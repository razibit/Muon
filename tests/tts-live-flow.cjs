// Optional paid Modal/desktop integration check. Supply MUON_TTS_LIVE_KEY via the environment.
const {_electron:electron}=require('playwright');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto'),{spawnSync}=require('node:child_process');
(async()=>{
 const key=process.env.MUON_TTS_LIVE_KEY;if(!key)throw Error('MUON_TTS_LIVE_KEY is required.');
 const root=path.resolve(__dirname,'..'),source=path.join(process.env.APPDATA,'windows-learning-agent'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-live-speech-'));let app;
 try{
  const saved=JSON.parse(fs.readFileSync(path.join(source,'muon-settings.json'),'utf8'));
  const providers=saved.ttsProviders.filter(p=>['facebook/seamless-m4t-v2-large','ResembleAI/chatterbox'].includes(p.model));
  if(providers.length!==2)throw Error('Both saved Modal provider entries are required.');
  fs.writeFileSync(path.join(profile,'muon-settings.json'),JSON.stringify({activation:'click',speakerId:'default',volume:saved.volume,voiceId:saved.voiceId,ttsProviders:providers}));
  const appEnv={...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1'};delete appEnv.MUON_TTS_LIVE_KEY;
  const open=async()=>{app=await electron.launch({executablePath:require('electron'),args:[root],env:appEnv});let page;for(let i=0;i<200&&!page;i++){for(const w of app.windows())if(await w.title().catch(()=> '')==='Muon')page=w;if(!page)await new Promise(r=>setTimeout(r,100));}if(!page)throw Error('Desktop window unavailable.');await page.getByRole('heading',{name:'Conversation'}).waitFor();for(let i=0;i<300;i++){const s=await page.evaluate(()=>window.muon.state());if(s.workerReady&&s.audioReady)return page;if(i===299)throw Error('Audio host unavailable.');await new Promise(r=>setTimeout(r,100));}throw Error('Audio host unavailable.');};
  let page=await open();
  for(const provider of providers)await page.evaluate(({provider,key})=>window.muon.ttsSave({...provider,key}),{provider,key});
  await app.close();app=null;page=await open();
  const afterRestart=await page.evaluate(()=>window.muon.state());if(afterRestart.settings.voiceId!==saved.voiceId)throw Error('Selected voice did not survive restart.');
  for(const provider of providers)await page.evaluate(provider=>window.muon.ttsSave({...provider,key:''}),provider);
  console.log('PASS saved Modal providers, selected voice and encrypted keys after desktop restart');
  await app.evaluate(({ipcMain})=>{global.__ttsPlaybackResults=[];ipcMain.on('muon:playback-done',(_event,data)=>global.__ttsPlaybackResults.push(data?.error||'ok'));});
  let audioPage;for(const w of app.windows())if(await w.title().catch(()=> '')==='Muon audio')audioPage=w;if(!audioPage)throw Error('Audio host window unavailable.');
  await audioPage.evaluate(()=>{window.__capturedSpeech=[];window.muon.onAudio(message=>{if(message.type==='play')window.__capturedSpeech.push(message.wav);});});
  await page.evaluate(()=>{window.__speechEvents=[];window.agent.onEvent(e=>{if(e.event==='muonState'||e.event==='warning'||e.event==='reply')window.__speechEvents.push(e);});});
  const transcribe=async(index)=>{const wav=await audioPage.evaluate(i=>window.__capturedSpeech[i],index);if(!wav)throw Error('No generated audio was captured.');const py='import sys,io,wave,json,audioop,vosk\nvosk.SetLogLevel(-1)\nw=wave.open(io.BytesIO(sys.stdin.buffer.read()),"rb")\na=w.readframes(w.getnframes())\nif w.getnchannels()!=1:a=audioop.tomono(a,w.getsampwidth(),0.5,0.5)\nif w.getsampwidth()!=2:a=audioop.lin2lin(a,w.getsampwidth(),2)\nif w.getframerate()!=16000:a,_=audioop.ratecv(a,2,1,w.getframerate(),16000,None)\nr=vosk.KaldiRecognizer(vosk.Model(sys.argv[1]),16000)\nparts=[]\nif r.AcceptWaveform(a):parts.append(json.loads(r.Result()).get("text",""))\nparts.append(json.loads(r.FinalResult()).get("text",""))\nprint(" ".join(parts).strip())';const transcribeEnv={...process.env,PYTHONWARNINGS:'ignore'};delete transcribeEnv.MUON_TTS_LIVE_KEY;const p=spawnSync('python',['-c',py,path.join(root,'models','vosk-model-small-en-us-0.15')],{input:Buffer.from(wav,'base64'),encoding:'utf8',env:transcribeEnv});if(p.status!==0)throw Error('Offline audio transcription failed.');return p.stdout.trim();};
  const playbackCount=()=>app.evaluate(()=>global.__ttsPlaybackResults.length);
  const played=async(before)=>{
   await page.waitForFunction(()=>window.__speechEvents.some(e=>e.event==='muonState'&&e.data.phase==='speaking'),null,{timeout:30000});
   const deadline=Date.now()+250000;while(Date.now()<deadline){const results=await app.evaluate(()=>global.__ttsPlaybackResults);if(results.length>before){if(results[before]!=='ok')throw Error(results[before]);return;}const warnings=await page.evaluate(()=>window.__speechEvents.filter(e=>e.event==='warning').map(e=>String(e.data)));const error=warnings.find(x=>/speech output failed/i.test(x));if(error)throw Error(error);await new Promise(r=>setTimeout(r,100));}throw Error('Audio playback did not complete.');
  };
  for(const provider of providers){
   await page.evaluate(id=>window.muon.saveSettings({voiceId:'tts:'+id}),provider.id);await page.evaluate(()=>{window.__speechEvents.length=0;});let before=await playbackCount();
   const fixture={id:randomUUID(),version:1,title:'Speech check',description:'Local controlled voice check',inputs:[],outputs:[{name:'result',type:'boolean',description:'Answer'}],entry:'ask',nodes:[{id:'ask',kind:'ask',label:'Question',question:'Should I continue?',output:'answer',outputType:'boolean',choices:[{label:'Yes',value:true},{label:'No',value:false}],allowOther:false,next:'done'},{id:'done',kind:'return',label:'Result',values:{result:{$ref:'locals.answer'}},summary:'The speech test is complete.'}],origin:'fixture'};
   await page.evaluate(fixture=>window.agent.call('fixtureSubmit',{procedure:fixture,text:'Voice playback check'}),fixture);
   await page.getByRole('dialog').getByText('Should I continue?').waitFor({timeout:30000});await played(before);const questionText=await transcribe(before);console.log('Offline transcription of question:',provider.name,questionText||'(no words recognized)');
   await page.evaluate(()=>{window.__speechEvents.length=0;});before=await playbackCount();await page.getByRole('dialog').getByRole('button',{name:'Yes',exact:true}).click();
   await page.waitForFunction(()=>window.__speechEvents.some(e=>e.event==='reply'&&e.data==='The speech test is complete.'),null,{timeout:30000});await played(before);const resultText=await transcribe(before);console.log('Offline transcription of result:',provider.name,resultText||'(no words recognized)');
   console.log('PASS live question and result playback:',provider.name);
  }
 }finally{
  if(app)await app.close();const target=path.resolve(profile);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('muon-live-speech-'))throw Error('Unexpected test profile');fs.rmSync(target,{recursive:true,force:true});
 }
})().catch(e=>{console.error('Live desktop check failed:',e.message);process.exitCode=1;});
