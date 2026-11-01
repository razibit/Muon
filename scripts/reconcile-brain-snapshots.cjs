#!/usr/bin/env node
'use strict';

// Merge two independently checked SQLite snapshots into a new file. Never use
// this on a running database or replace either source; conflicting records
// stop the merge for human review. Original event sequence numbers are kept in
// a separate mapping because SQLite event IDs are local to each brain.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const [baseArg,otherArg,destArg]=process.argv.slice(2);
if(!baseArg||!otherArg||!destArg)throw new Error('Usage: node --experimental-sqlite scripts/reconcile-brain-snapshots.cjs BASE DETACHED NEW_DESTINATION');
const [base,other,dest]=[baseArg,otherArg,destArg].map(value=>path.resolve(value));
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
if(same(base,other)||same(base,dest)||same(other,dest)||fs.existsSync(dest))throw new Error('Use two different sources and a new destination.');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function verify(db,name){const result=db.prepare('PRAGMA '+name+'.integrity_check(1)').get();if(result.integrity_check!=='ok')throw new Error(name+' snapshot failed integrity check');if(db.prepare('PRAGMA '+name+'.foreign_key_check').all().length)throw new Error(name+' snapshot has invalid foreign keys');}
const source=new DatabaseSync(base,{readOnly:true});verify(source,'main');source.prepare('VACUUM INTO ?').run(dest);source.close();
const db=new DatabaseSync(dest);db.prepare('ATTACH DATABASE ? AS incoming').run(other);verify(db,'main');verify(db,'incoming');
const versions=name=>db.prepare('SELECT version FROM '+name+'.schema_version ORDER BY version').all().map(x=>x.version);
if(JSON.stringify(versions('main'))!==JSON.stringify(versions('incoming')))throw new Error('Snapshot schema versions differ; inspect before merging.');
const active=db.prepare("SELECT COUNT(*) n FROM incoming.tasks WHERE status IN ('planning','running','investigating')").get().n;if(active)throw new Error('The detached snapshot contains active tasks; checkpoint it first.');
const records=[
 ['tasks',['id'],['status','updated','content']],['procedures',['id','version'],['title','description','status','content','successes']],
 ['entities',['id'],['type','name','aliases']],['facts',['id'],['entity_id','predicate','value','source','task_id','verified','supersedes']],
 ['memory_meta',['fact_id'],['scope','owner','revision','evidence','expires','forgotten']],['bindings',['request'],['procedure_id','version','inputs']],
 ['config',['key'],['value']],['intent_routes',['key'],['content']],['vectors',['key'],['model','vector']],['pending_vectors',['key'],[]],
 ['task_reports',['task_id','source'],['classification']],['training_runs',['task_id'],['run_id','lesson_id','created','content']],
 ['training_assessments',['id'],['task_id','created','content']],['training_evidence',['id'],['task_id','created','tool','content']],
 ['fixture_quarantine',['procedure_id','version'],['task_id','previous_status','previous_content','migrated']]
];
for(const [table,keys,fields] of records){const info=name=>db.prepare(`PRAGMA ${name}.table_info("${table}")`).all().map(x=>[x.name,x.type,x.pk]);if(JSON.stringify(info('main'))!==JSON.stringify(info('incoming')))throw new Error('Different table schema: '+table);const on=keys.map(k=>`a."${k}"=b."${k}"`).join(' AND '),difference=fields.map(k=>`a."${k}" IS NOT b."${k}"`).join(' OR ')||'0';if(db.prepare(`SELECT 1 FROM main."${table}" a JOIN incoming."${table}" b ON ${on} WHERE ${difference} LIMIT 1`).get())throw new Error('Conflicting '+table+' records; inspect both snapshots.');}
// Concurrent histories for the same subject require a deliberate decision.
if(db.prepare('SELECT 1 FROM main.facts a JOIN incoming.facts b ON a.entity_id=b.entity_id AND a.predicate=b.predicate AND a.value IS NOT b.value LIMIT 1').get())throw new Error('Conflicting remembered facts require review.');
const sourceHash=hash(other),counts={};db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
try{
 db.exec('CREATE TABLE IF NOT EXISTS recovery_merge_events(source_hash TEXT NOT NULL,old_seq INTEGER NOT NULL,new_seq INTEGER NOT NULL,PRIMARY KEY(source_hash,old_seq)); CREATE TABLE IF NOT EXISTS recovery_merge_runs(source_hash TEXT PRIMARY KEY,created TEXT NOT NULL,source_tasks INTEGER NOT NULL)');
 for(const table of ['entities','tasks','procedures','facts','bindings','config','intent_routes','vectors','pending_vectors','task_reports','training_runs','training_assessments','training_evidence','fixture_quarantine'])counts[table]=Number(db.prepare(`INSERT OR IGNORE INTO main."${table}" SELECT * FROM incoming."${table}"`).run().changes);
 const offset=db.prepare('SELECT COALESCE(MAX(revision),0) n FROM main.memory_meta').get().n;
 counts.memory_meta=Number(db.prepare('INSERT OR IGNORE INTO main.memory_meta(fact_id,scope,owner,revision,evidence,expires,forgotten) SELECT fact_id,scope,owner,revision+?,evidence,expires,forgotten FROM incoming.memory_meta').run(offset).changes);
 counts.entity_search=Number(db.prepare('INSERT INTO main.entity_search(id,label) SELECT id,label FROM incoming.entity_search WHERE id NOT IN (SELECT id FROM main.entity_search)').run().changes);
 counts.procedure_search=Number(db.prepare('INSERT INTO main.procedure_search(key,text) SELECT key,text FROM incoming.procedure_search WHERE key NOT IN (SELECT key FROM main.procedure_search)').run().changes);
 counts.recovery_experiences=Number(db.prepare('INSERT INTO main.recovery_experiences(task_id,goal_key,fingerprint,content) SELECT task_id,goal_key,fingerprint,content FROM incoming.recovery_experiences ORDER BY id').run().changes);
 const addEvent=db.prepare('INSERT INTO main.events(task_id,kind,created,content) VALUES(?,?,?,?)'),mapEvent=db.prepare('INSERT INTO main.recovery_merge_events VALUES(?,?,?)');counts.events=0;
 for(const event of db.prepare('SELECT * FROM incoming.events ORDER BY seq').iterate()){const result=addEvent.run(event.task_id,event.kind,event.created,event.content);mapEvent.run(sourceHash,event.seq,Number(result.lastInsertRowid));counts.events++;}
 db.prepare('INSERT INTO main.recovery_merge_runs VALUES(?,?,?)').run(sourceHash,new Date().toISOString(),db.prepare('SELECT COUNT(*) n FROM incoming.tasks').get().n);
 const problems=db.prepare('PRAGMA main.foreign_key_check').all();if(problems.length)throw new Error('Merged snapshot has invalid foreign keys.');db.exec('COMMIT');
}catch(error){db.exec('ROLLBACK');throw error;}
verify(db,'main');console.log(JSON.stringify({destination:dest,sourceSha256:sourceHash,added:counts,integrity:'ok'}));db.close();
