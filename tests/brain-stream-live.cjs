// Explicit synthetic Meta streaming probe. It never dispatches the returned graph.
const fs=require('node:fs'),path=require('node:path'),{performance}=require('node:perf_hooks');
const {z}=require('zod'),{zodToJsonSchema}=require('zod-to-json-schema');
const {procedureSchema,validateGraph,validateBindings}=require('../dist/worker/brain/graph.cjs');

async function run(){
 if(!process.argv.includes('--live')){console.log('Opt-in probe: pass --live to call Meta with synthetic data.');return;}
 const envFile=path.join(__dirname,'..','.env');
 if(!process.env.MODEL_API_KEY&&fs.existsSync(envFile))for(const line of fs.readFileSync(envFile,'utf8').split(/\r?\n/)){const m=line.match(/^MODEL_API_KEY=(.*)$/);if(m)process.env.MODEL_API_KEY=m[1];}
 if(!process.env.MODEL_API_KEY)throw new Error('MODEL_API_KEY is not configured');
 const resultSchema=z.object({procedure:procedureSchema,inputs:z.record(z.unknown())}).strict();
 const schema=zodToJsonSchema(resultSchema,{$refStrategy:'none'});delete schema.$schema;
 const start=performance.now();const signal=AbortSignal.timeout(60000);
 const response=await fetch('https://api.meta.ai/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${process.env.MODEL_API_KEY}`,'Content-Type':'application/json','Accept':'text/event-stream'},signal,body:JSON.stringify({model:'muse-spark-1.3-contributor',messages:[{role:'system',content:'Return a valid executable Muon procedure graph using the provided schema. This is a synthetic test. Use no tools, no inputs and a single return node with empty values and a short summary.'},{role:'user',content:'Create a one-step graph that says the synthetic test is ready.'}],response_format:{type:'json_schema',json_schema:{name:'muon_result',schema}},reasoning_effort:'minimal',max_tokens:6500,stream:true,stream_options:{include_usage:true},prompt_cache_key:'muon-stream-probe-v1'})});
 if(!response.ok)throw new Error(`Meta returned HTTP ${response.status}`);
 if(!response.body)throw new Error('Meta returned no stream body');
 const headersMs=Math.round(performance.now()-start);let buffer='',dataLines=[],content='',firstTextMs=null,done=false,finishReason=null,usage=null,chunks=0;
 const event=()=>{if(!dataLines.length)return;const data=dataLines.join('\n');dataLines=[];if(data==='[DONE]'){done=true;return;}const item=JSON.parse(data);if(item.usage)usage=item.usage;const choice=item.choices?.[0];if(choice?.finish_reason)finishReason=choice.finish_reason;const text=choice?.delta?.content;if(typeof text==='string'&&text){if(firstTextMs===null)firstTextMs=Math.round(performance.now()-start);content+=text;chunks++;if(content.length>1000000)throw new Error('Stream content exceeded probe limit');}};
 const decoder=new TextDecoder();for await(const part of response.body){buffer+=decoder.decode(part,{stream:true});if(buffer.length>1000000)throw new Error('Stream event exceeded probe limit');let newline;while((newline=buffer.indexOf('\n'))>=0){let line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);if(line.endsWith('\r'))line=line.slice(0,-1);if(!line)event();else if(line.startsWith('data:'))dataLines.push(line.slice(5).replace(/^ /,''));}}
 buffer+=decoder.decode();if(buffer.trim().startsWith('data:'))dataLines.push(buffer.trim().slice(5).replace(/^ /,''));event();
 const completeMs=Math.round(performance.now()-start);if(!done)throw new Error('Stream ended without [DONE]');if(finishReason!=='stop')throw new Error(`Stream finished with ${finishReason||'no finish reason'}`);if(firstTextMs===null)throw new Error('Stream produced no content');
 const result=resultSchema.parse(JSON.parse(content));validateGraph(result.procedure);validateBindings(result.procedure.inputs,result.inputs);
 if(result.procedure.nodes.length!==1||result.procedure.nodes[0].kind!=='return'||result.procedure.inputs.length!==0)throw new Error('Graph did not satisfy the synthetic one-return-node task');
 console.log(JSON.stringify({scope:'One synthetic one-return-node graph, no tools executed; not a large-task benchmark',headersMs,firstTextMs,completeMs,chunks,finishReason,validGraph:true,nodeCount:result.procedure.nodes.length,usage:usage?{promptTokens:usage.prompt_tokens,completionTokens:usage.completion_tokens,cachedTokens:usage.prompt_tokens_details?.cached_tokens}:null}));
}
run().catch(error=>{console.error('Streaming probe failed:',error.message);process.exitCode=1;});
