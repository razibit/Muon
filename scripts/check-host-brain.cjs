#!/usr/bin/env node
'use strict';
// Run through the interactive user's Windows Explorer process. This is a
// read-only comparison of the user's brain and a staged recovered copy.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const stage=path.resolve(String(process.argv[2]||'')),root=path.resolve(__dirname,'..','user-data');
if(path.dirname(stage).toLowerCase()!==root.toLowerCase()||!/^muon-recovery-[a-f0-9]{32}$/i.test(path.basename(stage)))throw new Error('Choose the named recovery staging folder.');
const report=path.join(stage,'host-check.json'),main=path.join(process.env.APPDATA,'windows-learning-agent','runtime','brain.sqlite'),candidate=path.join(stage,'brain.reconciled.sqlite');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');let output;
try{
 if(fs.existsSync(main+'-wal')||fs.existsSync(main+'-shm'))throw new Error('The user brain has an open journal; stop its worker before recovery.');
 const db=new DatabaseSync(main,{readOnly:true});try{
  const integrity=db.prepare('PRAGMA integrity_check').get().integrity_check;db.prepare('ATTACH DATABASE ? AS recovered').run(candidate);
  const n=sql=>db.prepare(sql).get().n,otherIntegrity=db.prepare('PRAGMA recovered.integrity_check').get().integrity_check;
  output={mainIntegrity:integrity,candidateIntegrity:otherIntegrity,mainSha256:sha(main),candidateSha256:sha(candidate),mainTasks:n('SELECT count(*) n FROM main.tasks'),candidateTasks:n('SELECT count(*) n FROM recovered.tasks'),activeTasks:n("SELECT count(*) n FROM main.tasks WHERE status IN ('planning','running','investigating')"),missingTasks:n('SELECT count(*) n FROM main.tasks a LEFT JOIN recovered.tasks b ON a.id=b.id WHERE b.id IS NULL OR a.content<>b.content'),missingProcedures:n('SELECT count(*) n FROM main.procedures a LEFT JOIN recovered.procedures b ON a.id=b.id AND a.version=b.version WHERE b.id IS NULL OR a.content<>b.content'),missingFacts:n('SELECT count(*) n FROM main.facts a LEFT JOIN recovered.facts b ON a.id=b.id WHERE b.id IS NULL OR a.value IS NOT b.value OR a.source IS NOT b.source'),missingEvents:n('SELECT count(*) n FROM main.events a WHERE NOT EXISTS(SELECT 1 FROM recovered.events b WHERE a.task_id IS b.task_id AND a.kind=b.kind AND a.created=b.created AND a.content=b.content)'),foreignKeyErrors:db.prepare('PRAGMA recovered.foreign_key_check').all().length};
 }finally{db.close();}
}catch(error){output={error:String(error.message||error)};}
fs.writeFileSync(report,JSON.stringify(output),{flag:'wx'});
