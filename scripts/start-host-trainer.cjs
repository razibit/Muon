#!/usr/bin/env node
'use strict';
// Start the normal Muon app in the caller's Windows session with its opt-in
// trainer pipe. The Electron single-instance lock still prevents duplicates.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const stage=path.resolve(String(process.argv[2]||'')),root=path.resolve(__dirname,'..'),allowed=path.join(root,'user-data'),attempt=String(process.argv[3]||'initial');
if(path.dirname(stage).toLowerCase()!==allowed.toLowerCase()||!/^muon-recovery-[a-f0-9]{32}$/i.test(path.basename(stage))||!/^[a-z0-9-]{1,40}$/i.test(attempt))throw new Error('Choose the named recovery staging folder.');
const child=spawn(path.join(root,'node_modules','electron','dist','electron.exe'),['.'],{cwd:root,env:{...process.env,MUON_TRAINER_PIPE:'1'},detached:true,stdio:'ignore',windowsHide:true});
child.once('error',error=>{fs.writeFileSync(path.join(stage,`host-start-${attempt}.json`),JSON.stringify({started:false,error:error.message}),{flag:'wx'});});
child.once('spawn',()=>{fs.writeFileSync(path.join(stage,`host-start-${attempt}.json`),JSON.stringify({started:true,pid:child.pid}),{flag:'wx'});child.unref();});
