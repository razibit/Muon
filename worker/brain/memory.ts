import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';

export function validateMemoryValue(value:any,depth=0):void {
 if(depth>20)throw new Error('Memory value is nested too deeply');
 if(value===null||typeof value==='string'||typeof value==='boolean')return;
 if(typeof value==='number'&&Number.isFinite(value))return;
 if(Array.isArray(value)){if(value.length>10000)throw new Error('Memory list is too large');value.forEach(v=>validateMemoryValue(v,depth+1));return;}
 if(!value||typeof value!=='object')throw new Error('Memory needs a structured JSON value');
 for(const [key,v] of Object.entries(value)){if(['__proto__','constructor','prototype'].includes(key))throw new Error('Invalid memory field');validateMemoryValue(v,depth+1);}
 for(const key of ['entityRef','artifactRef'])if(key in value&&(Object.keys(value).length!==1||typeof value[key]!=='string'||!value[key]))throw new Error('Invalid memory reference');
}

export function installMemory(db:DatabaseSync,ops:Record<string,(a:any)=>any>){
 const all=(sql:string,...args:any[])=>db.prepare(sql).all(...args) as any[];
 const get=(sql:string,...args:any[])=>db.prepare(sql).get(...args) as any;
 const run=(sql:string,...args:any[])=>db.prepare(sql).run(...args);
 db.exec(`CREATE TABLE IF NOT EXISTS memory_meta(fact_id TEXT PRIMARY KEY,scope TEXT NOT NULL,owner TEXT,revision INTEGER NOT NULL,evidence TEXT,expires TEXT,forgotten INTEGER DEFAULT 0);
 CREATE VIRTUAL TABLE IF NOT EXISTS entity_search USING fts5(id UNINDEXED,label);
 INSERT INTO entity_search SELECT id,name || ' ' || aliases FROM entities WHERE id NOT IN (SELECT id FROM entity_search);
 CREATE INDEX IF NOT EXISTS fact_lookup ON facts(entity_id,predicate);
 CREATE INDEX IF NOT EXISTS memory_revision ON memory_meta(revision);
 INSERT OR IGNORE INTO memory_meta(fact_id,scope,revision) SELECT id,CASE WHEN source='inferred' THEN 'task' ELSE 'user' END,rowid FROM facts;`);
 if(!get('SELECT key FROM config WHERE key=?','sharedMemoryMigration')){
  db.exec('BEGIN IMMEDIATE');try{
   run('DELETE FROM config WHERE key IN (?,?)','browserSites','browser');
   run("DELETE FROM bindings WHERE procedure_id IN (SELECT id FROM procedures WHERE content LIKE '%browser.%')");
   run('INSERT INTO config VALUES(?,?)','sharedMemoryMigration','1');db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 const revision=()=>get('SELECT COALESCE(MAX(revision),0) AS n FROM memory_meta').n as number;
 const snapshot=(a:any={})=>{
  const terms=String(a.query||'').toLowerCase().match(/[\p{L}\p{N}_-]+/gu)||[];
  const entities=(a.entityId?all('SELECT * FROM entities WHERE id=?',a.entityId):terms.length?all('SELECT * FROM entities WHERE id IN (SELECT id FROM entity_search WHERE entity_search MATCH ? LIMIT 100)',terms.slice(0,30).map(t=>'"'+t+'"').join(' OR ')):all('SELECT * FROM entities ORDER BY id LIMIT 500')).map(e=>({...e,aliases:JSON.parse(e.aliases)}));
  const selected=entities.filter(e=>!a.type||a.type===e.type),ids=selected.map(e=>e.id);
  const clauses=['m.forgotten=0','NOT EXISTS(SELECT 1 FROM facts n WHERE n.supersedes=f.id)'],params:any[]=[];
  clauses.push('f.entity_id IN ('+ids.map(()=>'?').join(',')+')');params.push(...ids);
  if(a.predicate){clauses.push('f.predicate=?');params.push(a.predicate);}
  if(a.scope){clauses.push('m.scope=?');params.push(a.scope);}
  if(!a.includeTask){clauses.push("(m.scope<>'task' OR m.owner=?)");params.push(a.taskId||'');}
  const facts=ids.length?all('SELECT f.*,m.scope,m.owner,m.revision,m.evidence,m.expires FROM facts f JOIN memory_meta m ON m.fact_id=f.id WHERE '+clauses.join(' AND ')+' ORDER BY m.revision DESC LIMIT ?',...params,Math.min(a.limit||100,500)).map(f=>({...f,value:JSON.parse(f.value),evidence:f.evidence?JSON.parse(f.evidence):null})):[];
  return {entities:selected.filter(e=>facts.some(f=>f.entity_id===e.id)||a.entityId===e.id),facts,revision:revision()};
 };
 ops.ensureEntity=a=>{const e=a.entity;if(!e?.id||!e.type||!e.name)throw new Error('Invalid entity');run('INSERT INTO entities VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',e.id,e.type,e.name,JSON.stringify(e.aliases||[]));run('DELETE FROM entity_search WHERE id=?',e.id);run('INSERT INTO entity_search VALUES(?,?)',e.id,e.name+' '+(e.aliases||[]).join(' '));return e;};
 const oldRemember=ops.remember;
 ops.remember=a=>{
  validateMemoryValue(a.value);
  if(!a.entity?.id||!a.entity.type||!a.entity.name||typeof a.predicate!=='string'||!a.predicate)throw new Error('Memory needs an entity and field');
  const refs=(v:any):void=>{if(!v||typeof v!=='object')return;if(v.entityRef&&!get('SELECT id FROM entities WHERE id=?',v.entityRef)&&v.entityRef!==a.entity.id)throw new Error('Unknown entity reference');Object.values(v).forEach(refs);};refs(a.value);
  if(a.expectedRevision!==undefined&&a.expectedRevision!==revision())throw new Error('Memory changed; resolve it again before correcting');
  if(a.source==='observed'&&!a.evidence)throw new Error('Observed memory requires evidence');
  const scope=a.source==='inferred'?'task':a.scope||'user';if(!['user','device','task'].includes(scope))throw new Error('Invalid memory scope');
  const n=revision()+1;const result=oldRemember({...a,id:a.id||randomUUID(),meta:{scope,owner:scope==='task'?a.taskId||null:a.owner||null,revision:n,evidence:a.evidence?JSON.stringify(a.evidence):null,expires:a.expires||null}});run('DELETE FROM entity_search WHERE id=?',a.entity.id);run('INSERT INTO entity_search VALUES(?,?)',a.entity.id,a.entity.name+' '+(a.entity.aliases||[]).join(' '));return {...result,revision:n};
 };
 ops.memory=()=>snapshot({includeTask:true,limit:500});
 ops.memoryFind=a=>snapshot(a);
 ops.memoryRevision=()=>revision();
 ops.memoryResolve=a=>{
  const found=snapshot(a);const eligible=found.facts.filter(f=>f.source!=='inferred');const temporary=eligible.filter(f=>f.scope==='task'&&f.owner===a.taskId);const facts=temporary.length?temporary:eligible;
  const live=facts.filter(f=>!f.expires||Date.parse(f.expires)>Date.now());
  const values=new Set(live.map(f=>JSON.stringify(f.value)));
  return {status:!facts.length?'missing':!live.length?'stale':values.size>1||new Set(live.map(f=>f.entity_id)).size>1?'ambiguous':'resolved',...found,...(live.length===1?{value:live[0].value,factId:live[0].id}:values.size===1&&live.length?{value:live[0].value,factId:live[0].id}:{})};
 };
 ops.memoryForget=a=>{const f=get('SELECT fact_id FROM memory_meta WHERE fact_id=?',a.id);if(!f)throw new Error('Memory fact not found');run('UPDATE memory_meta SET forgotten=1,revision=? WHERE fact_id=?',revision()+1,a.id);run('DELETE FROM bindings');return {forgotten:true};};
}
