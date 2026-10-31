#!/usr/bin/env node
'use strict';

// A single-use local message exercise. This server never contacts a messaging
// service; its only write is an exclusive receipt inside its new temp folder.
const http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const token=process.argv[2];
if(!/^[a-f0-9]{32}$/.test(token||''))throw new Error('Provide a random fixture token.');
const folder=path.join(os.tmpdir(),'MuonMessageLesson-'+token),receipt=path.join(folder,'sent.txt');
fs.mkdirSync(folder);
const route='/muon-message-'+token;
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><title>Local messaging exercise</title>
<body><h1>Local messaging exercise</h1><p>This is a local simulation, not a messaging service.</p>
<button id="chat">Message yourself</button><section id="conversation" hidden><h2>Message yourself</h2>
<label>Message <input id="message" aria-label="Message" maxlength="500"></label>
<button id="send">Send</button><p id="status" aria-live="polite"></p></section>
<script>
const chat=document.getElementById('chat'),conversation=document.getElementById('conversation'),message=document.getElementById('message'),send=document.getElementById('send'),status=document.getElementById('status');
chat.addEventListener('click',()=>{conversation.hidden=false;chat.hidden=true;});
send.addEventListener('click',async()=>{const value=message.value;if(!value)return;send.disabled=true;try{const response=await fetch(location.pathname+'/receipt',{method:'POST',headers:{'Content-Type':'text/plain'},body:value});if(!response.ok)throw Error('receipt failed');status.textContent='Sent locally: '+value;}catch{status.textContent='Local send failed';send.disabled=false;}});
</script></body></html>`;
const server=http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method==='GET'&&req.url===route){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'unsafe-inline'"});res.end(html);return;}
 if(req.method==='POST'&&req.url===route+'/receipt'){
  let body='',size=0;req.setEncoding('utf8');req.on('data',part=>{size+=Buffer.byteLength(part);if(size<=2000)body+=part;});
  req.on('end',()=>{if(!body||size>2000||/[\r\n]/.test(body)){res.writeHead(400).end();return;}try{fs.writeFileSync(receipt,body,{flag:'wx'});res.writeHead(201).end('recorded');}catch(error){res.writeHead(error.code==='EEXIST'?409:500).end();}});return;
 }
 res.writeHead(404).end();
});
server.listen(0,'127.0.0.1',()=>{const url='http://127.0.0.1:'+server.address().port+route;fs.writeFileSync(path.join(folder,'info.json'),JSON.stringify({url,receipt,pid:process.pid}),{flag:'wx'});});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>process.exit(0)));
