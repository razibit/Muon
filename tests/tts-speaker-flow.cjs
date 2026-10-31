const {_electron:electron}=require('playwright');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-speaker-'));
const wav=Buffer.alloc(44+3200);wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
(async()=>{let app,server;try{
 fs.writeFileSync(path.join(profile,'muon-settings.json'),JSON.stringify({activation:'click'}));
 server=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(200,{'content-type':'audio/wav'});res.end(wav);});});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 app=await electron.launch({executablePath:require('electron'),args:[root],env:{...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1'}});
 let page;for(let i=0;i<150&&!page;i++){for(const w of app.windows())if(await w.title().catch(()=> '')==='Muon')page=w;if(!page)await new Promise(r=>setTimeout(r,100));}assert.ok(page);await page.getByRole('heading',{name:'Conversation'}).waitFor();
 for(let i=0;i<300;i++){const s=await page.evaluate(()=>window.muon.state());if(s.workerReady&&s.audioReady)break;if(i===299)throw Error('Audio host unavailable');await new Promise(r=>setTimeout(r,100));}
 const settings=await page.evaluate(port=>window.muon.ttsSave({name:'Fixture',baseUrl:`http://127.0.0.1:${port}/v1`,model:'fixture',voice:'default',key:'fixture'}),server.address().port),id=settings.ttsProviders[0].id;
 await page.evaluate(()=>window.muon.saveSettings({speakerId:'not-a-real-audio-device'}));
 await assert.rejects(page.evaluate(id=>window.muon.ttsTest(id),id),/speaker/i);
 await page.evaluate(()=>window.muon.saveSettings({speakerId:'default'}));await page.evaluate(id=>window.muon.ttsTest(id),id);
 console.log('PASS: unavailable speaker reports an error; system default speaker plays the fixture');
 }finally{if(app)await app.close();if(server){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}const target=path.resolve(profile);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('muon-speaker-'))throw Error('Unexpected test profile');fs.rmSync(target,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
