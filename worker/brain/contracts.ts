import {z} from 'zod';
import {createHash} from 'node:crypto';

export const CONTRACT_VERSION=2;
export const resourceRequestSchema=z.object({id:z.string(),kind:z.enum(['application','folder','browser','window']),query:z.string(),include:z.array(z.string()).default([]),exclude:z.array(z.string()).default([])}).strict();
export const outcomeSchema=z.object({id:z.string(),description:z.string(),kind:z.enum(['app_open','file_exists','state','information']),resourceId:z.string().optional(),target:z.string().optional(),check:z.object({tool:z.string(),field:z.string(),op:z.enum(['equals','contains','exists','truthy','greater']),value:z.unknown().optional()}).strict().optional()}).strict();
export const goalSchema=z.object({objective:z.string().min(1),resources:z.array(resourceRequestSchema),outcomes:z.array(outcomeSchema).min(1),permittedTools:z.array(z.string()).min(1)}).strict();
export const intentSchema=z.object({kind:z.enum(['conversation','task','answer','correction','guidance','control']),reply:z.string().default(''),request:z.string().default(''),contextDependent:z.boolean().default(true),goal:goalSchema.optional(),control:z.enum(['pause','resume','cancel','defer']).optional(),corrections:z.array(z.object({resourceId:z.string(),temporary:z.boolean().default(false)})).default([])}).strict();
export type IntentEnvelope=z.infer<typeof intentSchema>;
export type Goal=z.infer<typeof goalSchema>;
export type ResourceBinding={id:string;kind:'application'|'folder'|'browser'|'window';query:string;value:any;source:'observed'|'preference'|'user';observedAt:number;factId?:string};
export type OutcomeEvidence={outcomeId:string;frameId:string;nodeId:string;observationNode:string;step:number;description:string;effectIds:string[];assessmentId?:string;evidenceIds?:string[]};
export type RecoveryAttempt={fingerprint:string;strategy:string;evidenceHash:string;error:string;at:string;progress:boolean;episode?:number};
export type RecoveryState={episode:number;calls:number;activeMs:number;startedAt:number;attempts:RecoveryAttempt[];strategy?:string;failure?:string;needsDifferentStrategy?:boolean;awaiting?:'continue'|'manual_action'|'demonstration'|'information';surface?:number;before?:any};
export type ProcedureContract={version:number;goalKey?:string;permittedTools:string[]};
export type ToolFailure=Error & {code?:string;notDispatched?:boolean;dispatchStatus?:'not_dispatched'|'unknown';choices?:any[]};

export function canonical(value:any):any{
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
 return value;
}
export const digest=(value:any)=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const goalKey=(goal:Goal)=>digest(goal);
export const preferenceEntity=(kind:string,query:string)=>({id:'resource:'+digest([kind,query.trim().toLowerCase()]).slice(0,24),type:'resource-preference',name:query,aliases:[kind,query]});
export function permits(patterns:string[],tool:string){return patterns.some(p=>p===tool||p.endsWith('.*')&&tool.startsWith(p.slice(0,-1)));}
export function stableEvidence(value:any):any{
 if(Array.isArray(value))return value.map(stableEvidence);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!['observedAt','updatedAt','createdAt','captureId','imageDataUrl','at','timestamp'].includes(k)).map(([k,v])=>[k,stableEvidence(v)]));
 return value;
}
export function failureFingerprint(error:string,node:any,resources:ResourceBinding[]=[]){
 const categories:[RegExp,string][]=[[/wrong type|must be .*received|does not match any allowed type/i,'type-contract'],[/unbound reference|stale .*output/i,'binding'],[/not verified|not been verified|verification|not open|missing file/i,'verification'],[/visit limit|execution limit/i,'execution-guard'],[/unknown tool|unavailable|not connected/i,'capability']];
 const category=categories.find(([pattern])=>pattern.test(error))?.[1]||error.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi,'<id>').replace(/\b\d{4}-\d\d-\d\dT\S+/g,'<time>');
 return digest({category,tool:node?.tool||node?.kind||'planning',resources:resources.map(r=>[r.kind,r.value?.id||r.value?.path||r.query])});
}
export function strategyFingerprint(nodes:any[]){
 const outputs=new Map(nodes.filter(n=>n.output).map((n,i)=>[n.output,'value'+i]));
 const clean=(v:any):any=>typeof v==='string'?v.replace(/locals\.([\w-]+)/g,(_s,key)=>'locals.'+(outputs.get(key)||key)):Array.isArray(v)?v.map(clean):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([k])=>!['id','label','next','otherwise','maxVisits','output','effects','summary','message'].includes(k)).map(([k,x])=>[k,clean(x)])):v;
 return digest(nodes.map(clean));
}
export function validateValue(schema:any,value:any,path='value'):void{
 if(!schema||Object.keys(schema).length===0)return;
 if(schema.anyOf){if(schema.anyOf.some((s:any)=>{try{validateValue(s,value,path);return true;}catch{return false;}}))return;throw new Error(path+' does not match any allowed type');}
 const type=value===null?'null':Array.isArray(value)?'array':typeof value;
 if(schema.type&&schema.type!==type&&!(schema.type==='integer'&&Number.isInteger(value)))throw new Error(`${path} must be ${schema.type}; received ${type}`);
 if(schema.enum&&!schema.enum.some((x:any)=>JSON.stringify(x)===JSON.stringify(value)))throw new Error(path+' is not an allowed value');
 if(type==='number'&&!Number.isFinite(value))throw new Error(path+' must be finite');
 if(type==='object'){for(const k of schema.required||[])if(!Object.hasOwn(value,k))throw new Error(path+'.'+k+' is required');for(const [k,v] of Object.entries(value)){if(['__proto__','constructor','prototype'].includes(k))throw new Error('Invalid object field');if(schema.properties?.[k])validateValue(schema.properties[k],v,path+'.'+k);else if(schema.additionalProperties===false)throw new Error(path+'.'+k+' is unexpected');}}
 if(type==='array'&&schema.items)value.forEach((v:any,i:number)=>validateValue(schema.items,v,`${path}[${i}]`));
}
