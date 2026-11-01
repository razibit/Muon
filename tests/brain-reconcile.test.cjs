const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite'),{Store}=require('../dist/worker/brain/store.cjs');
const script=path.join(__dirname,'..','scripts','reconcile-brain-snapshots.cjs'),hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('brain reconciliation preserves both histories and refuses conflicting records',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-reconcile-')),base=path.join(dir,'base.sqlite'),other=path.join(dir,'other.sqlite'),dest=path.join(dir,'merged.sqlite');
 t.after(()=>{if(path.resolve(path.dirname(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('muon-reconcile-'))fs.rmSync(dir,{recursive:true,force:true});});
 for(const [file,id] of [[base,'base-task'],[other,'other-task']]){const store=new Store(file);await store.ready;await store.call('saveTask',{task:{id,status:'completed',updatedAt:new Date().toISOString(),context:{}},event:{kind:'fixture',data:{}}});await store.close();}
 const before=[hash(base),hash(other)],run=spawnSync(process.execPath,[script,base,other,dest],{encoding:'utf8',windowsHide:true});assert.equal(run.status,0,run.stderr);assert.deepEqual([hash(base),hash(other)],before);
 const merged=new DatabaseSync(dest,{readOnly:true});assert.equal(merged.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(merged.prepare('SELECT COUNT(*) n FROM tasks').get().n,2);assert.equal(merged.prepare('SELECT COUNT(*) n FROM recovery_merge_events').get().n,1);merged.close();
 const otherDb=new DatabaseSync(other);otherDb.prepare("UPDATE tasks SET content='different' WHERE id='other-task'").run();otherDb.close();const conflict=spawnSync(process.execPath,[script,dest,other,path.join(dir,'conflict.sqlite')],{encoding:'utf8',windowsHide:true});assert.notEqual(conflict.status,0);assert.match(conflict.stderr,/Conflicting tasks/);
});
