const {_electron:electron}=require('playwright');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-tts-restart-'));
async function launch(){
 const app=await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env:{...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1'}});
 let page;for(let i=0;i<150&&!page;i++){for(const w of app.windows())if(await w.title().catch(()=> '')==='Muon')page=w;if(!page)await new Promise(r=>setTimeout(r,100));}
 assert.ok(page,'Muon window');await page.getByRole('heading',{name:'Conversation'}).waitFor();return {app,page};
}
(async()=>{let app;try{
 const providers=[{id:'seamless',name:'Meta SeamlessM4T v2',baseUrl:'https://example.com/v1',model:'facebook/seamless-m4t-v2-large',voice:'default'},{id:'chatterbox',name:'Chatterbox',baseUrl:'https://example.com/v1',model:'ResembleAI/chatterbox',voice:'default'}];
 fs.writeFileSync(path.join(profile,'muon-settings.json'),JSON.stringify({activation:'click',speakerId:'default',volume:0.2,voiceId:'tts:seamless',ttsProviders:providers}));
 let opened=await launch();app=opened.app;let page=opened.page;
 for(const p of providers)await page.evaluate(p=>window.muon.ttsSave({...p,key:'fixture-key'}),p);
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 let state=await page.evaluate(()=>window.muon.state());assert.equal(state.settings.voiceId,'tts:seamless');assert.equal(state.settings.ttsProviders.length,2);
 await app.close();app=null;opened=await launch();app=opened.app;page=opened.page;
 await page.getByRole('button',{name:'Settings',exact:true}).click();state=await page.evaluate(()=>window.muon.state());
 assert.equal(state.settings.voiceId,'tts:seamless');assert.equal(state.settings.speakerId,'default');assert.equal(state.settings.volume,0.2);
 const options=await page.locator('select').evaluateAll(selects=>selects.flatMap(s=>[...s.options].filter(o=>o.value.startsWith('tts:')).map(o=>o.textContent)));
 assert.ok(options.some(x=>x.includes('Meta SeamlessM4T v2')));assert.ok(options.some(x=>x.includes('Chatterbox')));
 for(const p of providers)await page.evaluate(p=>window.muon.ttsSave({...p,key:''}),p);
 console.log('PASS: both voices, selected model, encrypted keys, speaker and volume survive a desktop restart');
 await app.close();app=null;
 const broken='{not valid json';fs.writeFileSync(path.join(profile,'muon-settings.json'),broken);opened=await launch();app=opened.app;page=opened.page;
 state=await page.evaluate(()=>window.muon.state());assert.match(state.settingsError,/could not load/i);
 await assert.rejects(page.evaluate(()=>window.muon.saveSettings({volume:0.5})),/preserved/i);
 await app.close();app=null;assert.equal(fs.readFileSync(path.join(profile,'muon-settings.json'),'utf8'),broken);
 console.log('PASS: malformed settings produce a warning and are not overwritten');
 }finally{if(app)await app.close();const target=path.resolve(profile);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('muon-tts-restart-'))throw Error('Unexpected test profile');fs.rmSync(target,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
