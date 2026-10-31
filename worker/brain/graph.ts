import { z } from 'zod';
import type {IntentEnvelope,RecoveryState,ResourceBinding,OutcomeEvidence} from './contracts';

export const valueType = z.enum(['string','number','boolean','object','array','any']);
export type ValueType = z.infer<typeof valueType>;
const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/);
const port = z.object({name, type:valueType, description:z.string().max(500)}).strict();
export const predicateSchema = z.object({ref:z.string(), op:z.enum(['equals','contains','exists','truthy','greater']), value:z.unknown().optional()}).strict();
const memoryBinding=z.object({entity:z.object({id:z.string(),type:z.string(),name:z.string(),aliases:z.array(z.string())}),predicate:z.string(),scope:z.enum(["user","device","task"]).default("user")});
const requirement=z.object({name,entityId:z.string(),predicate:z.string(),question:z.string(),outputType:valueType});
const reconciliation=z.object({tool:z.string(),args:z.record(z.unknown()),applied:predicateSchema,notApplied:predicateSchema.optional(),output:z.unknown()}).strict();
const base = {memoryRequirements:z.array(requirement).optional(),id:name, label:z.string().min(1).max(300), next:name.optional(), maxVisits:z.number().int().min(1).max(100).default(1)};
const choiceSchema=z.object({label:z.string().min(1).max(300),value:z.union([z.string(),z.number().finite(),z.boolean(),z.null(),z.array(z.unknown()),z.record(z.unknown())])}).strict();
export const nodeSchema = z.discriminatedUnion('kind',[
 z.object({...base,kind:z.literal('observe'),tool:z.string(),args:z.record(z.unknown()),output:name}).strict(),
 z.object({...base,kind:z.literal('action'),tool:z.string(),args:z.record(z.unknown()),output:name,preconditions:z.array(predicateSchema).default([]),reconciliation:reconciliation.optional()}).strict(),
 z.object({...base,kind:z.literal('branch'),condition:predicateSchema,otherwise:name}).strict(),
 z.object({...base,kind:z.literal('call'),procedureId:z.string(),version:z.number().int().positive(),entry:name.optional(),args:z.record(z.unknown()),output:name,resultPath:z.string().optional()}).strict(),
 z.object({...base,kind:z.literal('reason'),instruction:z.string().min(1).max(4000),context:z.unknown(),output:name,outputType:valueType,outputSchema:z.record(z.unknown()).optional()}).strict(),
 z.object({...base,kind:z.literal('learn'),instruction:z.string().min(1).max(4000),output:name}).strict(),
 z.object({...base,kind:z.literal('ask'),memoryBinding:memoryBinding.optional(),question:z.string().min(1).max(1000),output:name,outputType:valueType,options:z.array(z.string()).max(10).default([]),choices:z.array(choiceSchema).max(10).optional(),allowOther:z.boolean().optional(),selection:z.enum(['single','multiple']).optional(),inputSchema:z.record(z.unknown()).optional(),inputHint:z.enum(['text','multiline','file','folder']).optional()}).strict(),
 z.object({...base,kind:z.literal('verify'),condition:predicateSchema,message:z.string().max(500),outcomeId:z.string().optional(),effects:z.array(z.string()).optional()}).strict(),
 z.object({...base,kind:z.literal('return'),values:z.record(z.unknown()),summary:z.string().max(1000)}).strict()
]);
export const procedureSchema=z.object({id:z.string().min(1).max(100),version:z.number().int().positive(),title:z.string().min(1).max(200),description:z.string().min(1).max(2000),inputs:z.array(port).max(30),outputs:z.array(port).max(30),entry:name,entryPoints:z.array(name).max(20).default([]),nodes:z.array(nodeSchema).min(1).max(80),origin:z.enum(['learned','generated','repaired','fixture']).default('generated'),status:z.enum(['candidate','verified','stale']).default('candidate'),trainingEnvironment:z.literal('fixture').optional(),contract:z.object({version:z.number(),goalKey:z.string().optional(),scope:z.enum(['local']).optional(),permittedTools:z.array(z.string()),resourcesKey:z.string().optional(),toolsKey:z.string().optional(),preconditions:z.array(predicateSchema).optional(),postconditions:z.array(predicateSchema).optional(),usedTools:z.array(z.object({name:z.string(),signature:z.string()}).strict()).optional()}).optional()}).strict();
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
export type InputSchema={type:'string'|'number'|'boolean'|'object'|'array';title?:string;description?:string;properties?:Record<string,InputSchema>;required?:string[];items?:InputSchema;enum?:unknown[]};
export function validateInputSchema(value:unknown,depth=0):asserts value is InputSchema{
 if(!value||typeof value!=='object'||Array.isArray(value)||depth>8)throw new Error('Invalid structured input schema.');
 const s=value as Record<string,any>,allowed=['type','title','description','properties','required','items','enum'];
 if(Object.keys(s).some(k=>!allowed.includes(k))||!['string','number','boolean','object','array'].includes(s.type))throw new Error('Unsupported structured input schema.');
 if((s.title!==undefined&&typeof s.title!=='string')||(s.description!==undefined&&typeof s.description!=='string'))throw new Error('Invalid structured input label.');
 if(s.enum!==undefined&&(!Array.isArray(s.enum)||s.enum.length===0||s.enum.length>30||s.enum.some((v:unknown)=>!accepts(s.type,v))))throw new Error('Invalid structured input choices.');
 if(s.type==='object'){
  if(!s.properties||typeof s.properties!=='object'||Array.isArray(s.properties)||Object.keys(s.properties).length>50)throw new Error('Object input needs properties.');
  for(const [key,child] of Object.entries(s.properties)){if(['__proto__','prototype','constructor'].includes(key))throw new Error('Invalid input field name.');validateInputSchema(child,depth+1);}
  if(s.required!==undefined&&(!Array.isArray(s.required)||s.required.some((key:unknown)=>typeof key!=='string'||!Object.hasOwn(s.properties,key))))throw new Error('Invalid required input fields.');
 }else if(s.properties!==undefined||s.required!==undefined)throw new Error('Only object inputs may have properties.');
 if(s.type==='array'){if(!s.items)throw new Error('List input needs an item type.');validateInputSchema(s.items,depth+1);}else if(s.items!==undefined)throw new Error('Only list inputs may have items.');
}
const stableValue=(value:unknown):unknown=>Array.isArray(value)?value.map(stableValue):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,stableValue(item)])):value;
const sameValue=(a:unknown,b:unknown)=>JSON.stringify(stableValue(a))===JSON.stringify(stableValue(b));
function validateStructured(schema:InputSchema,value:unknown,path='Answer'){
 if(!accepts(schema.type,value)||(schema.type==='number'&&!Number.isFinite(value)))throw new Error(`${path} must be ${schema.type}.`);
 if(schema.enum&&!schema.enum.some(v=>sameValue(v,value)))throw new Error(`${path} must be one of the available choices.`);
 if(schema.type==='object'){
  const obj=value as Record<string,unknown>;for(const key of schema.required||[])if(!Object.hasOwn(obj,key)||obj[key]===undefined||obj[key]==='')throw new Error(`${path}: ${key} is required.`);
  for(const [key,v] of Object.entries(obj)){if(!Object.hasOwn(schema.properties!,key))throw new Error(`${path}: unexpected field ${key}.`);validateStructured(schema.properties![key],v,`${path} › ${key}`);}
 }else if(schema.type==='array')for(const [index,item] of (value as unknown[]).entries())validateStructured(schema.items!,item,`${path} › ${index+1}`);
}
export function questionChoices(question:Question):{label:string;value:unknown;valid:boolean}[]{
 let declared:{label:string;value:unknown;valid:boolean}[]=[];
 if(question.choices?.length)declared=question.choices.map(c=>({...c,valid:true}));
 else if(question.options?.length)declared=question.options.map(label=>{try{let type=question.outputType;if(type==='any'&&question.inputSchema){validateInputSchema(question.inputSchema);type=question.inputSchema.type;}return {label,value:parseAnswer(type,label),valid:true};}catch{return {label,value:label,valid:false};}});
 if(declared.length){if(question.outputType==='boolean'&&question.allowOther!==false){for(const [label,value] of [['Yes',true],['No',false]] as const)if(!declared.some(c=>c.valid&&c.value===value))declared.push({label,value,valid:true});}return declared;}
 if(Array.isArray(question.inputSchema?.enum))return question.inputSchema.enum.map(value=>({label:typeof value==='string'?value:JSON.stringify(value),value,valid:true}));
 if(question.outputType==='boolean')return [{label:'Yes',value:true,valid:true},{label:'No',value:false,valid:true}];
 return [];
}
export function validateQuestionAnswer(question:Question,value:unknown){
 if(value===undefined)throw new Error('Enter an answer.');
 if(!accepts(question.outputType,value)||(typeof value==='number'&&!Number.isFinite(value)))throw new Error(`Answer must be ${question.outputType}.`);
 if(question.inputSchema){validateInputSchema(question.inputSchema);validateStructured(question.inputSchema,value);}
 const choices=questionChoices(question).filter(c=>c.valid);
 if(question.allowOther===false&&(question.choices?.length||question.options?.length)){const values=question.selection==='multiple'&&Array.isArray(value)?value:[value];if(!values.length||values.some(v=>!choices.some(c=>sameValue(c.value,v))))throw new Error('Choose from the available options.');}
}
export function parseQuestionAnswer(question:Question,raw:string):unknown{
 const choices=questionChoices(question),text=raw.trim().toLowerCase();
 const matching=(part:string)=>choices.filter((c,i)=>c.valid&&(c.label.trim().toLowerCase()===part||String.fromCharCode(97+i)===part));
 const matches=matching(text);
 if(matches.length>1)throw new Error('That answer matches more than one option. Please choose one.');
 if(question.selection==='multiple'){
  const parts=text.split(/\s*(?:,|\band\b)\s*/).filter(Boolean),groups=parts.length>1?parts.map(matching):[];
  if(groups.some(group=>group.length>1))throw new Error('That answer matches more than one option. Please choose one.');
  if(groups.length&&groups.every(group=>group.length===1)){
   const values=groups.map(group=>group[0].value);
   if(matches.length===1&&!sameValue(values,[matches[0].value]))throw new Error('That answer is ambiguous. Please choose the options individually.');
   validateQuestionAnswer(question,values);return values;
  }
 }
 if(matches.length===0&&question.outputType==='boolean'){
  const words=text.match(/[a-z0-9]+/g)||[],yes=words.some(w=>['true','yes','yeah','yep','y','1'].includes(w)),no=words.some(w=>['false','no','nope','n','0'].includes(w));
  if(yes&&no)throw new Error('That answer is ambiguous. Please choose Yes or No.');
 }
 let type=question.outputType;if(type==='any'&&question.inputSchema){validateInputSchema(question.inputSchema);type=question.inputSchema.type;}
 const value=matches.length===1?(question.selection==='multiple'?[matches[0].value]:matches[0].value):parseAnswer(type,raw);
 validateQuestionAnswer(question,value);return value;
}
export function validateBindings(ports:Procedure['inputs'],values:Record<string,unknown>){
 for(const port of ports)if(!Object.hasOwn(values,port.name)||!accepts(port.type,values[port.name]))throw new Error(`Missing or invalid ${port.type} binding: ${port.name}`);
}
/** New frames start with empty locals: reject references not produced on every path. */
export function validateDataflow(p:Procedure){
 const byId=new Map(p.nodes.map(n=>[n.id,n])),entries=[p.entry,...p.entryPoints],reachable=new Set<string>(),stack=[...entries];
 const edges=(n:GraphNode)=>[n.next,...(n.kind==='branch'?[n.otherwise]:[])].filter((x):x is string=>!!x);
 while(stack.length){const id=stack.pop()!;if(reachable.has(id))continue;const node=byId.get(id);if(!node)continue;reachable.add(id);stack.push(...edges(node));}
 const allOutputs=new Set(p.nodes.flatMap(n=>'output'in n?[n.output]:[])),incoming=new Map<string,string[]>();for(const id of reachable)incoming.set(id,[]);
 for(const node of p.nodes)if(reachable.has(node.id))for(const dest of edges(node))if(reachable.has(dest))incoming.get(dest)!.push(node.id);
 const ins=new Map<string,Set<string>>(),outs=new Map<string,Set<string>>();for(const id of reachable){ins.set(id,entries.includes(id)?new Set():new Set(allOutputs));outs.set(id,new Set(allOutputs));}
 let changed=true;while(changed){changed=false;for(const id of reachable){const node=byId.get(id)!,pred=incoming.get(id)!;let nextIn:Set<string>;if(entries.includes(id)||!pred.length)nextIn=new Set();else{nextIn=new Set(outs.get(pred[0]));for(const other of pred.slice(1))for(const key of nextIn)if(!outs.get(other)!.has(key))nextIn.delete(key);}const nextOut=new Set(nextIn);if('output'in node)nextOut.add(node.output);const equal=(a:Set<string>,b:Set<string>)=>a.size===b.size&&[...a].every(x=>b.has(x));if(!equal(ins.get(id)!,nextIn)||!equal(outs.get(id)!,nextOut)){ins.set(id,nextIn);outs.set(id,nextOut);changed=true;}}}
 const collect=(value:any,refs:string[])=>{if(!value||typeof value!=='object')return;if(Array.isArray(value)){value.forEach(v=>collect(v,refs));return;}if(typeof value.$ref==='string')refs.push(value.$ref);if(typeof value.ref==='string'&&typeof value.op==='string')refs.push(value.ref);for(const [key,item] of Object.entries(value))if(key!=='reconciliation')collect(item,refs);};
 for(const node of p.nodes)if(reachable.has(node.id)){const refs:string[]=[];collect(node,refs);for(const reference of refs){const parts=reference.split('.');if(parts[0]==='locals'&&!ins.get(node.id)!.has(parts[1]))throw new Error(`Node ${node.id} references unbound local ${parts[1]}; observe or bind it on every path first.`);if(parts[0]==='inputs'&&!p.inputs.some(port=>port.name===parts[1]))throw new Error(`Node ${node.id} references undeclared input ${parts[1]}.`);}}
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
  if(n.kind==='action'&&n.reconciliation){for(const condition of [n.reconciliation.applied,n.reconciliation.notApplied].filter(Boolean))if(!condition!.ref.startsWith('locals.observation.'))throw new Error('Reconciliation predicates must reference a scalar field under locals.observation');}
  if(n.kind==='ask'){
   if(n.inputSchema){validateInputSchema(n.inputSchema);if(n.outputType!=='any'&&n.inputSchema.type!==n.outputType)throw new Error('Question schema must match its output type.');}
   if(n.selection==='multiple'&&n.outputType!=='array')throw new Error('Multiple selection requires an array output.');
   if(n.selection==='multiple'&&!n.choices?.length)throw new Error('Multiple selection needs typed choices.');
   if(n.inputHint&&['file','folder'].includes(n.inputHint)&&!['string','any'].includes(n.outputType))throw new Error('File and folder input requires a text output.');
   if(n.choices&&n.options.length)throw new Error('Use either typed choices or legacy options.');
   if(n.choices&&new Set(n.choices.map(c=>c.label.trim().toLowerCase())).size!==n.choices.length)throw new Error('Choice labels must be distinct.');
   if(n.choices?.some((c,i)=>n.choices!.some((other,j)=>j<i&&sameValue(c.value,other.value))))throw new Error('Choice values must be distinct.');
   if(n.choices?.some(c=>n.selection!=='multiple'&&!accepts(n.outputType,c.value)))throw new Error('Choice value must match the question output type.');
   if(n.inputSchema&&n.choices){validateInputSchema(n.inputSchema);for(const choice of n.choices)validateStructured(n.selection==='multiple'?n.inputSchema.items!:n.inputSchema,choice.value,'Choice');}
   if(n.inputSchema&&n.options.length){validateInputSchema(n.inputSchema);for(const option of n.options)validateStructured(n.inputSchema,parseAnswer(n.outputType==='any'?n.inputSchema.type:n.outputType,option),'Choice');}
  }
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
export type TaskStatus='planning'|'running'|'investigating'|'waiting'|'paused'|'blocked'|'evaluating'|'completed'|'cancelled';
export type Question={id:string;taskId:string;nodeId:string;question:string;outputType:ValueType;options:string[];kind:'input'|'recovery'|'resource'|'browser-profile'|'browser-debug'|'memory';purpose?:'information'|'manual_action'|'demonstration'|'continue';choices?:{label:string;value:unknown}[];allowOther?:boolean;selection?:'single'|'multiple';inputSchema?:Record<string,unknown>;inputHint?:'text'|'multiline'|'file'|'folder'};
export type Task={id:string;request:string;status:TaskStatus;createdAt:string;updatedAt:string;frames:Frame[];question:Question|null;result:any;error:string|null;steps:number;repairs:number;pendingAction:{nodeId:string;tool:string;args:any;at:string;frameId?:string;reconciliation?:z.infer<typeof reconciliation>}|null;planRevision:number;context:Record<string,any>;timings:Record<string,number>;intent?:IntentEnvelope;resources?:ResourceBinding[];recovery?:RecoveryState;outcomes?:OutcomeEvidence[]};

export function graphSlice(task:Task){return task.frames.map((f,depth)=>({depth,procedureId:f.procedure.id,version:f.procedure.version,title:f.procedure.title,current:f.nodeId,nodes:f.procedure.nodes,visits:f.visits}));}
