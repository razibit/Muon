import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {MUON_EXTENSION_ID} from './browser-bridge';

// Chrome launches this process with binary-framed JSON on stdin/stdout.
// Stdout must contain protocol frames only; never write diagnostics there.
const dataDir=process.argv[2],origin=process.argv[3];
if(!dataDir||origin!==`chrome-extension://${MUON_EXTENSION_ID}/`)process.exit(1);
let socket:net.Socket|null=null,input=Buffer.alloc(0),lineBuffer='',stopped=false,retry:NodeJS.Timeout|null=null;
function nativeSend(value:any){const bytes=Buffer.from(JSON.stringify(value),'utf8');if(bytes.length>1024*1024)return;const header=Buffer.alloc(4);header.writeUInt32LE(bytes.length);process.stdout.write(Buffer.concat([header,bytes]));}
function reconnect(){if(stopped||retry)return;retry=setTimeout(()=>{retry=null;connect();},1000);}
function connect(){
 if(stopped||socket)return;let endpoint:any;try{endpoint=JSON.parse(fs.readFileSync(path.join(dataDir,'browser-bridge-endpoint.json'),'utf8'));if(!Number.isInteger(endpoint.port)||typeof endpoint.secret!=='string')throw new Error('invalid endpoint');}catch{reconnect();return;}
 const client=net.createConnection({host:'127.0.0.1',port:endpoint.port});socket=client;lineBuffer='';
 client.on('connect',()=>{client.write(JSON.stringify({type:'host',secret:endpoint.secret})+'\n');nativeSend({type:'host-status',connected:true});});
 client.on('data',chunk=>{lineBuffer+=chunk.toString('utf8');if(lineBuffer.length>4_000_000){client.destroy();return;}let n;while((n=lineBuffer.indexOf('\n'))>=0){const line=lineBuffer.slice(0,n);lineBuffer=lineBuffer.slice(n+1);try{nativeSend(JSON.parse(line));}catch{client.destroy();return;}}});
 client.on('error',()=>{});client.on('close',()=>{if(socket===client)socket=null;nativeSend({type:'host-status',connected:false});reconnect();});
}
process.stdin.on('data',chunk=>{
 input=Buffer.concat([input,chunk]);while(input.length>=4){const length=input.readUInt32LE(0);if(length>4_000_000){process.exit(1);return;}if(input.length<4+length)return;const body=input.subarray(4,4+length);input=input.subarray(4+length);try{const message=JSON.parse(body.toString('utf8'));if(socket&&!socket.destroyed)socket.write(JSON.stringify(message)+'\n');else if(message?.type==='pair')nativeSend({type:'pair-result',ok:false,error:'Open Muon and try pairing again.'});}catch{process.exit(1);return;}}
});
process.stdin.on('end',()=>{stopped=true;if(retry)clearTimeout(retry);socket?.destroy();process.exit(0);});
process.stdin.on('error',()=>process.exit(1));process.stdout.on('error',()=>process.exit(1));connect();
