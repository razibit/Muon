const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'muon-resize-flow-'));
const settingsFile = path.join(profile, 'muon-settings.json');
const native = process.argv.includes('--native');
fs.writeFileSync(settingsFile, JSON.stringify({activation:'click'}));

async function launch() {
 const app = await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env:{...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1'}});
 let main, mascot;
 for(let i=0;i<100&&(!main||!mascot);i++){
  for(const page of app.windows()){
   const title=await page.title().catch(()=>'');
   if(title==='Muon')main=page;
   if(title==='Muon mascot')mascot=page;
  }
  if(!main||!mascot)await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.ok(main&&mascot,'main and mascot windows exist');
 await main.getByRole('button',{name:'Settings',exact:true}).waitFor();
 await mascot.locator('.resize-grip').waitFor();
 return {app,main,mascot};
}
async function bounds(app){return app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').getBounds());}
async function waitScale(page,scale){await page.waitForFunction(value=>window.muon.state().then(s=>s.settings.mascotScale===value),scale);}
async function checkTransparency(app,page){
 const png=await page.screenshot({omitBackground:true});
 const pixels=await app.evaluate(({nativeImage},data)=>{const bitmap=nativeImage.createFromBuffer(Buffer.from(data)).toBitmap();let transparent=0,visible=0;for(let i=3;i<bitmap.length;i+=4){if(bitmap[i]===0)transparent++;else if(bitmap[i]>0)visible++;}return {transparent,visible};},Array.from(png));
 assert.ok(pixels.transparent>0&&pixels.visible>0,'mascot has both transparent and visible pixels');
}
function closeTo(actual,expected,tolerance=2){assert.ok(Math.abs(actual-expected)<=tolerance,`${actual} differs from ${expected}`);}
function intersects(a,b){return a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;}

async function nativeDrag(app,main,mascot,direction){
 const initialScale=(await main.evaluate(()=>window.muon.state())).settings.mascotScale;
 await app.evaluate(({BrowserWindow,screen})=>{
  const w=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot');
  BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').hide();
  const area=screen.getPrimaryDisplay().workArea;
  w.setPosition(area.x+Math.min(350,Math.max(100,area.width-300)),area.y+Math.min(300,Math.max(100,area.height-300)));
  w.showInactive();w.moveTop();
 });
 await new Promise(resolve=>setTimeout(resolve,600));
 await mascot.evaluate(()=>{window.__resizeProbe=[];const grip=document.querySelector('.resize-grip');for(const name of ['pointerdown','pointerup','pointercancel','lostpointercapture'])grip.addEventListener(name,()=>window.__resizeProbe.push(name));});
 const target=await app.evaluate(({BrowserWindow,screen},direction)=>{
  const w=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot'),b=w.getBounds(),h=w.getNativeWindowHandle();
  return {before:b,start:screen.dipToScreenPoint({x:b.x+19,y:b.y+16}),end:screen.dipToScreenPoint({x:b.x+19-90*direction,y:b.y+16-94*direction}),handle:h.length===8?h.readBigUInt64LE().toString():h.readUInt32LE().toString()};
 },direction);
 execFileSync('powershell.exe',['-NoProfile','-File',path.join(__dirname,'native-mascot-drag.ps1'),'-Handle',target.handle,'-StartX',String(target.start.x),'-StartY',String(target.start.y),'-EndX',String(target.end.x),'-EndY',String(target.end.y)],{encoding:'utf8',timeout:15000,stdio:'pipe'});
 await main.waitForFunction(value=>window.muon.state().then(s=>s.settings.mascotScale!==value),initialScale,{timeout:5000});
 const events=await mascot.evaluate(()=>window.__resizeProbe),after=await bounds(app),state=await main.evaluate(()=>window.muon.state());
 assert.ok(events.includes('pointerdown')&&events.includes('pointerup'),`physical drag events: ${events.join(', ')}`);
 closeTo(state.settings.mascotScale,initialScale+direction*50,10);
 closeTo(after.x+after.width,target.before.x+target.before.width,3);
 closeTo(after.y+after.height,target.before.y+target.before.height,3);
 assert.equal(JSON.parse(fs.readFileSync(settingsFile,'utf8')).mascotScale,state.settings.mascotScale);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').show());
 return state.settings.mascotScale;
}

(async()=>{
 let app;
 try{
  let {app:running,main,mascot}=await launch();app=running;
  assert.equal((await main.evaluate(()=>window.muon.state())).settings.mascotScale,100);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').isResizable()),false);
  await main.getByRole('button',{name:'Settings',exact:true}).click();
  const slider=main.locator('#mascot-size');await slider.waitFor();
  assert.equal(await slider.inputValue(),'100');
  const original=await bounds(app);
  await slider.focus();await slider.press('Home');await waitScale(main,50);
  let actual=await bounds(app);closeTo(actual.width,90);closeTo(actual.height,94);
  closeTo(actual.x+actual.width,original.x+original.width,3);closeTo(actual.y+actual.height,original.y+original.height,3);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').webContents.send('muon:state',{phase:'idle',questionIndicator:true}));
  await mascot.getByRole('button',{name:'Open question'}).waitFor();
  const controls=await mascot.evaluate(()=>Object.fromEntries(['.resize-grip','.talk','.question-dot','.status-dot'].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,{left:r.left,right:r.right,top:r.top,bottom:r.bottom}];})));
  assert.ok(!intersects(controls['.resize-grip'],controls['.talk']));
  assert.ok(!intersects(controls['.resize-grip'],controls['.question-dot']));
  assert.ok(!intersects(controls['.talk'],controls['.question-dot']));
  assert.ok(!intersects(controls['.status-dot'],controls['.question-dot']));
  await checkTransparency(app,mascot);
  // This fixture only injects the indicator state; question-flow exercises reopening a real pending question.
  await mascot.evaluate(()=>window.muon.open('chat'));
  await main.getByRole('heading',{name:'Conversation'}).waitFor();
  await main.waitForFunction(()=>window.muon.state().then(s=>s.workerReady&&s.audioReady),null,{timeout:30000});
  await main.evaluate(()=>window.agent.call('setModelKey',{key:''}));
  await mascot.getByRole('button',{name:'Talk to Muon'}).click();
  await main.waitForFunction(()=>window.muon.state().then(s=>s.phase==='error'));
  await main.getByRole('button',{name:'Stop task'}).first().click();
  await main.waitForFunction(()=>window.muon.state().then(s=>s.phase==='idle'));
  await main.getByRole('button',{name:'Settings',exact:true}).click();
  await slider.press('ArrowRight');await waitScale(main,55);
  await slider.press('End');await waitScale(main,200);
  actual=await bounds(app);closeTo(actual.width,360);closeTo(actual.height,376);
  await checkTransparency(app,mascot);

  await app.evaluate(({screen})=>{
   const real={getAllDisplays:screen.getAllDisplays,getPrimaryDisplay:screen.getPrimaryDisplay};global.__muonRealScreen=real;
   const primary=real.getPrimaryDisplay.call(screen),fake={...primary,workArea:{x:100,y:100,width:300,height:200}};
   screen.getAllDisplays=()=>[fake];screen.getPrimaryDisplay=()=>fake;screen.emit('display-metrics-changed',{},fake,['workArea']);
  });
  await main.waitForFunction(()=>window.muon.state().then(s=>s.mascotSize.limited&&s.settings.mascotScale===200));
  await main.getByText(/Screen space limits the displayed size/).waitFor();
  actual=await bounds(app);closeTo(actual.width,191);closeTo(actual.height,200);
  await app.evaluate(({screen})=>{const real=global.__muonRealScreen;screen.getAllDisplays=real.getAllDisplays;screen.getPrimaryDisplay=real.getPrimaryDisplay;delete global.__muonRealScreen;screen.emit('display-metrics-changed',{},screen.getPrimaryDisplay(),['workArea']);});
  await main.waitForFunction(()=>window.muon.state().then(s=>!s.mascotSize.limited&&s.settings.mascotScale===200));
  actual=await bounds(app);closeTo(actual.width,360);closeTo(actual.height,376);

  await main.getByRole('button',{name:'Reset size'}).click();await waitScale(main,100);
  if(native){let dragged=await nativeDrag(app,main,mascot,1);await main.waitForFunction(value=>document.querySelector('#mascot-size')?.value===String(value),dragged);dragged=await nativeDrag(app,main,mascot,-1);await main.waitForFunction(value=>document.querySelector('#mascot-size')?.value===String(value),dragged);}
  await mascot.evaluate(()=>{window.__cancelProbe=[];const grip=document.querySelector('.resize-grip');for(const name of ['pointerdown','pointercancel'])grip.addEventListener(name,()=>window.__cancelProbe.push(name));});
  await mascot.mouse.move(19,16);await mascot.mouse.down();
  await mascot.evaluate(()=>document.querySelector('.resize-grip').dispatchEvent(new PointerEvent('pointercancel',{pointerId:1,bubbles:true})));
  await mascot.mouse.up();
  assert.deepEqual(await mascot.evaluate(()=>window.__cancelProbe),['pointerdown','pointercancel']);
  await main.evaluate(()=>{for(const scale of [60,110,195,145])window.muon.setMascotSize(scale,false);window.muon.setMascotSize(145,true);});
  await waitScale(main,145);await main.waitForFunction(()=>document.querySelector('#mascot-size')?.value==='145');
  await main.evaluate(()=>window.muon.resetPosition());
  actual=await bounds(app);
  const area=await app.evaluate(({screen})=>screen.getPrimaryDisplay().workArea);
  assert.ok(actual.x>=area.x-2&&actual.y>=area.y-2&&actual.x+actual.width<=area.x+area.width+2&&actual.y+actual.height<=area.y+area.height+2);
  assert.equal(JSON.parse(fs.readFileSync(settingsFile,'utf8')).mascotScale,145);
  await main.evaluate(()=>window.muon.setMascotSize(135,false));await waitScale(main,135);
  await app.close();app=null;
  const saved=JSON.parse(fs.readFileSync(settingsFile,'utf8'));assert.equal(saved.mascotScale,135,'pending size is flushed on exit');
  ({app:running,main,mascot}=await launch());app=running;
  const restored=await main.evaluate(()=>window.muon.state());assert.equal(restored.settings.mascotScale,135);
  actual=await bounds(app);closeTo(actual.width,243,4);closeTo(actual.height,254,4);
  closeTo(actual.x,saved.mascotPosition.x,3);closeTo(actual.y,saved.mascotPosition.y,3);
  console.log(`PASS: mascot size slider, screen fitting, controls, position reset, and restart persistence${native?', including native pointer drag':''}`);
 }catch(error){console.error(error);process.exitCode=1;}
 finally{
  if(app)await app.close().catch(()=>{});
  const resolved=path.resolve(profile),tempRoot=path.resolve(os.tmpdir());
  if(path.dirname(resolved)!==tempRoot||!path.basename(resolved).startsWith('muon-resize-flow-'))throw new Error('Refusing to remove an unexpected test profile.');
  fs.rmSync(resolved,{recursive:true,force:true});
 }
})();
