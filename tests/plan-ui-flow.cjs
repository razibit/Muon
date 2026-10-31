const { _electron: electron }=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'muon-plan-ui-'));
(async()=>{let app;try{
 fs.writeFileSync(path.join(profile,'muon-settings.json'),JSON.stringify({activation:'click'}));
 app=await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],env:{...process.env,MUON_TEST_INSTANCE:'1',MUON_TEST_USER_DATA:profile,AGENT_TEST:'1',AGENT_TEST_MODEL:'delayed'}});
 let main;for(let i=0;i<150&&!main;i++){for(const p of app.windows())if(await p.title().catch(()=> '')==='Muon')main=p;if(!main)await new Promise(r=>setTimeout(r,100));}
 assert.ok(main,'Muon main window');await main.waitForFunction(()=>window.muon.state().then(s=>s.workerReady&&s.audioReady),null,{timeout:30000});
 await main.getByRole('button',{name:'Tasks',exact:true}).click();
 const seed=await main.evaluate(procedure=>window.agent.call('fixtureSubmit',{text:'Initial verified fixture',procedure}),{id:'seedgraph',version:1,title:'Delayed test task helper',description:'A verified fixture',entry:'done',inputs:[],outputs:[],nodes:[{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}],origin:'fixture'});
 await main.waitForFunction(id=>window.agent.call('getTask',{taskId:id}).then(x=>x.task?.status==='completed'),seed.id);
 const slow=await main.evaluate(()=>window.agent.call('submitTask',{text:'delayed test task'}));
 await main.getByRole('button',{name:/delayed test task/}).click();
 await main.getByText('Possible starting points').waitFor();await main.getByText('These are previously verified procedures that may help. They are not yet a plan for this task.').waitFor();
 await main.waitForFunction(id=>window.agent.call('getTask',{taskId:id}).then(x=>x.events.some(e=>e.kind==='timing.ui'&&e.content.metric==='previewPaintMs')),slow.id);
 await main.evaluate(id=>window.agent.call('cancelTask',{taskId:id}),slow.id);
 const nodes=Array.from({length:59},(_,i)=>({id:'n'+i,kind:'ask',label:'Question '+i,question:'Question '+i,output:'answer'+i,outputType:'string',next:i===58?'done':'n'+(i+1)}));
 nodes.push({id:'done',kind:'return',label:'Done',values:{},summary:'Done'});
 const task=await main.evaluate(procedure=>window.agent.call('fixtureSubmit',{text:'Large graph display fixture',procedure}),{id:'largegraph',version:1,title:'Large graph fixture',description:'Controlled display test',entry:'n0',inputs:[],outputs:[],nodes,origin:'fixture'});
 await main.getByRole('button',{name:/Large graph display fixture/}).click();
 await main.locator('.graph-node').first().waitFor();assert.equal(await main.locator('.graph-node').count(),24);
 await main.getByRole('button',{name:'Show more steps'}).click();assert.equal(await main.locator('.graph-node').count(),48);
 await main.waitForFunction(id=>window.agent.call('getTask',{taskId:id}).then(x=>x.events.some(e=>e.kind==='timing.ui'&&e.content.metric==='graphPaintMs'&&e.content.from==='task-created')),task.id,{timeout:10000});
 console.log('PASS: honest preview and incremental graph render; scoped paint timings are recorded');
 }finally{if(app)await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
