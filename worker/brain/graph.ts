import { z } from 'zod';

export const valueType = z.enum(['string','number','boolean','object','array','any']);
export type ValueType = z.infer<typeof valueType>;
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/);
const port = z.object({name, type:valueType, description:z.string().max(500)}).strict();
export const predicateSchema = z.object({ref:z.string(), op:z.enum(['equals','contains','exists','truthy','greater']), value:z.unknown().optional()}).strict();
const base = {id:name, label:z.string().min(1).max(300), next:name.optional(), maxVisits:z.number().int().min(1).max(100).default(1)};
export const nodeSchema = z.discriminatedUnion('kind',[
 z.object({...base,kind:z.literal('observe'),tool:z.string(),args:z.record(z.unknown()),output:name}).strict(),
 z.object({...base,kind:z.literal('action'),tool:z.string(),args:z.record(z.unknown()),output:name,preconditions:z.array(predicateSchema).default([])}).strict(),
 z.object({...base,kind:z.literal('branch'),condition:predicateSchema,otherwise:name}).strict(),
 z.object({...base,kind:z.literal('call'),procedureId:z.string(),version:z.number().int().positive(),entry:name.optional(),args:z.record(z.unknown()),output:name,resultPath:z.string().optional()}).strict(),
 z.object({...base,kind:z.literal('reason'),instruction:z.string().min(1).max(4000),context:z.unknown(),output:name,outputType:valueType}).strict(),
 z.object({...base,kind:z.literal('learn'),instruction:z.string().min(1).max(4000),output:name}).strict(),
 z.object({...base,kind:z.literal('ask'),question:z.string().min(1).max(1000),output:name,outputType:valueType,options:z.array(z.string()).max(10).default([])}).strict(),
 z.object({...base,kind:z.literal('verify'),condition:predicateSchema,message:z.string().max(500)}).strict(),
 z.object({...base,kind:z.literal('return'),values:z.record(z.unknown()),summary:z.string().max(1000)}).strict()
]);
export const procedureSchema=z.object({id:z.string().min(1).max(100),version:z.number().int().positive(),title:z.string().min(1).max(200),description:z.string().min(1).max(2000),inputs:z.array(port).max(30),outputs:z.array(port).max(30),entry:name,entryPoints:z.array(name).max(20).default([]),nodes:z.array(nodeSchema).min(1).max(80),origin:z.enum(['learned','generated','repaired','fixture']).default('generated'),status:z.enum(['candidate','verified','stale']).default('candidate')}).strict();
export type Procedure=z.infer<typeof procedureSchema>;
export type GraphNode=Procedure['nodes'][number];
export type Predicate=z.infer<typeof predicateSchema>;

export function accepts(type:ValueType,value:unknown){return type==='any'||(type==='array'?Array.isArray(value):type==='object'?value!==null&&typeof value==='object'&&!Array.isArray(value):typeof value===type);}
export function parseAnswer(type:ValueType,raw:string):unknown{
 if(type==='string'||type==='any')return raw;
 const text=raw.trim();
 if(type==='boolean'){
  const word=(text.toLowerCase().split(/\s+/)[0]||'').replace(/[^a-z0-9]/g,'');
  if(['true','yes','yeah','yep','y','1'].includes(word))return true;
  if(['false','no','nope','n','0'].includes(word))return false;
  throw new Error('Answer Yes or No.');
 }
 if(type==='number'){
  const value=Number(text);
  if(!text||!Number.isFinite(value))throw new Error('Enter a number.');
  return value;
 }
 let value:unknown;
 try{value=JSON.parse(text);}catch{throw new Error(type==='array'?'Enter a JSON array, e.g. [1, 2].':'Enter a JSON object, e.g. {"key":"value"}.');}
 if(!accepts(type,value))throw new Error(type==='array'?'Answer must be a JSON array.':'Answer must be a JSON object.');
 return value;
}
export function validateBindings(ports:Procedure['inputs'],values:Record<string,unknown>){
 for(const port of ports)if(!Object.hasOwn(values,port.name)||!accepts(port.type,values[port.name]))throw new Error(`Missing or invalid ${port.type} binding: ${port.name}`);
}
export function readRef(scope:any,ref:string):any{
 let value=scope;
 for(const key of ref.split('.')){if(['__proto__','prototype','constructor'].includes(key)||value===null||typeof value!=='object'||!Object.hasOwn(value,key))throw new Error(`Unbound reference: ${ref}`);value=value[key];}
 return value;
}
export function bind(value:any,scope:any):any{
 if(Array.isArray(value))return value.map(v=>bind(v,scope));
 if(value&&typeof value==='object'){
  if(Object.keys(value).length===1&&typeof value.$ref==='string')return readRef(scope,value.$ref);
  return Object.fromEntries(Object.entries(value).map(([key,v])=>{if(['__proto__','prototype','constructor'].includes(key))throw new Error('Invalid binding key');return [key,bind(v,scope)];}));
 }
 return value;
}
export function testPredicate(p:Predicate,scope:any){
 let value:any;try{value=readRef(scope,p.ref);}catch{if(p.op==='exists')return false;throw new Error(`Unbound predicate: ${p.ref}`);}
 switch(p.op){case 'exists':return value!==null&&value!==undefined;case 'truthy':return !!value;case 'equals':return JSON.stringify(value)===JSON.stringify(bind(p.value,scope));case 'contains':return typeof value==='string'?value.includes(String(bind(p.value,scope))):Array.isArray(value)&&value.includes(bind(p.value,scope));case 'greater':return typeof value==='number'&&value>Number(bind(p.value,scope));}
}
export function validateGraph(raw:unknown,lookup?:(id:string,version:number)=>Procedure|undefined):Procedure{
 const p=procedureSchema.parse(raw),ids=new Set(p.nodes.map(n=>n.id));
 if(ids.size!==p.nodes.length)throw new Error('Duplicate node ID');
 if(new Set(p.inputs.map(x=>x.name)).size!==p.inputs.length||new Set(p.outputs.map(x=>x.name)).size!==p.outputs.length)throw new Error('Duplicate port');
 for(const entry of [p.entry,...p.entryPoints])if(!ids.has(entry))throw new Error(`Missing entry ${entry}`);
 for(const n of p.nodes){
  for(const edge of [n.next,...(n.kind==='branch'?[n.otherwise]:[])])if(edge&&!ids.has(edge))throw new Error(`Dangling edge ${n.id} → ${edge}`);
  if(n.kind!=='return'&&!n.next)throw new Error(`Node ${n.id} needs a next node`);
  if(n.kind==='return'&&n.next)throw new Error('Return cannot have a next node');
  if(n.kind==='call'&&lookup){const callee=lookup(n.procedureId,n.version);if(!callee)throw new Error(`Unknown procedure ${n.procedureId}@${n.version}`);if(callee.id===p.id)throw new Error('Recursive procedure calls are not supported');if(n.entry&&![callee.entry,...callee.entryPoints].includes(n.entry))throw new Error('Invalid subprocedure entry');for(const input of callee.inputs)if(!Object.hasOwn(n.args,input.name))throw new Error(`Missing call input ${input.name}`);}
  if(n.kind==='verify'&&n.condition.op==='contains'){
   const direct=n.condition.ref.match(/^locals\.([A-Za-z][A-Za-z0-9_-]*)$/);
   const producers=direct?p.nodes.filter(node=>node.kind==='observe'&&node.output===direct[1]):[];
   if(producers.length===1&&producers[0].kind==='observe'&&producers[0].tool==='browser.observe')throw new Error(`browser.observe returns an object; verify its visible text with ${n.condition.ref}.text`);
  }
 }
 const reachesExit=new Set(p.nodes.filter(n=>n.kind==='return').map(n=>n.id));let changed=true;
 while(changed){changed=false;for(const n of p.nodes)if(!reachesExit.has(n.id)&&[n.next,...(n.kind==='branch'?[n.otherwise]:[])].some(e=>e&&reachesExit.has(e))){reachesExit.add(n.id);changed=true;}}
 for(const n of p.nodes)if(!reachesExit.has(n.id))throw new Error(`No reachable return from ${n.id}`);
 return p;
}

export type Evidence={nodeId:string;kind:'observe'|'reason'|'call'|'action'|'ask';observedStep?:number;stale?:boolean;baseline?:boolean};
export type Frame={id?:string;procedure:Procedure;nodeId:string;inputs:Record<string,any>;locals:Record<string,any>;visits:Record<string,number>;evidence?:Record<string,Evidence>;callerOutput?:string;callerNext?:string;callerResultPath?:string};
export type TaskStatus='planning'|'running'|'waiting'|'paused'|'blocked'|'completed'|'cancelled';
export type Question={id:string;taskId:string;nodeId:string;question:string;outputType:ValueType;options:string[];kind:'input'|'recovery'};
export type Task={id:string;request:string;status:TaskStatus;createdAt:string;updatedAt:string;frames:Frame[];question:Question|null;result:any;error:string|null;steps:number;repairs:number;pendingAction:{nodeId:string;tool:string;args:any;at:string}|null;planRevision:number;context:Record<string,any>;timings:Record<string,number>};

export function graphSlice(task:Task){return task.frames.map((f,depth)=>({depth,procedureId:f.procedure.id,version:f.procedure.version,title:f.procedure.title,current:f.nodeId,nodes:f.procedure.nodes,visits:f.visits}));}
