import {digest,permits} from './contracts';
import path from 'node:path';
import type {Procedure,Frame} from './graph';

export const LOCAL_CONTRACT_VERSION=3;
const dynamicFields:Record<string,string[]>={
 'browser.act':['value'],'browser.open':['url','profileId'],'browser.navigate':['url'],
 'browser.mediaControl':[],
 'windows.control':['handle','value'],'windows.arrange':['windows'],
 'files.create':['path','text'],'files.rename':['path','name','expectedSize','expectedMtime'],
};
const dangerous=/\b(send|publish|post|delete|remove|purchase|buy|pay|share|submit)\b/i;
const ref=(v:any)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===1&&typeof v.$ref==='string'&&/^(inputs|locals)\./.test(v.$ref);
function unsafeReference(v:any):boolean{if(!v||typeof v!=='object')return false;if(Array.isArray(v))return v.some(unsafeReference);if(typeof v.$ref==='string')return !/^(inputs|locals)\./.test(v.$ref);return Object.values(v).some(unsafeReference);}
function signature(spec:any){return digest({name:spec.name,effect:spec.effect,inputSchema:spec.inputSchema||{},outputSchema:spec.outputSchema||{}});}

/** Derive a conservative contract only from a child which actually ran. */
export function deriveLocalContract(frame:Frame,catalog:any[]){
 const p=frame.procedure;if(p.entryPoints.length||p.origin==='fixture'||p.nodes.some(n=>!['observe','action','verify','return'].includes(n.kind)||n.memoryRequirements?.length||unsafeReference(n)||n.kind==='verify'&&!n.condition.ref.startsWith('locals.')||n.kind==='action'&&n.preconditions.some(c=>!/^((inputs)|(locals))\./.test(c.ref))))return null;
 const ordered:any[]=[],seen=new Set<string>();let id:string|undefined=p.entry;
 while(id){if(seen.has(id))return null;seen.add(id);const n=p.nodes.find(x=>x.id===id);if(!n)return null;ordered.push(n);id=n.next;}
 if(ordered.length!==p.nodes.length||ordered.at(-1)?.kind!=='return')return null;
 const actions=ordered.filter(n=>n.kind==='action'),verifies=ordered.filter(n=>n.kind==='verify');
 if(!actions.length||!verifies.length||verifies.some(n=>n.outcomeId)||actions.some(n=>!verifies.some(v=>v.effects?.includes(n.id))))return null;
 for(const n of actions){const fields=dynamicFields[n.tool];if(!fields||dangerous.test(String(n.args.name||''))||n.tool==='browser.act'&&['press','upload'].includes(n.args.action)||n.tool==='browser.mediaControl'&&!['playMuted','pause'].includes(n.args.action)||n.tool==='browser.open'&&n.args.scope==='user')return null;for(const field of fields)if(Object.hasOwn(n.args,field)&&!ref(n.args[field]))return null;}
 const lastAction=Math.max(...actions.map(n=>ordered.indexOf(n)));const lastChecks=verifies.filter(n=>ordered.indexOf(n)>lastAction);
 if(!lastChecks.length||lastChecks.some(n=>{const key=n.condition.ref.match(/^locals\.([A-Za-z][A-Za-z0-9_-]*)\./)?.[1],e=key&&frame.evidence?.[key];return !e||e.kind!=='observe'||e.stale||e.baseline;}))return null;
 const used=[...new Set(ordered.filter(n=>n.kind==='action'||n.kind==='observe').map(n=>n.tool))] as string[];
 const specs=used.map(name=>catalog.find(s=>s.name===name));if(specs.some(s=>!s))return null;
 const preconditions=actions.flatMap(n=>n.preconditions.filter((x:any)=>x.ref.startsWith('inputs.')));
 return {version:LOCAL_CONTRACT_VERSION,scope:'local' as const,permittedTools:used,usedTools:specs.map(s=>({name:s.name,signature:signature(s)})),preconditions,postconditions:lastChecks.map(n=>n.condition)};
}

/** Make a task-independent copy of an executed frame without changing history. */
export function prepareReusableFrame(frame:Frame,catalog:any[]){
 const copy=structuredClone(frame),p=copy.procedure;
 for(const node of p.nodes){
  if(node.kind==='verify'){
   delete node.outcomeId;
   const field=node.condition.ref.split('.').at(-1)||'';
   if(typeof node.condition.value==='string'){
    const matches=p.inputs.filter(input=>input.type==='string'&&frame.inputs[input.name]===node.condition.value);
    if(matches.length===1)node.condition.value={$ref:`inputs.${matches[0].name}`};
    else if(/^(videoId|title|channel|url|path|name)$/i.test(field))return null;
   }
  }
  if(node.kind==='return'){
   node.summary='A reusable step completed with observed evidence.';
   for(const port of p.outputs){const value=node.values[port.name];if(typeof value==='string'&&port.type==='string')node.values[port.name]='Verified reusable step';else if(value===true&&port.type==='boolean'&&/^(?:verified|success)$/i.test(port.name)){/* Fresh postconditions gate this success marker. */}else if(!ref(value))return null;}
  }
 }
 const contract=deriveLocalContract(copy,catalog);return contract?{procedure:p,contract}:null;
}

export function localContractCompatible(p:Procedure,permittedTools:string[],catalog:any[]){
 const c=p.contract;if(p.status!=='verified'||c?.version!==LOCAL_CONTRACT_VERSION||c.scope!=='local'||!c.usedTools?.length||!c.postconditions?.length)return false;
 const actual=[...new Set(p.nodes.filter(n=>n.kind==='action'||n.kind==='observe').map(n=>(n as any).tool))].sort();
 if(JSON.stringify(actual)!==JSON.stringify(c.usedTools.map(x=>x.name).sort())||actual.some(name=>!permits(permittedTools,name)))return false;
 return c.usedTools.every(x=>{const spec=catalog.find(s=>s.name===x.name);return !!spec&&signature(spec)===x.signature;});
}
/** A suggested procedure never grants authority to navigate to a new URL. */
export function localBindingsAuthorized(p:Procedure,inputs:Record<string,any>,request:string){
 const urls=(request.match(/https?:\/\/[^\s<>"'`]+/gi)||[]).flatMap(raw=>[raw,raw.replace(/[.,;!?]+$/,'')].flatMap(value=>{try{return [new URL(value).href];}catch{return [];}}));
 for(const port of p.inputs){const value=inputs[port.name];if(typeof value!=='string'||!/^https?:\/\//i.test(value))continue;let canonical:string;try{canonical=new URL(value).href;}catch{return false;}if(!urls.includes(canonical))return false;}
 // File effects must remain grounded in the current request. A user may give
 // either a full path or an explicit folder plus filename. This check only
 // proposes a bound value; the normal tool and goal checks still apply.
 const containsToken=(value:string)=>{const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');return new RegExp('(?:^|[\\s"\'`(])'+escaped+'(?=$|[\\s"\')]|[.,;:!?](?=\\s|$))','i').test(request);};
 for(const port of p.inputs){const value=inputs[port.name];if(typeof value!=='string'||!path.win32.isAbsolute(value))continue;const resolved=path.win32.normalize(value);if(!containsToken(resolved)&&!(containsToken(path.win32.dirname(resolved))&&containsToken(path.win32.basename(resolved))))return false;}
 for(const node of p.nodes){if(node.kind!=='action'||node.tool!=='files.rename')continue;const n:any=node.args.name;if(!ref(n)||!n.$ref.startsWith('inputs.'))continue;const value=inputs[n.$ref.slice(7)];if(typeof value!=='string'||!containsToken(value))return false;}
 return true;
}
