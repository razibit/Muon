import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {BrowserTrace} from './browser-trace';

const TRACE_MARKER='MUON_BROWSER_TRACE_V1';
const token=(value?:string)=>value?createHash('sha256').update(value).digest('hex').slice(0,12):undefined;
const label=(value?:string)=>value&&/^[a-z0-9_.-]{1,64}$/i.test(value)?value:undefined;

// This module is included only in development builds. Never write raw browser
// data, user text, URLs, paths, error messages, screenshots, or credentials.
export function writeBrowserTrace(dataDir:string|undefined,event:BrowserTrace){
 try{
  const dir=process.env.MUON_BROWSER_TRACE_DIR||path.join(dataDir||os.tmpdir(),'muon-development-traces');
  fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'browser.jsonl'),previous=path.join(dir,'browser.previous.jsonl');
  try{if(fs.statSync(file).size>=2_000_000){try{fs.unlinkSync(previous);}catch{}fs.renameSync(file,previous);}}catch{}
  const record={marker:TRACE_MARKER,at:new Date().toISOString(),event:label(event.event),task:token(event.taskId),profile:token(event.profileId),driver:label(event.driver),phase:label(event.phase),reason:label(event.reason),durationMs:Number.isFinite(event.durationMs)?event.durationMs:undefined};
  fs.appendFileSync(file,JSON.stringify(record)+'\n',{mode:0o600});
 }catch{/* Diagnostic output must not change task behavior. */}
}
