const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {Store}=require('../dist/worker/brain/store.cjs'),{validateGraph}=require('../dist/worker/brain/graph.cjs');

test('fixture provenance migration backs up and quarantines only fixture-created procedures',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-provenance-')),file=path.join(dir,'brain.sqlite');let store=new Store(file);await store.ready;
 t.after(async()=>{await store.close().catch(()=>{});if(path.resolve(path.dirname(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('muon-provenance-'))fs.rmSync(dir,{recursive:true,force:true});});
 const graph=()=>validateGraph({id:randomUUID(),version:1,title:'fixture graph',description:'Test',entry:'done',inputs:[],outputs:[],nodes:[{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]});
 const only=graph(),shared=graph(),fixtureShared=graph(),taskId='fixture-task';await store.call('trainingRun',{runId:randomUUID(),taskId,lessonId:'lesson-06',content:{environment:'live',visualFixture:{title:'test'}}});await store.call('trainingRun',{runId:randomUUID(),taskId:'another-fixture',lessonId:'lesson-07',content:{environment:'live',visualFixture:{title:'another'}}});
 for(const p of [only,shared,fixtureShared]){await store.call('saveProcedure',{procedure:p,taskId});await store.call('promote',{id:p.id,version:p.version,taskId});}
 await store.call('promote',{id:shared.id,version:shared.version,taskId:'independently-live'});await store.call('promote',{id:fixtureShared.id,version:fixtureShared.version,taskId:'another-fixture'});await store.call('saveBinding',{request:'fixture-binding',procedureId:only.id,version:1,inputs:{}});
 await store.call('saveTask',{task:{id:'preserved',status:'completed',updatedAt:new Date().toISOString(),context:{}}});await store.close();
 const old=new DatabaseSync(file);old.exec('DELETE FROM schema_version WHERE version=5; DROP TABLE fixture_quarantine');old.close();
 store=new Store(file);await store.ready;const quarantined=await store.call('procedure',{id:only.id,version:1}),stillLive=await store.call('procedure',{id:shared.id,version:1}),quarantinedAgain=await store.call('procedure',{id:fixtureShared.id,version:1});assert.equal(quarantined.status,'candidate');assert.equal(quarantined.trainingEnvironment,'fixture');assert.equal(quarantinedAgain.status,'candidate');assert.equal(quarantinedAgain.trainingEnvironment,'fixture');assert.equal(stillLive.status,'verified');assert.equal(stillLive.trainingEnvironment,undefined);assert.equal((await store.call('binding',{request:'fixture-binding'})).procedureId,only.id);assert.ok(await store.call('task',{id:'preserved'}));await store.close();
 const current=new DatabaseSync(file,{readOnly:true});assert.equal(current.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(current.prepare('SELECT COUNT(*) n FROM fixture_quarantine').get().n,2);current.close();
 const backups=fs.readdirSync(dir).filter(name=>name.startsWith('brain.sqlite.before-fixture-provenance-v5.'));assert.equal(backups.length,1);const backup=new DatabaseSync(path.join(dir,backups[0]),{readOnly:true});assert.equal(backup.prepare('SELECT status FROM procedures WHERE id=? AND version=1').get(only.id).status,'verified');backup.close();
});
