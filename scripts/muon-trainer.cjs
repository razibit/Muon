#!/usr/bin/env node
'use strict';
const net=require('node:net'),fs=require('node:fs');
const pipe=process.env.MUON_TRAINER_PIPE&&process.env.MUON_TRAINER_PIPE!=='1'?process.env.MUON_TRAINER_PIPE:process.platform==='win32'?`\\\\.\\pipe\\muon-trainer-${String(process.env.USERNAME||'user').replace(/[^a-z0-9_-]/gi,'_')}`:`/tmp/muon-trainer-${process.getuid?.()||0}.sock`;
const [op,arg='{}']=process.argv.slice(2);
if(!op){console.error('Usage: node scripts/muon-trainer.cjs OP [JSON | - for stdin]');process.exit(2);}
let args;try{args=JSON.parse(arg==='-'?fs.readFileSync(0,'utf8'):arg);}catch(error){console.error('Invalid JSON:',error.message);process.exit(2);}
const socket=net.createConnection(pipe);let buffer='';socket.setEncoding('utf8');
socket.on('connect',()=>socket.write(JSON.stringify({id:1,op,args})+'\n'));
socket.on('data',chunk=>{buffer+=chunk;const at=buffer.indexOf('\n');if(at<0)return;try{const response=JSON.parse(buffer.slice(0,at));if(response.error){console.error(response.error);process.exitCode=1;}else console.log(JSON.stringify(response.result,null,2));}catch(error){console.error(error.message);process.exitCode=1;}socket.end();});
socket.on('error',error=>{console.error('Cannot reach the opt-in Muon training interface:',error.message);process.exitCode=1;});
