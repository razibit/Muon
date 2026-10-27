const {fork}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');

function launch(overrides={}){
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'muon-shell-test-'));
 const child=fork(path.join(root,'dist','worker','index.cjs'),[],{cwd:root,env:{...process.env,AGENT_ROOT:root,AGENT_DATA:data,AGENT_TEST:'1',...overrides},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
 const pending=new Map();let readyResolve,readyReject;
 const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
 child.on('message',m=>{if(m.event==='ready')readyResolve();if(m.event==='fatal')readyReject(new Error(m.data));if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.result);}}});
 child.on('exit',code=>{for(const p of pending.values())p.reject(new Error(`worker exited ${code}`));pending.clear();});
 const call=(op,args={})=>new Promise((resolve,reject)=>{const id=randomUUID();pending.set(id,{resolve,reject});child.send({id,op,args},error=>{if(error){pending.delete(id);reject(error);}});});
 return {child,ready,call,close:async()=>{if(child.connected)await call('shutdown').catch(()=>{});if(child.exitCode===null)await new Promise(resolve=>child.once('exit',resolve));}};
}

test('missing PowerShell is isolated to commands and does not stop voice worker operations',async t=>{
 const unavailable=path.join(os.tmpdir(),'muon-no-powershell.exe');
 const worker=launch({MUON_PWSH_PATH:unavailable,MUON_WINDOWS_POWERSHELL_PATH:unavailable});t.after(()=>worker.close());
 await worker.ready;
 await assert.rejects(worker.call('command',{command:"Write-Output 'no-shell'"}),/PowerShell is unavailable/);
 assert.ok((await worker.call('state')).skills);
 assert.equal(await worker.call('voiceConfigure',{pauseMs:900,endPhrases:['go ahead']}),null);
});

test('missing pwsh falls back to installed Windows PowerShell',async t=>{
 const fallback=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 if(!fs.existsSync(fallback)){t.skip('Windows PowerShell is not installed at its standard path');return;}
 const worker=launch({MUON_PWSH_PATH:path.join(os.tmpdir(),'muon-no-pwsh.exe'),MUON_WINDOWS_POWERSHELL_PATH:fallback});t.after(()=>worker.close());
 await worker.ready;
 const result=await worker.call('command',{command:"Write-Output 'fallback-ok'"});
 assert.match(result.stdout,/fallback-ok/);assert.equal(result.exitCode,0);
});

test('a command runner exit rejects the active command while the agent worker stays alive',async t=>{
 const fallback=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 if(!fs.existsSync(fallback)){t.skip('Windows PowerShell is not installed at its standard path');return;}
 const worker=launch({MUON_PWSH_PATH:path.join(os.tmpdir(),'muon-no-pwsh.exe'),MUON_WINDOWS_POWERSHELL_PATH:fallback});t.after(()=>worker.close());
 await worker.ready;
 const running=worker.call('command',{command:'Start-Sleep -Seconds 5'}).then(value=>({value}),error=>({error}));
 await new Promise(resolve=>setTimeout(resolve,300));
 await worker.call('stop');
 const cancelled=await running;assert.match(cancelled.error?.message||'',/Command worker stopped/);
 assert.ok((await worker.call('state')).skills);
});
