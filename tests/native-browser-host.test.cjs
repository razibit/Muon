const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),{randomUUID}=require('node:crypto');
const {BrowserBridge,MUON_EXTENSION_ID}=require('../dist/worker/brain/browser-bridge.cjs');
const host=path.join(__dirname,'..','dist','worker','brain','native-browser-host.cjs');
async function waitFor(fn,timeout=10000){const end=Date.now()+timeout;while(Date.now()<end){const value=fn();if(value)return value;await new Promise(resolve=>setTimeout(resolve,30));}throw new Error('Timed out waiting for native host');}

test('a native host identifies before pairing and reconnects after the worker restarts', {timeout:30000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-native-reconnect-')),id=randomUUID();let bridge,buffer=Buffer.alloc(0);const messages=[];
 const child=spawn(process.execPath,[host,dir,`chrome-extension://${MUON_EXTENSION_ID}/`],{stdio:['pipe','pipe','pipe'],windowsHide:true});
 t.after(async()=>{await bridge?.close().catch(()=>{});child.stdin.end();if(child.exitCode===null){await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,2000))]);if(child.exitCode===null)child.kill();}if(path.resolve(path.dirname(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('muon-native-reconnect-'))fs.rmSync(dir,{recursive:true,force:true});});
 function send(value){const body=Buffer.from(JSON.stringify(value)),header=Buffer.alloc(4);header.writeUInt32LE(body.length);child.stdin.write(Buffer.concat([header,body]));}
 child.stdout.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);while(buffer.length>=4&&buffer.length>=4+buffer.readUInt32LE(0)){const n=buffer.readUInt32LE(0),message=JSON.parse(buffer.subarray(4,4+n));buffer=buffer.subarray(4+n);messages.push(message);if(message.type==='request'&&message.method==='release')send({type:'response',id:message.id,result:{released:true}});}});
 // Identity can arrive before the TCP connection and must follow authentication.
 send({type:'hello',id,label:'Fixture',channel:'chrome'});await new Promise(resolve=>setTimeout(resolve,150));bridge=new BrowserBridge(dir);await bridge.start();
 await waitFor(()=>messages.some(m=>m.type==='status'&&!m.paired));send({type:'pair',label:'Fixture',channel:'chrome'});await waitFor(()=>bridge.has(id));assert.ok(messages.some(m=>m.type==='pair-result'&&m.ok));
 await bridge.close();bridge=new BrowserBridge(dir);await bridge.start();await waitFor(()=>bridge.has(id));assert.equal(bridge.list()[0].label,'Fixture');assert.ok(messages.some(m=>m.type==='host-status'&&m.connected===false));
});
