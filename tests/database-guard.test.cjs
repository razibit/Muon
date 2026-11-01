const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../dist/worker/brain/store.cjs');
const {DatabaseGuard}=require('../dist/worker/brain/database-guard.cjs');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function cleanup(dir){if(path.resolve(path.dirname(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('muon-db-'))fs.rmSync(dir,{recursive:true,force:true});}

test('a replaced database is detected and the open connection is backed up',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-db-identity-')),file=path.join(dir,'brain.sqlite');t.after(()=>cleanup(dir));
 const seed=new DatabaseSync(file);seed.exec('CREATE TABLE marker(value TEXT)');seed.close();const fd=fs.openSync(file,'r'),session=new DatabaseSync(':memory:');session.exec("CREATE TABLE tasks(id TEXT); INSERT INTO tasks VALUES('original-task')");
 const guard=new DatabaseGuard(file,session,fd);guard.check();fs.renameSync(file,file+'.old');const replacement=new DatabaseSync(file);replacement.exec("CREATE TABLE replacement_marker(value TEXT); INSERT INTO replacement_marker VALUES('preserve')");replacement.close();const before=hash(file);
 assert.throws(()=>guard.check(),/replaced while Muon was using it/);assert.equal(hash(file),before);const backup=fs.readdirSync(dir).find(name=>/^brain\.sqlite\.detached-recovery-.*\.sqlite$/.test(name));assert.ok(backup,'consistent detached backup');
 const recovered=new DatabaseSync(path.join(dir,backup),{readOnly:true});assert.equal(recovered.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.ok(recovered.prepare('SELECT id FROM tasks WHERE id=?').get('original-task'));recovered.close();guard.close();session.close();
});

test('an invalid main and journal pair is checked on a copy before touching the original',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-db-preflight-')),good=path.join(dir,'good.sqlite'),file=path.join(dir,'brain.sqlite');let store=new Store(good),second;await store.ready;await store.close();store=new Store(good);await store.ready;
 t.after(async()=>{await second?.close().catch(()=>{});await store.close().catch(()=>{});cleanup(dir);});await store.call('saveTask',{task:{id:'original-task',status:'completed',updatedAt:new Date().toISOString(),context:{}}});
 const other=new DatabaseSync(file);other.exec("PRAGMA journal_mode=WAL; CREATE TABLE unrelated(value BLOB); WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<400) INSERT INTO unrelated SELECT zeroblob(3000) FROM n");other.close();fs.copyFileSync(good+'-wal',file+'-wal');
 const beforeMain=hash(file),beforeWal=hash(file+'-wal');second=new Store(file);await assert.rejects(second.ready,/startup inspection failed/i);assert.equal(hash(file),beforeMain);assert.equal(hash(file+'-wal'),beforeWal);await second.close().catch(()=>{});
});

test('Windows prevents ordinary renaming of an open SQLite brain', {skip:process.platform!=='win32'},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-db-lock-')),file=path.join(dir,'brain.sqlite'),store=new Store(file);await store.ready;t.after(async()=>{await store.close().catch(()=>{});cleanup(dir);});
 assert.throws(()=>fs.renameSync(file,file+'.old'),error=>['EBUSY','EPERM','EACCES'].includes(error.code));assert.equal((await store.call('integrity')).quick_check,'ok');
});
