import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

type FileIdentity={dev:bigint;ino:bigint};
const identity=(s:fs.BigIntStats):FileIdentity=>({dev:s.dev,ino:s.ino});
const same=(a:FileIdentity,b:FileIdentity)=>a.dev===b.dev&&a.ino===b.ino;
const state=(file:string)=>{try{const s=fs.statSync(file,{bigint:true});return [s.dev,s.ino,s.size,s.mtimeNs].map(String).join(':');}catch(e:any){if(e.code==='ENOENT')return 'missing';throw e;}};

/** Check a disposable copy before SQLite can checkpoint a damaged live WAL. */
export function preflightBrain(file:string){
 if(!fs.existsSync(file)||fs.statSync(file).size===0)return;
 const before=[state(file),state(file+'-wal')],dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-brain-preflight-')),probe=path.join(dir,'probe');
 try{
  for(const suffix of ['','-wal'])if(fs.existsSync(file+suffix))fs.copyFileSync(file+suffix,path.join(dir,'brain.sqlite'+suffix));
  if(JSON.stringify(before)!==JSON.stringify([state(file),state(file+'-wal')]))throw new Error('Brain files changed during startup inspection. Close the other writer and retry.');
  fs.mkdirSync(probe);for(const suffix of ['','-wal'])if(fs.existsSync(path.join(dir,'brain.sqlite'+suffix)))fs.copyFileSync(path.join(dir,'brain.sqlite'+suffix),path.join(probe,'brain.sqlite'+suffix));
  const copy=new DatabaseSync(path.join(probe,'brain.sqlite'),{readOnly:true});let result:any;
  try{result=copy.prepare('PRAGMA quick_check(1)').get();}finally{copy.close();}
  if(result?.quick_check!=='ok')throw new Error('SQLite integrity check failed.');
  // This is a newly created directory whose parent and prefix are controlled above.
  fs.rmSync(dir,{recursive:true,force:true});
 }catch(error:any){throw new Error('Brain startup inspection failed; the original files were not opened for writing. Diagnostic copy: '+dir+'. '+String(error?.message||error));}
}

/** Hold an independent file handle so replacement is detected before an RPC. */
export class DatabaseGuard {
 private fd:number;private original:FileIdentity;private failure='';
 constructor(private file:string,private db:DatabaseSync,fd?:number){this.fd=fd??fs.openSync(file,'r');this.original=identity(fs.fstatSync(this.fd,{bigint:true}));}
 check(){
  if(this.failure)throw new Error(this.failure);
  let current:FileIdentity|null=null;try{current=identity(fs.statSync(this.file,{bigint:true}));}catch{}
  if(current&&same(this.original,current))return;
  const stem=this.file+'.detached-recovery-'+Date.now()+'-'+randomUUID(),backup=stem+'.sqlite';let saved='';
  try{
   const result=this.db.prepare('PRAGMA quick_check(1)').get() as any;if(result?.quick_check!=='ok')throw new Error('The open database did not pass its integrity check.');
   this.db.prepare('VACUUM INTO ?').run(backup);const check=new DatabaseSync(backup,{readOnly:true});try{if((check.prepare('PRAGMA quick_check(1)').get() as any)?.quick_check!=='ok')throw new Error('The recovered copy did not pass its integrity check.');}finally{check.close();}saved='A consistent recovery copy is at '+backup+'.';
  }catch(error:any){
   try{const raw=stem+'.main',output=fs.openSync(raw,'wx'),buffer=Buffer.alloc(1024*1024),size=Number(fs.fstatSync(this.fd).size);try{for(let pos=0;pos<size;){const n=fs.readSync(this.fd,buffer,0,Math.min(buffer.length,size-pos),pos);if(!n)break;fs.writeSync(output,buffer,0,n);pos+=n;}}finally{fs.closeSync(output);}for(const suffix of ['-wal','-shm'])if(fs.existsSync(this.file+suffix))fs.copyFileSync(this.file+suffix,stem+suffix);saved='Raw recovery files start with '+stem+'.';}catch(copyError:any){saved='Automatic recovery capture failed: '+String(copyError?.message||copyError)+'.';}
  }
  this.failure='The brain database file was replaced while Muon was using it. Work is stopped to protect both histories. '+saved;throw new Error(this.failure);
 }
 close(){fs.closeSync(this.fd);}
}
