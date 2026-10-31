import { Worker } from 'node:worker_threads';
import path from 'node:path';
export class Store {
 private worker:Worker; private sequence=0; private pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>();private closed=false;private closing:Promise<void>|null=null;
 readonly ready:Promise<void>;
 constructor(file:string){
  this.worker=new Worker(path.join(__dirname,path.basename(__dirname)==='brain'?'../storage-worker.cjs':'storage-worker.cjs'),{workerData:{file}});
  this.ready=new Promise((resolve,reject)=>{this.worker.on('message',m=>{if(m.ready)resolve();const p=this.pending.get(m.id);if(p){this.pending.delete(m.id);m.error?p.reject(Object.assign(new Error(m.error),{notDispatched:m.notDispatched===true})):p.resolve(m.result);}});this.worker.on('error',e=>{this.closed=true;reject(e);for(const p of this.pending.values())p.reject(e);this.pending.clear();});this.worker.on('exit',()=>{this.closed=true;const error=new Error('Storage worker exited');reject(error);for(const p of this.pending.values())p.reject(error);this.pending.clear();});});
 }
 async call<T=any>(op:string,args:any={}):Promise<T>{await this.ready;if(this.closed)throw new Error('Storage is closed');return new Promise((resolve,reject)=>{const id=++this.sequence;this.pending.set(id,{resolve,reject});try{this.worker.postMessage({id,op,args});}catch(e){this.pending.delete(id);reject(e);}});}
 async close(){if(this.closing)return this.closing;if(this.closed)return;this.closing=(async()=>{try{await this.call('close');}finally{this.closed=true;await this.worker.terminate();}})();return this.closing;}
}
