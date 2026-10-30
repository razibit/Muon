import {parentPort,workerData} from 'node:worker_threads';
let encoder:any;
parentPort!.on('message',async({id,text})=>{try{
 if(!encoder){const {pipeline,env}=await import('@huggingface/transformers');env.cacheDir=workerData.cache;encoder=await pipeline('feature-extraction','Xenova/all-MiniLM-L6-v2',{dtype:'q8',device:'cpu',revision:workerData.revision});}
 const result=await encoder(String(text),{pooling:'mean',normalize:true});parentPort!.postMessage({id,vector:Array.from(result.data)});
}catch(e:any){parentPort!.postMessage({id,error:e.message});}});
