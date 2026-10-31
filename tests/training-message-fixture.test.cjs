const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{randomBytes}=require('node:crypto'),{once}=require('node:events');

test('local messaging fixture records one simulated message and rejects duplicates',async t=>{
 const token=randomBytes(16).toString('hex'),folder=path.join(os.tmpdir(),'MuonMessageLesson-'+token),child=spawn(process.execPath,[path.join(__dirname,'..','scripts','training-message-fixture.cjs'),token],{stdio:'ignore',windowsHide:true});
 t.after(async()=>{if(child.exitCode===null){child.kill();await Promise.race([once(child,'exit'),new Promise(resolve=>setTimeout(resolve,2000))]);}for(const name of ['info.json','sent.txt'])try{fs.unlinkSync(path.join(folder,name));}catch(error){if(error.code!=='ENOENT')throw error;}try{fs.rmdirSync(folder);}catch(error){if(error.code!=='ENOENT')throw error;}});
 const infoFile=path.join(folder,'info.json'),deadline=Date.now()+10000;while(!fs.existsSync(infoFile)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,40));
 assert.ok(fs.existsSync(infoFile),'fixture started');const info=JSON.parse(fs.readFileSync(infoFile,'utf8'));assert.equal(info.pid,child.pid);assert.equal(info.receipt,path.join(folder,'sent.txt'));
 const page=await fetch(info.url);assert.equal(page.status,200);assert.match(await page.text(),/Local messaging exercise/);assert.equal((await fetch(info.url+'/other')).status,404);
 const options={method:'POST',headers:{'Content-Type':'text/plain'},body:'A local test'};assert.equal((await fetch(info.url+'/receipt',options)).status,201);assert.equal(fs.readFileSync(info.receipt,'utf8'),'A local test');assert.equal((await fetch(info.url+'/receipt',options)).status,409);assert.equal(fs.readFileSync(info.receipt,'utf8'),'A local test');
});
