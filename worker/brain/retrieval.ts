import {Worker} from 'node:worker_threads';
import path from 'node:path';
import {Store} from './store';
import type {Procedure} from './graph';
export const EMBEDDING_MODEL='Xenova/all-MiniLM-L6-v2@751bff37182d3f1213fa05d7196b954e230abad9:q8:384';
// A new version with the identical indexed label has the same retrieval text.
// Make it visible immediately while its own background vector is pending.
export function inheritRevisionScores(procedures:Pick<Procedure,'id'|'version'|'title'|'description'>[],scores:Map<string,number>){
 const groups=new Map<string,number>();
 for(const p of procedures){const score=scores.get(`${p.id}@${p.version}`);if(score===undefined)continue;const key=JSON.stringify([p.id,p.title,p.description]);groups.set(key,Math.max(groups.get(key)??-Infinity,score));}
 for(const p of procedures){const score=groups.get(JSON.stringify([p.id,p.title,p.description]));if(score!==undefined){const key=`${p.id}@${p.version}`;scores.set(key,Math.max(scores.get(key)??-Infinity,score));}}
}
// Retain room for validated experience and avoid filling a shortlist with
// revisions of the same failed graph. Relevance still determines ordering;
// execution is separately gated by contracts and current permissions.
export function rankCandidateKeys(procedures:Pick<Procedure,'id'|'version'|'status'>[],scores:Map<string,number>,limit=8){
 const ranked=procedures.filter(p=>p.status!=='stale'&&scores.has(`${p.id}@${p.version}`)).sort((a,b)=>(scores.get(`${b.id}@${b.version}`)||0)-(scores.get(`${a.id}@${a.version}`)||0)||b.version-a.version);
 const picked:string[]=[],counts=new Map<string,number>();
 const add=(p:typeof ranked[number])=>{const key=`${p.id}@${p.version}`;if(picked.includes(key)||(counts.get(p.id)||0)>=2||picked.length>=limit)return false;picked.push(key);counts.set(p.id,(counts.get(p.id)||0)+1);return true;};
 let verified=0;for(const p of ranked)if(p.status==='verified'&&verified<Math.ceil(limit/2)&&add(p))verified++;
 for(const p of ranked)add(p);
 return picked;
}
export class Retriever {
 private worker:Worker|null=null;private sequence=0;private epoch=0;private pending=new Map<number,{resolve:(x:number[])=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();private queue=Promise.resolve<any>(null);
 private vectors:Map<string,number[]>|null=null;
 private indexingEpoch=0;
 constructor(private store:Store,private cache:string,private disabled=false,private warning:(m:string)=>void=()=>{}){}
 embed(text:string):Promise<number[]>{
  const epoch=this.epoch;const work=this.queue.then(()=>{if(epoch!==this.epoch)throw new Error('Encoder stopped');return this.encode(text);});this.queue=work.catch(()=>null);return work;
 }
 private encode(text:string):Promise<number[]>{
  if(this.disabled)return Promise.reject(new Error('Encoder disabled for this fixture'));
  if(!this.worker){this.worker=new Worker(path.join(__dirname,path.basename(__dirname)==='brain'?'../embedding-worker.cjs':'embedding-worker.cjs'),{workerData:{cache:this.cache,revision:EMBEDDING_MODEL.split('@')[1].split(':')[0]}});this.worker.on('message',m=>{const p=this.pending.get(m.id);if(p){clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.vector);}});this.worker.on('error',e=>{for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(e);}this.pending.clear();this.worker=null;});}
  return new Promise((resolve,reject)=>{const id=++this.sequence,timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Embedding model timed out'));},120000);this.pending.set(id,{resolve,reject,timer});this.worker!.postMessage({id,text});});
 }
 async index(p:Procedure,active:()=>boolean=()=>true){if(this.disabled)return;try{const vector=await this.embed(p.title+' '+p.description);if(!active())return;const key=`${p.id}@${p.version}`;await this.store.call('vector',{key,model:EMBEDDING_MODEL,vector});this.vectors?.set(key,vector);}catch(e:any){if(active())this.warning('Semantic index unavailable; using indexed labels. '+e.message);}}
 warm(){if(!this.disabled)void this.embed('warm').catch(()=>{});}
 startIndexing(signal:AbortSignal,taskId:string){
  if(this.disabled)return;const epoch=++this.indexingEpoch,active=()=>epoch===this.indexingEpoch&&!signal.aborted;
  void (async()=>{const keys=await this.store.call<string[]>('pendingVectors');for(const key of keys){if(!active())break;const split=key.lastIndexOf('@');const p=await this.store.call<Procedure|null>('procedure',{id:key.slice(0,split),version:Number(key.slice(split+1))});if(!p||!active())continue;const start=Date.now();await this.index(p,active);if(active())await this.store.call('event',{taskId,kind:'index.timing',data:{latencyMs:Date.now()-start}});}})().catch(()=>{});
 }
 stopIndexing(){this.indexingEpoch++;}
 async search(query:string,allowFixture=false):Promise<Procedure[]>{
  const [catalog,lexical]=await Promise.all([this.store.call<Pick<Procedure,'id'|'version'|'status'|'title'|'description'|'trainingEnvironment'>[]>('catalog'),this.store.call<string[]>('search',{query})]);
  const procedures=allowFixture?catalog:catalog.filter(p=>p.trainingEnvironment!=='fixture');
  if(!procedures.length)return [];
  const scores=new Map<string,number>();lexical.forEach((k,i)=>scores.set(k,0.3/(i+1)));
  if(!this.disabled)try{const vector=await this.embed(query);if(!this.vectors){const saved=await this.store.call<any[]>('vectors');this.vectors=new Map(saved.filter(row=>row.model===EMBEDDING_MODEL).map(row=>[row.key,row.vector]));}for(const [key,stored] of this.vectors)if(stored.length===vector.length){const cosine=stored.reduce((sum:number,x:number,i:number)=>sum+x*vector[i],0);scores.set(key,(scores.get(key)||0)+cosine);}}catch(e:any){this.warning('Semantic retrieval unavailable; using indexed labels. '+e.message);}
  inheritRevisionScores(procedures,scores);const keys=rankCandidateKeys(procedures,scores);
  return this.store.call<Procedure[]>('candidates',{keys});
 }
 async close(){this.stopIndexing();this.epoch++;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('Encoder stopped'));}this.pending.clear();const worker=this.worker;this.worker=null;this.queue=Promise.resolve(null);await worker?.terminate();}
}
