const {_electron:electron}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-visibility-'));
fs.writeFileSync(path.join(profile,'muon-settings.json'),JSON.stringify({activation:'click',mascotScale:145}));
async function launch(){
 const app=await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env:{...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1'}});
 let main,mascot;for(let i=0;i<100&&(!main||!mascot);i++){for(const w of app.windows()){const title=await w.title().catch(()=>'');if(title==='Muon')main=w;if(title==='Muon mascot')mascot=w;}if(!main||!mascot)await new Promise(r=>setTimeout(r,100));}
 assert.ok(main&&mascot);await main.getByRole('button',{name:'Settings',exact:true}).waitFor();await mascot.locator('.resize-grip').waitFor();return {app,main,mascot};
}
async function visible(app){return app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon mascot').isVisible());}
(async()=>{let app;try{
 let {app:running,main}=await launch();app=running;for(let i=0;i<100&&!await visible(app);i++)await new Promise(r=>setTimeout(r,50));assert.equal(await visible(app),true,'initial mascot is visible');
 await main.getByRole('button',{name:'Settings',exact:true}).click();const toggle=main.getByRole('checkbox',{name:'Show mascot'});assert.equal(await toggle.isChecked(),true);
 await app.evaluate(({Menu})=>{const original=Menu.buildFromTemplate;global.__restoreMenu=()=>{Menu.buildFromTemplate=original;};Menu.buildFromTemplate=function(...args){const menu=original.apply(this,args);global.__lastMuonMenu=menu;return menu;};});
 await toggle.locator("..").click();await main.waitForFunction(async()=>!(await window.muon.state()).settings.mascotVisible);assert.equal(await visible(app),false);
 const before=await main.evaluate(()=>window.muon.state());assert.equal(before.settings.mascotScale,145);
 await app.evaluate(({screen})=>{const original={all:screen.getAllDisplays,primary:screen.getPrimaryDisplay};global.__screenRestore=()=>{screen.getAllDisplays=original.all;screen.getPrimaryDisplay=original.primary;screen.emit('display-metrics-changed',{},screen.getPrimaryDisplay(),['workArea']);};const d=original.primary.call(screen),small={...d,workArea:{x:100,y:100,width:200,height:150}};screen.getAllDisplays=()=>[small];screen.getPrimaryDisplay=()=>small;screen.emit('display-metrics-changed',{},small,['workArea']);});
 assert.equal(await visible(app),false);let fitted=await main.evaluate(()=>window.muon.state());assert.equal(fitted.mascotSize.limited,true);assert.equal(fitted.settings.mascotScale,145);assert.equal(fitted.phase,before.phase);
 await app.evaluate(()=>global.__screenRestore());fitted=await main.evaluate(()=>window.muon.state());assert.equal(fitted.mascotSize.limited,false);assert.equal(fitted.settings.mascotScale,145);
 const trayState=await app.evaluate(()=>{const item=global.__lastMuonMenu.items.find(x=>x.label==='Show mascot');return {checked:item.checked,type:item.type};});assert.deepEqual(trayState,{checked:false,type:'checkbox'});
 await app.evaluate(({BrowserWindow})=>{BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').hide();const item=global.__lastMuonMenu.items.find(x=>x.label==='Show mascot');item.click(item);});
 await main.waitForFunction(async()=>(await window.muon.state()).settings.mascotVisible);await new Promise(r=>setTimeout(r,300));assert.equal(await visible(app),true);
 await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Muon').show());await toggle.waitFor({state:"attached"});assert.equal(await toggle.isChecked(),true);
 await toggle.locator("..").click();await main.waitForFunction(async()=>!(await window.muon.state()).settings.mascotVisible);await app.evaluate(()=>global.__restoreMenu());
 await app.close();app=null;({app:running,main}=await launch());app=running;
 assert.equal((await main.evaluate(()=>window.muon.state())).settings.mascotVisible,false);await new Promise(r=>setTimeout(r,500));assert.equal(await visible(app),false);
 await main.getByRole('button',{name:'Settings',exact:true}).click();await main.getByRole('checkbox',{name:'Show mascot'}).locator('..').click();await main.waitForFunction(async()=>(await window.muon.state()).settings.mascotVisible);assert.equal(await visible(app),true);assert.equal((await main.evaluate(()=>window.muon.state())).settings.mascotScale,145);
 console.log('PASS: visibility settings, tray action, hidden startup, and size persistence');
 }catch(error){console.error(error);process.exitCode=1;}finally{if(app)await app.close().catch(()=>{});const target=path.resolve(profile);if(path.dirname(target)!==path.resolve(os.tmpdir())||!path.basename(target).startsWith('muon-visibility-'))throw Error('Unexpected test profile');fs.rmSync(target,{recursive:true,force:true});}})();
