import {installMemory} from './memory';
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
fs.mkdirSync(path.dirname(workerData.file),{recursive:true});
const db=new DatabaseSync(workerData.file);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY); INSERT OR IGNORE INTO schema_version VALUES(1);
 CREATE TABLE IF NOT EXISTS procedures(id TEXT,version INTEGER,title TEXT,description TEXT,status TEXT,content TEXT,successes INTEGER DEFAULT 0,PRIMARY KEY(id,version));
 CREATE VIRTUAL TABLE IF NOT EXISTS procedure_search USING fts5(key UNINDEXED,text);
 CREATE TABLE IF NOT EXISTS vectors(key TEXT PRIMARY KEY,model TEXT,vector TEXT);
 CREATE TABLE IF NOT EXISTS pending_vectors(key TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,status TEXT,updated TEXT,content TEXT);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,task_id TEXT,kind TEXT,created TEXT,content TEXT);
 CREATE INDEX IF NOT EXISTS event_task ON events(task_id,seq);
 CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY,type TEXT,name TEXT,aliases TEXT);
 CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY,entity_id TEXT REFERENCES entities(id),predicate TEXT,value TEXT,source TEXT,task_id TEXT,verified TEXT,supersedes TEXT);
 CREATE TABLE IF NOT EXISTS bindings(request TEXT PRIMARY KEY,procedure_id TEXT,version INTEGER,inputs TEXT);
 CREATE TABLE IF NOT EXISTS config(key TEXT PRIMARY KEY,value TEXT);`);
const all=(sql:string,...args:any[])=>db.prepare(sql).all(...args) as any[];
const get=(sql:string,...args:any[])=>db.prepare(sql).get(...args) as any;
const run=(sql:string,...args:any[])=>db.prepare(sql).run(...args);
let transactionDepth=0;
function transaction(fn:()=>any){if(transactionDepth)return fn();db.exec('BEGIN IMMEDIATE');transactionDepth++;try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}finally{transactionDepth--;}}
const event=(taskId:string|null,kind:string,value:any)=>run('INSERT INTO events(task_id,kind,created,content) VALUES(?,?,?,?)',taskId,kind,new Date().toISOString(),JSON.stringify(value));
if(!get('SELECT version FROM schema_version WHERE version=2')){
 // VACUUM INTO includes committed WAL data; copying only the main file does not.
 if(get('SELECT COUNT(*) AS n FROM tasks').n>0){const backup=workerData.file+'.before-contract-v2.'+Date.now()+'.sqlite';db.prepare('VACUUM INTO ?').run(backup);}
 transaction(()=>{
  db.exec(`CREATE TABLE IF NOT EXISTS intent_routes(key TEXT PRIMARY KEY,content TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS recovery_experiences(id INTEGER PRIMARY KEY,task_id TEXT,goal_key TEXT,fingerprint TEXT,content TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS recovery_lookup ON recovery_experiences(goal_key,fingerprint);
   CREATE TABLE IF NOT EXISTS task_reports(task_id TEXT,source TEXT,classification TEXT,PRIMARY KEY(task_id,source));
   INSERT INTO schema_version VALUES(2);`);
 });
}
const ops:Record<string,(a:any)=>any>={
 saveTask:a=>transaction(()=>{if(a.event?.kind==='action.dispatched'&&a.task.context?.memoryRevision!==undefined&&a.task.context.memoryRevision!==ops.memoryRevision({}))throw Object.assign(new Error('Memory changed before action dispatch; resolve inputs again.'),{notDispatched:true});if(a.memoryRecord)ops.remember(a.memoryRecord);run('INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated=excluded.updated,content=excluded.content',a.task.id,a.task.status,a.task.updatedAt,JSON.stringify(a.task,(key,value)=>key==='imageDataUrl'?undefined:value));if(a.event)event(a.task.id,a.event.kind,a.event.data);return a.task;}),
 task:a=>{const r=get('SELECT content FROM tasks WHERE id=?',a.id);return r?JSON.parse(r.content):null;},
 tasks:()=>all('SELECT content FROM tasks ORDER BY updated DESC LIMIT 100').map(r=>JSON.parse(r.content)),
 unfinished:()=>all("SELECT content FROM tasks WHERE status NOT IN ('completed','cancelled') ORDER BY updated DESC").map(r=>JSON.parse(r.content)),
 intentRoute:a=>{const r=get('SELECT content FROM intent_routes WHERE key=?',a.key);return r?JSON.parse(r.content):null;},
 saveIntentRoute:a=>{run('INSERT OR REPLACE INTO intent_routes VALUES(?,?)',a.key,JSON.stringify(a.intent));return true;},
 recoveryExperience:a=>{run('INSERT INTO recovery_experiences(task_id,goal_key,fingerprint,content) VALUES(?,?,?,?)',a.taskId,a.goalKey,a.fingerprint,JSON.stringify(a.content));return true;},
 recoveryExperiences:a=>all('SELECT content FROM recovery_experiences WHERE goal_key=? ORDER BY id DESC LIMIT 12',a.goalKey).map(r=>JSON.parse(r.content)),
 taskReports:()=>all('SELECT * FROM task_reports'),
 recordTaskReport:a=>transaction(()=>{if(!Array.isArray(a.taskIds)||typeof a.source!=='string'||a.classification!=='blocked-before-cancellation')throw new Error('Invalid task report');let recorded=0;for(const id of a.taskIds){if(get('SELECT status FROM tasks WHERE id=?',id)?.status!=='cancelled')continue;recorded+=Number(run('INSERT OR IGNORE INTO task_reports VALUES(?,?,?)',id,a.source,a.classification).changes);}return {recorded};}),
 event:a=>{event(a.taskId||null,a.kind,a.data);return true;},
 events:a=>all('SELECT * FROM events WHERE task_id=? ORDER BY seq DESC LIMIT 300',a.taskId).reverse().map(r=>({...r,content:JSON.parse(r.content)})),
 procedure:a=>{const r=get('SELECT content FROM procedures WHERE id=? AND version=?',a.id,a.version);return r?JSON.parse(r.content):null;},
 procedures:()=>all('SELECT content,successes FROM procedures ORDER BY rowid DESC LIMIT 10000').map(r=>({...JSON.parse(r.content),successes:r.successes})),
 catalog:()=>all('SELECT id,version,title,description,status,successes FROM procedures ORDER BY rowid DESC'),
 latestVersion:a=>get('SELECT COALESCE(MAX(version),0) AS version FROM procedures WHERE id=?',a.id).version,
 candidates:a=>(a.keys as string[]).slice(0,8).flatMap(key=>{const separator=key.lastIndexOf('@'),row=get('SELECT content FROM procedures WHERE id=? AND version=?',key.slice(0,separator),Number(key.slice(separator+1)));return row?[JSON.parse(row.content)]:[];}),
 saveProcedure:a=>transaction(()=>{const p=a.procedure;run('INSERT INTO procedures(id,version,title,description,status,content) VALUES(?,?,?,?,?,?)',p.id,p.version,p.title,p.description,p.status,JSON.stringify(p));run('INSERT INTO procedure_search(key,text) VALUES(?,?)',`${p.id}@${p.version}`,p.title+' '+p.description);run('INSERT OR IGNORE INTO pending_vectors(key) VALUES(?)',`${p.id}@${p.version}`);event(a.taskId||null,'graph.revision',{id:p.id,version:p.version,evidence:a.evidence||[]});return p;}),
 promote:a=>transaction(()=>{const row=get('SELECT content FROM procedures WHERE id=? AND version=?',a.id,a.version);if(!row)return null;const p=JSON.parse(row.content);p.status='verified';run('UPDATE procedures SET status=?,content=?,successes=successes+1 WHERE id=? AND version=?','verified',JSON.stringify(p),a.id,a.version);event(a.taskId,'graph.verified',{id:a.id,version:a.version});return p;}),
 search:a=>{const words=String(a.query).match(/[\p{L}\p{N}_-]+/gu)||[];if(!words.length)return [];return all('SELECT key FROM procedure_search WHERE procedure_search MATCH ? ORDER BY rank,rowid DESC LIMIT 30',words.slice(0,30).map(w=>'"'+w+'"').join(' OR ')).map(r=>r.key);},
 vectors:()=>all('SELECT * FROM vectors').map(r=>({...r,vector:JSON.parse(r.vector)})),
 pendingVectors:()=>all('SELECT key FROM pending_vectors ORDER BY rowid LIMIT 100').map(r=>r.key),
 vector:a=>transaction(()=>{run('INSERT OR REPLACE INTO vectors VALUES(?,?,?)',a.key,a.model,JSON.stringify(a.vector));run('DELETE FROM pending_vectors WHERE key=?',a.key);return true;}),
 binding:a=>{const r=get('SELECT * FROM bindings WHERE request=?',a.request);return r?{procedureId:r.procedure_id,version:r.version,inputs:JSON.parse(r.inputs)}:null;},
 verifiedBindings:a=>all("SELECT b.request,b.inputs,p.content FROM bindings b JOIN procedures p ON p.id=b.procedure_id AND p.version=b.version WHERE p.status='verified' AND substr(b.request,1,3)='v2:' AND substr(b.request,4,5)=? AND substr(b.request,instr(b.request,char(10))+1)=?",a.prefix,a.context).map(r=>({request:r.request.slice(3,r.request.indexOf('\n')),inputs:JSON.parse(r.inputs),procedure:JSON.parse(r.content)})),
 saveBinding:a=>{run('INSERT OR REPLACE INTO bindings VALUES(?,?,?,?)',a.request,a.procedureId,a.version,JSON.stringify(a.inputs));return true;},
 memory:()=>({entities:all('SELECT * FROM entities').map(r=>({...r,aliases:JSON.parse(r.aliases)})),facts:all('SELECT * FROM facts f WHERE NOT EXISTS(SELECT 1 FROM facts n WHERE n.supersedes=f.id)').map(r=>({...r,value:JSON.parse(r.value)}))}),
 remember:a=>transaction(()=>{
  if(!['user','observed','inferred'].includes(a.source))throw new Error('Invalid fact provenance');
  run('INSERT INTO entities VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',a.entity.id,a.entity.type,a.entity.name,JSON.stringify(a.entity.aliases||[]));
  if(a.source==='user')run('UPDATE entities SET name=?,aliases=? WHERE id=?',a.entity.name,JSON.stringify(a.entity.aliases||[]),a.entity.id);
  if(a.supersedes&&!get('SELECT id FROM facts WHERE id=? AND entity_id=? AND predicate=? AND NOT EXISTS(SELECT 1 FROM facts n WHERE n.supersedes=?)',a.supersedes,a.entity.id,a.predicate,a.supersedes))throw new Error('Correction must reference the current fact for this entity and predicate');
  run('INSERT INTO facts VALUES(?,?,?,?,?,?,?,?)',a.id,a.entity.id,a.predicate,JSON.stringify(a.value),a.source,a.taskId||null,new Date().toISOString(),a.supersedes||null);if(a.meta){if(a.replaceCurrent)run(`UPDATE memory_meta SET forgotten=1 WHERE scope=? AND COALESCE(owner,'')=COALESCE(?,'') AND fact_id IN (SELECT id FROM facts WHERE entity_id=? AND predicate=? AND id<>?)`,a.meta.scope,a.meta.owner,a.entity.id,a.predicate,a.id);run('INSERT INTO memory_meta(fact_id,scope,owner,revision,evidence,expires) VALUES(?,?,?,?,?,?)',a.id,a.meta.scope,a.meta.owner,a.meta.revision,a.meta.evidence,a.meta.expires);run('DELETE FROM bindings');}event(a.taskId||null,'memory.fact',{id:a.id,entityId:a.entity.id,source:a.source,supersedes:a.supersedes||null});return {id:a.id};
 }),
 config:a=>{const r=get('SELECT value FROM config WHERE key=?',a.key);return r?JSON.parse(r.value):null;},
 setConfig:a=>{run('INSERT OR REPLACE INTO config VALUES(?,?)',a.key,JSON.stringify(a.value));return true;},
 integrity:()=>get('PRAGMA quick_check'),
 close:()=>{db.close();return true;}
};
installMemory(db,ops);
parentPort!.on('message',({id,op,args})=>{try{if(!ops[op])throw new Error('Unknown storage operation');parentPort!.postMessage({id,result:ops[op](args||{})});}catch(e:any){parentPort!.postMessage({id,error:e.message,notDispatched:e.notDispatched===true});}});
parentPort!.postMessage({ready:true});
