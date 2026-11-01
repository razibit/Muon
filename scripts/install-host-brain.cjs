#!/usr/bin/env node
'use strict';
// Install only a previously compared recovery snapshot through the user's
// Windows session. Both the original and the candidate remain backed up.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const stage=path.resolve(String(process.argv[2]||'')),root=path.resolve(__dirname,'..','user-data');
if(path.dirname(stage).toLowerCase()!==root.toLowerCase()||!/^muon-recovery-[a-f0-9]{32}$/i.test(path.basename(stage))||fs.realpathSync(stage).toLowerCase()!==stage.toLowerCase())throw new Error('Choose the named, non-linked recovery staging folder.');
const report=path.join(stage,'host-install-retry.json'),check=JSON.parse(fs.readFileSync(path.join(stage,'host-check.json'),'utf8')),candidate=path.join(stage,'brain.reconciled.sqlite'),runtime=path.join(process.env.APPDATA,'windows-learning-agent','runtime'),main=path.join(runtime,'brain.sqlite');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');let output;
try{
 if(check.error||check.mainIntegrity!=='ok'||check.candidateIntegrity!=='ok'||check.activeTasks||check.missingTasks||check.missingProcedures||check.missingFacts||check.missingEvents||check.foreignKeyErrors)throw new Error('The read-only comparison did not pass.');
 if(!fs.lstatSync(main).isFile()||fs.lstatSync(main).isSymbolicLink())throw new Error('The user brain is not a regular file.');
 // The read-only comparison can leave an empty SQLite journal and index. Let
 // SQLite clean them; a nonempty journal or another connection stops recovery.
 if(fs.existsSync(main+'-wal')||fs.existsSync(main+'-shm')){
  if(fs.existsSync(main+'-wal')&&fs.statSync(main+'-wal').size!==0)throw new Error('The user brain has a nonempty journal.');
  const cleanup=new DatabaseSync(main);try{if(cleanup.prepare('PRAGMA quick_check(1)').get().quick_check!=='ok')throw new Error('The user brain failed its integrity check.');cleanup.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();}finally{cleanup.close();}
  if(fs.existsSync(main+'-wal')||fs.existsSync(main+'-shm'))throw new Error('The user brain is still in use.');
 }
 if(sha(main)!==check.mainSha256||sha(candidate)!==check.candidateSha256)throw new Error('A brain changed after comparison; inspect it again.');
 const token=crypto.randomUUID(),backup=path.join(runtime,'brain.sqlite.before-codex-reconciliation-'+token+'.sqlite'),pending=path.join(runtime,'brain.sqlite.pending-'+token);
 fs.copyFileSync(main,backup,fs.constants.COPYFILE_EXCL);if(sha(backup)!==check.mainSha256)throw new Error('The original backup did not match.');
 fs.copyFileSync(candidate,pending,fs.constants.COPYFILE_EXCL);if(sha(pending)!==check.candidateSha256)throw new Error('The candidate copy did not match.');
 if(fs.existsSync(main+'-wal')||fs.existsSync(main+'-shm')||sha(main)!==check.mainSha256)throw new Error('The user brain changed while preparing recovery.');
 fs.renameSync(pending,main);
 const db=new DatabaseSync(main,{readOnly:true});try{const integrity=db.prepare('PRAGMA integrity_check').get().integrity_check,tasks=db.prepare('SELECT COUNT(*) n FROM tasks').get().n;if(integrity!=='ok'||tasks!==check.candidateTasks||sha(main)!==check.candidateSha256)throw new Error('Installed brain did not pass verification.');output={installed:true,integrity,tasks,backup};}finally{db.close();}
}catch(error){output={installed:false,error:String(error.message||error)};}
fs.writeFileSync(report,JSON.stringify(output),{flag:'wx'});
