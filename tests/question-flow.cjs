const {_electron:electron}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {WebSocketServer}=require('ws'),{once}=require('node:events');
const root=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-question-flow-'));
fs.writeFileSync(path.join(profile,'muon-settings.json'),JSON.stringify({activation:'click',mascotVisible:false,mascotScale:100,mascotPosition:{x:350,y:300}}));
async function windows(app){let main,mascot;for(let i=0;i<100&&(!main||!mascot);i++){for(const w of app.windows()){const title=await w.title().catch(()=>'');if(title==='Muon')main=w;if(title==='Muon mascot')mascot=w;}if(!main||!mascot)await new Promise(r=>setTimeout(r,100));}assert.ok(main&&mascot);await mascot.locator('.resize-grip').waitFor({state:'attached'});return {main,mascot};}
async function until(fn,label,timeout=15000){const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+label);}
async function submitFixture(main,ask){
 const p={id:randomUUID(),version:1,title:'Question fixture',description:'Controlled question',inputs:[],outputs:[{name:'result',type:ask.outputType,description:'result'}],entry:'ask',nodes:[{id:'ask',kind:'ask',label:'Question',output:'answer',next:'done',...ask},{id:'done',kind:'return',label:'Done',values:{result:{$ref:'locals.answer'}},summary:'Fixture complete'}],origin:'fixture'};
 await main.evaluate(p=>window.agent.call('fixtureSubmit',{text:'Question fixture',procedure:p,inputs:{}}),p);
 await until(async()=>!!(await main.evaluate(()=>window.muon.state())).question,'question');
 return (await main.evaluate(()=>window.muon.state())).question;
}
async function completed(main){await until(async()=>(await main.evaluate(()=>window.agent.call('state'))).currentTask?.status==='completed','completion');return (await main.evaluate(()=>window.agent.call('state'))).currentTask.result.values.result;}
async function isVisible(app){return app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').isVisible());}
async function waitQuestionGone(main){await until(async()=>!(await main.evaluate(()=>window.muon.state())).question,'question close');}
(async()=>{let app,server;try{
 server=new WebSocketServer({port:0,host:'127.0.0.1'});await once(server,'listening');const sessions=[];server.on('connection',socket=>{sessions.push(socket);socket.once('message',()=>socket.send(JSON.stringify({sessionId:'fixture'})));});
 const env={...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1',MODEL_API_KEY:'fixture-key',AGENT_TEST_VOICE_URL:`ws://127.0.0.1:${server.address().port}`};
 app=await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env});
 let {main,mascot}=await windows(app);await until(async()=>{const s=await main.evaluate(()=>window.muon.state());return s.workerReady&&s.audioReady;},'worker and audio',30000);
 await main.getByRole('button',{name:'Settings',exact:true}).click();
 await app.evaluate(({Menu})=>{const original=Menu.buildFromTemplate;global.__restoreQuestionMenu=()=>{Menu.buildFromTemplate=original;};Menu.buildFromTemplate=function(...args){const menu=original.apply(this,args);global.__questionMenu=menu;return menu;};});
 const original=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').getBounds());
 const text=await submitFixture(main,{question:'Which name should I use?',outputType:'string'});
 await mascot.getByRole('heading',{name:text.question}).waitFor();await main.getByRole('heading',{name:text.question}).waitFor();
 assert.equal(await main.getByRole('heading',{name:'Settings'}).isVisible(),true);assert.equal(await isVisible(app),true);
 let topmost=false;for(let i=0;i<80&&!topmost;i++){topmost=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').isAlwaysOnTop());if(!topmost)await new Promise(r=>setTimeout(r,100));}if(!topmost)console.log('Prompt warning:',await main.locator('.notice').allTextContents());assert.equal(topmost,true,'the question prompt is kept on top');
 let state=await main.evaluate(()=>window.muon.state());assert.equal(state.settings.mascotVisible,false);assert.equal(state.questionExpanded,true);
 assert.ok(Math.abs(state.settings.mascotPosition.x-original.x)<=3&&Math.abs(state.settings.mascotPosition.y-original.y)<=3,'opening the prompt does not save its expanded bounds as the mascot position');
 if(process.argv.includes('--native')){
  await new Promise(r=>setTimeout(r,350));
  const grip=await mascot.locator('.resize-grip').boundingBox();assert.ok(grip);
  const drag=await app.evaluate(({BrowserWindow,screen},grip)=>{const w=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot'),b=w.getBounds(),h=w.getNativeWindowHandle(),x=Math.round(b.x+grip.x+grip.width/2),y=Math.round(b.y+grip.y+grip.height/2);return {start:screen.dipToScreenPoint({x,y}),end:screen.dipToScreenPoint({x:x-90,y:y-94}),handle:h.length>=8?h.readBigUInt64LE().toString():h.readUInt32LE().toString()};},grip);
  execFileSync('powershell.exe',['-NoProfile','-File',path.join(__dirname,'native-mascot-drag.ps1'),'-Handle',drag.handle,'-StartX',String(drag.start.x),'-StartY',String(drag.start.y),'-EndX',String(drag.end.x),'-EndY',String(drag.end.y)],{encoding:'utf8',timeout:15000,stdio:'pipe'});
  await until(async()=>(await main.evaluate(()=>window.muon.state())).settings.mascotScale>=140,'resize while prompting');await main.evaluate(()=>window.muon.setMascotSize(100,true));await until(async()=>(await main.evaluate(()=>window.muon.state())).settings.mascotScale===100,'restore mascot scale');
 }
 await mascot.getByLabel('Your answer').fill('Draft name');await mascot.getByRole('button',{name:'Later'}).click();
 await until(async()=>{const s=await main.evaluate(()=>window.muon.state());return !!s.question&&!s.questionExpanded;},'later');
 assert.equal(await isVisible(app),true);await mascot.getByRole('button',{name:'Open question'}).click();await mascot.getByRole('heading',{name:text.question}).waitFor();assert.equal(await mascot.getByLabel('Your answer').inputValue(),'Draft name');
 await mascot.getByRole('button',{name:'Later'}).click();await until(async()=>!(await main.evaluate(()=>window.muon.state())).questionExpanded,'later before tray');await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').close());
 await app.evaluate(()=>{const item=global.__questionMenu.items.find(i=>i.label==='Answer pending question');if(!item?.visible)throw Error('Tray question action is unavailable');item.click(item);});await mascot.getByRole('heading',{name:text.question}).waitFor();assert.equal(await mascot.getByLabel('Your answer').inputValue(),'Draft name');await app.evaluate(()=>global.__restoreQuestionMenu());
 await app.evaluate(({BrowserWindow,screen})=>{const real={all:screen.getAllDisplays,primary:screen.getPrimaryDisplay};global.__restoreScreen=()=>{screen.getAllDisplays=real.all;screen.getPrimaryDisplay=real.primary;screen.emit('display-metrics-changed',{},screen.getPrimaryDisplay(),['workArea']);};const d=real.primary.call(screen),fake={...d,workArea:{x:100,y:100,width:420,height:390}};screen.getAllDisplays=()=>[fake];screen.getPrimaryDisplay=()=>fake;screen.emit('display-metrics-changed',{},fake,['workArea']);});
 const constrained=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').getBounds());assert.ok(constrained.x>=98&&constrained.y>=98&&constrained.x+constrained.width<=522&&constrained.y+constrained.height<=492);
 await app.evaluate(()=>global.__restoreScreen());
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').close());assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').isVisible()),false);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').show());await main.getByRole('heading',{name:text.question}).waitFor();
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').close());
 if(process.argv.includes('--native')){
  const input=mascot.getByLabel('Your answer');await input.fill('');await input.scrollIntoViewIfNeeded();const rect=await input.boundingBox();assert.ok(rect);
  const target=await app.evaluate(({BrowserWindow,screen},rect)=>{const w=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot'),b=w.getBounds(),h=w.getNativeWindowHandle();return {point:screen.dipToScreenPoint({x:Math.round(b.x+rect.x+rect.width/2),y:Math.round(b.y+rect.y+rect.height/2)}),handle:h.length>=8?h.readBigUInt64LE().toString():h.readUInt32LE().toString()};},rect);
  execFileSync('powershell.exe',['-NoProfile','-File',path.join(__dirname,'native-question-input.ps1'),'-Handle',target.handle,'-X',String(target.point.x),'-Y',String(target.point.y),'-Text','Final name'],{encoding:'utf8',timeout:15000,stdio:'pipe'});
 }else{await mascot.getByLabel('Your answer').fill('Final name');await mascot.getByLabel('Your answer').press('Enter');}
 await waitQuestionGone(main);assert.equal(await completed(main),'Final name');assert.equal(await isVisible(app),false);
 state=await main.evaluate(()=>window.muon.state());assert.equal(state.settings.mascotVisible,false);assert.equal(state.settings.mascotScale,100);

 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').show());
 const boolean=await submitFixture(main,{question:'Continue with this?',outputType:'boolean'});await mascot.getByRole('heading',{name:boolean.question}).waitFor();
 await main.evaluate(()=>window.agent.call('voiceStart'));await until(()=>sessions.length>0,'controlled voice connection');
 sessions[0].send(JSON.stringify({type:'speechStart',turnId:'invalid'}));sessions[0].send(JSON.stringify({type:'speechEnd',turnId:'invalid'}));sessions[0].send(JSON.stringify({type:'speechComplete',turnId:'invalid',transcript:'Maybe'}));
 await mascot.locator('.q-error').waitFor();await main.locator('.q-error').waitFor();assert.match(await mascot.locator('.q-error').textContent(),/Yes or No/);assert.equal((await main.evaluate(()=>window.muon.state())).question.id,boolean.id);
 await main.getByRole('button',{name:'No',exact:true}).click();await waitQuestionGone(main);assert.equal(await completed(main),false);

 const choice=await submitFixture(main,{question:'Choose a number',outputType:'number',choices:[{label:'Two',value:2},{label:'Ten',value:10}],allowOther:false});
 await mascot.getByRole('heading',{name:choice.question}).waitFor();assert.equal(await mascot.getByRole('button',{name:'Other',exact:true}).count(),0);await assert.rejects(main.evaluate(q=>window.agent.call('answerQuestion',{taskId:q.taskId,questionId:q.id,value:3}),choice),/available options/);assert.equal((await main.evaluate(()=>window.muon.state())).question.id,choice.id);await mascot.getByRole('button',{name:'B Ten'}).click();await waitQuestionGone(main);assert.equal(await completed(main),10);
 await assert.rejects(main.evaluate(q=>window.agent.call('answerQuestion',{taskId:q.taskId,questionId:q.id,value:2}),choice),/no longer active|transition|cancelled/i);

 const custom=await submitFixture(main,{question:'Choose a color',outputType:'string',choices:[{label:'Blue',value:'blue'},{label:'Green',value:'green'}],allowOther:true});
 await main.getByRole('heading',{name:custom.question}).waitFor();await main.getByRole('button',{name:'Other',exact:true}).click();await main.getByLabel('Other answer').fill('violet');await main.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.equal(await completed(main),'violet');

 for(const kind of ['file','folder']){
  const expected=kind==='file'?'C:\\fixture\\report.txt':'C:\\fixture\\folder';
  await app.evaluate(({dialog},expected)=>{const original=dialog.showOpenDialog;global.__restoreDialog=()=>{dialog.showOpenDialog=original;};dialog.showOpenDialog=async(owner,options)=>{global.__dialogOwner={title:owner.getTitle(),properties:options.properties};return {canceled:false,filePaths:[expected]};};},expected);
  const picker=await submitFixture(main,{question:`Choose a ${kind}`,outputType:'string',inputHint:kind});await mascot.getByRole('heading',{name:picker.question}).waitFor();await mascot.getByRole('button',{name:`Choose ${kind}`}).click();
  await until(async()=>await mascot.getByLabel('Your answer').inputValue()===expected,'file picker value');const owner=await app.evaluate(()=>global.__dialogOwner);assert.equal(owner.title,'Muon mascot');assert.ok(owner.properties.includes(kind==='file'?'openFile':'openDirectory'));await app.evaluate(()=>global.__restoreDialog());
  await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.equal(await completed(main),expected);
 }
 if(process.argv.includes('--native')||process.argv.includes('--picker')){
  const expected=path.join(profile,'chosen.txt');fs.writeFileSync(expected,'controlled fixture');
  const picker=await submitFixture(main,{question:'Choose the test file',outputType:'string',inputHint:'file'});await mascot.getByRole('heading',{name:picker.question}).waitFor();
  const button=mascot.getByRole('button',{name:'Choose file'});await button.scrollIntoViewIfNeeded();const rect=await button.boundingBox();assert.ok(rect);
  const target=await app.evaluate(({BrowserWindow,screen},rect)=>{const w=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot'),b=w.getBounds(),h=w.getNativeWindowHandle();return {point:screen.dipToScreenPoint({x:Math.round(b.x+rect.x+rect.width/2),y:Math.round(b.y+rect.y+rect.height/2)}),handle:h.length>=8?h.readBigUInt64LE().toString():h.readUInt32LE().toString()};},rect);
  execFileSync('powershell.exe',['-NoProfile','-File',path.join(__dirname,'native-question-input.ps1'),'-Handle',target.handle,'-X',String(target.point.x),'-Y',String(target.point.y),'-ClickOnly'],{encoding:'utf8',timeout:15000,stdio:'pipe'});
  const pid=await app.evaluate(()=>process.pid);
  execFileSync('powershell.exe',['-NoProfile','-File',path.join(__dirname,'native-question-picker.ps1'),'-OwnerPid',String(pid),'-FilePath',expected],{encoding:'utf8',timeout:15000,stdio:'pipe'});
  await until(async()=>await mascot.getByLabel('Your answer').inputValue()===expected,'native file picker value');await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.equal(await completed(main),expected);
 }

 const schema={type:'object',properties:{name:{type:'string'},enabled:{type:'boolean'},scores:{type:'array',items:{type:'number'}}},required:['name','enabled','scores']};
 const object=await submitFixture(main,{question:'Enter the details',outputType:'object',inputSchema:schema});await mascot.getByRole('heading',{name:object.question}).waitFor();
 await mascot.getByLabel('name *',{exact:true}).fill('Ada');await mascot.getByRole('button',{name:'Send answer'}).click();await mascot.getByRole('alert').waitFor();assert.equal(await mascot.getByLabel('name *',{exact:true}).inputValue(),'Ada');
 await mascot.getByLabel(/enabled/).selectOption('no');await mascot.getByRole('button',{name:'Add item'}).click();await mascot.getByLabel('Item 1 *',{exact:true}).fill('7');await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.deepEqual(await completed(main),{name:'Ada',enabled:false,scores:[7]});

 const multi=await submitFixture(main,{question:'Choose values',outputType:'array',selection:'multiple',choices:[{label:'Two',value:2},{label:'Four',value:4}],allowOther:false,inputSchema:{type:'array',items:{type:'number'}}});
 await mascot.getByRole('heading',{name:multi.question}).waitFor();await mascot.getByRole('checkbox',{name:'Two'}).check();await mascot.getByRole('checkbox',{name:'Four'}).check();await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.deepEqual(await completed(main),[2,4]);
 const multiOther=await submitFixture(main,{question:'Choose or add a value',outputType:'array',selection:'multiple',choices:[{label:'Two',value:2}],allowOther:true});
 await mascot.getByRole('heading',{name:multiOther.question}).waitFor();await mascot.getByRole('checkbox',{name:'Two'}).check();await mascot.getByRole('button',{name:'Other',exact:true}).click();await mascot.getByLabel(/Other answer type/).selectOption('number');await mascot.getByLabel('Other answer',{exact:true}).fill('9');await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.deepEqual(await completed(main),[2,9]);
 const unstructured=await submitFixture(main,{question:'Enter a list',outputType:'array'});await mascot.getByRole('heading',{name:unstructured.question}).waitFor();await mascot.getByLabel('Your answer').fill('not JSON');await mascot.getByRole('button',{name:'Send answer'}).click();await mascot.getByRole('alert').waitFor();assert.equal(await mascot.getByLabel('Your answer').inputValue(),'not JSON');await mascot.getByLabel('Your answer').fill('[1,"two"]');await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.deepEqual(await completed(main),[1,'two']);
 const flexible=await submitFixture(main,{question:'Enter any value',outputType:'any'});await mascot.getByRole('heading',{name:flexible.question}).waitFor();await mascot.getByLabel(/Answer type/).selectOption('number');await mascot.getByLabel('Your answer').fill('3.5');await mascot.getByRole('button',{name:'Send answer'}).click();await waitQuestionGone(main);assert.equal(await completed(main),3.5);
 const none=await submitFixture(main,{question:'Supply any value',outputType:'any'});await mascot.getByRole('heading',{name:none.question}).waitFor();await mascot.getByLabel(/Answer type/).selectOption('null');await mascot.getByRole('button',{name:/No value \(null\)/}).click();await waitQuestionGone(main);assert.equal(await completed(main),null);

 const legacy=await submitFixture(main,{question:'Choose a fruit',outputType:'string',options:['Apple','Banana']});await mascot.getByRole('heading',{name:legacy.question}).waitFor();
 await main.evaluate(q=>window.agent.call('pauseTask',{taskId:q.taskId}),legacy);await waitQuestionGone(main);await main.evaluate(q=>window.agent.call('resumeTask',{taskId:q.taskId}),legacy);await mascot.getByRole('heading',{name:legacy.question}).waitFor();
 await main.getByRole('button',{name:'Conversation',exact:true}).click();await main.getByRole('textbox',{name:'Answer the question'}).fill('B');await main.getByRole('textbox',{name:'Answer the question'}).press('Enter');await waitQuestionGone(main);assert.equal(await completed(main),'Banana');

 const race=await submitFixture(main,{question:'Choose once',outputType:'string',choices:[{label:'First',value:'first'},{label:'Second',value:'second'}],allowOther:false});await mascot.getByRole('heading',{name:race.question}).waitFor();
 const send=(page,value)=>page.evaluate(({q,value})=>window.agent.call('answerQuestion',{taskId:q.taskId,questionId:q.id,value}),{q:race,value});
 const results=await Promise.allSettled([send(main,'first'),send(mascot,'second')]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);await waitQuestionGone(main);assert.ok(['first','second'].includes(await completed(main)));
 const stopped=await submitFixture(main,{question:'Stop this question',outputType:'string'});await mascot.getByRole('heading',{name:stopped.question}).waitFor();await mascot.getByRole('button',{name:'Stop task'}).click();await waitQuestionGone(main);await until(async()=>(await main.evaluate(()=>window.agent.call('state'))).currentTask?.status==='cancelled','stopped question');
 const interrupted=await submitFixture(main,{question:'Resume this question',outputType:'string'});await mascot.getByRole('heading',{name:interrupted.question}).waitFor();await app.close();app=null;await new Promise(r=>setTimeout(r,500));
 app=await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env});({main,mascot}=await windows(app));await until(async()=>{const s=await main.evaluate(()=>window.muon.state());return s.workerReady&&s.audioReady;},'worker restart',30000);
 const recovered=await main.evaluate(()=>window.agent.call('state'));assert.equal(recovered.currentTask.status,'paused');assert.equal(recovered.currentTask.question.id,interrupted.id);assert.equal((await main.evaluate(()=>window.muon.state())).question,null);
 await main.evaluate(q=>window.agent.call('resumeTask',{taskId:q.taskId}),interrupted);await mascot.getByRole('heading',{name:interrupted.question}).waitFor();await mascot.getByLabel('Your answer').fill('resumed');await mascot.getByLabel('Your answer').press('Enter');await waitQuestionGone(main);assert.equal(await completed(main),'resumed');
 console.log(`PASS: synchronized typed questions and voice validation, mascot-off display, Later, display fitting, app reopening, choices, forms, composer and duplicate answers${process.argv.includes('--native')?', including native pointer, keyboard and file picker':''}`);
 }catch(error){console.error(error);process.exitCode=1;}finally{if(app)await app.close().catch(()=>{});if(server){for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));}const target=path.resolve(profile);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('muon-question-flow-'))throw Error('Unexpected test profile');fs.rmSync(target,{recursive:true,force:true});}})();
