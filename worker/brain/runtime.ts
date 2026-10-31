import {randomUUID} from 'node:crypto';
import {Store} from './store';
import {Retriever} from './retrieval';
import {Planner} from './model';
import {Task,Procedure,Frame,GraphNode,bind,readRef,accepts,validateBindings,validateGraph,validateQuestionAnswer,testPredicate,graphSlice} from './graph';
export type ToolContext={taskId:string;signal:AbortSignal;source:'agent';facts:Record<string,any>;userAnswers:Record<string,any>;request?:string};
export type ToolSpec={name:string;description:string;effect:'read'|'write';parameters:Record<string,string>;execute:(args:any,context:ToolContext)=>Promise<any>};
export interface ToolHost {catalog():Omit<ToolSpec,'execute'>[];run(name:string,args:any,context:ToolContext,readOnly:boolean):Promise<any>;startTask(taskId:string,onTakeover:()=>void,onInvalidated?:(toolPrefix:string,path?:string)=>void):Promise<void>;endTask(status?:string):Promise<void>;cancel():Promise<void>;close():Promise<void>;confirmBrowserProfile?(origin:string,profileId:string):Promise<any>;}
const terminal=new Set(['completed','cancelled']);
// Older workers journaled browser.connect before checking whether a paired
// profile was connected. This exact error arose before any page was touched.
function knownPreDispatchBrowserFailure(task:Task){return task.pendingAction?.tool==='browser.connect'&&/^The .+ browser profile is not connected\. Open that profile and check the Muon extension\.$/.test(task.error||'');}
const normalized=(s:string)=>s.trim(); // Preserve case and internal whitespace, including filenames.
const stable=(value:any):any=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
// Version keys so historic whitespace-collapsing bindings cannot match a distinct request.
const requestKey=(text:string,context:Record<string,any>)=>'v2:'+normalized(text)+'\n'+JSON.stringify(stable(context));
// Only replace one explicitly quoted input in an otherwise identical verified request.
// Similarity scores or free-form captures are never authority for an action.
function templateBinding(text:string,records:{request:string;inputs:Record<string,any>;procedure:Procedure}[]){
 if(/[\x00-\x1f]/.test(text))return null;
 const matches:{procedure:Procedure;inputs:Record<string,any>}[]=[];const request=normalized(text);
 for(const record of records){
  const p=record.procedure,keys=Object.keys(record.inputs);if(p.status!=='verified'||keys.length!==1||p.inputs.length!==1||p.inputs[0].type!=='string'||p.inputs[0].name!==keys[0])continue;
  const name=keys[0],old=record.inputs[name];if(typeof old!=='string'||!old||/["\r\n]/.test(old))continue;
  const quoted='"'+old+'"',at=record.request.indexOf(quoted);if(at<5||record.request.indexOf(quoted,at+1)!==-1)continue;
  const prefix=record.request.slice(0,at+1),suffix=record.request.slice(at+quoted.length-1);
  if(!request.startsWith(prefix)||!request.endsWith(suffix)||request.length<=prefix.length+suffix.length)continue;
  const value=request.slice(prefix.length,request.length-suffix.length);if(!value||value.length>4096||/["\r\n\x00-\x1f]/.test(value))continue;
  // Nested procedures and generated programs need deeper dependency analysis;
  // never treat their superficial similarity as sufficient authority.
  if(p.nodes.some(n=>['call','learn','reason'].includes(n.kind)||(n.kind==='action'||n.kind==='observe')&&(/^(shell\.|script\.|dependency\.)/.test(n.tool)||n.tool==='browser.run')))continue;
  let referenced=false,hardcoded=false,inToolArgs=false;
  const inspect=(v:any):void=>{if(typeof v==='string'){if(v.includes(old))hardcoded=true;return;}if(!v||typeof v!=='object')return;if(Array.isArray(v)){v.forEach(inspect);return;}if(Object.keys(v).length===1&&v.$ref===`inputs.${name}`){referenced=true;return;}Object.values(v).forEach(inspect);};
  p.nodes.forEach(inspect);for(const n of p.nodes)if(n.kind==='observe'||n.kind==='action'){referenced=false;inspect(n.args);inToolArgs||=referenced;}
  if(!inToolArgs||hardcoded)continue;
  const inputs={[name]:value};try{validateBindings(p.inputs,inputs);}catch{continue;}matches.push({procedure:p,inputs});
 }
 const unique=new Map(matches.map(m=>[JSON.stringify([m.procedure.id,m.procedure.version,m.inputs]),m]));return unique.size===1?[...unique.values()][0]:null;
}
export class Runtime {
 private active:Task|null=null;private controller:AbortController|null=null;private running:Promise<void>|null=null;private reservation=false;private epoch=0;private creation:Promise<void>|null=null;
 constructor(readonly store:Store,private retriever:Retriever,private planner:Planner,private tools:ToolHost,private emit:(event:string,data:any)=>void){}
 async initialize(){
  const tasks=await this.store.call<Task[]>('tasks');
  for(const task of tasks)if(!terminal.has(task.status)){const cleared=knownPreDispatchBrowserFailure(task);if(cleared){task.context.browserDeferredConnection={nodeId:task.pendingAction!.nodeId};task.pendingAction=null;}task.status='paused';task.error=task.pendingAction?'Interrupted after action dispatch. Inspect the actual effect before continuing.':'Task interrupted. Resume to refresh the environment.';task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'task.recovered',data:{pendingAction:task.pendingAction,clearedPreDispatchBrowserFailure:cleared}}});}
  this.active=tasks.find(task=>!terminal.has(task.status))||null;
 }
 async list(){return this.store.call<Task[]>('tasks');}
 async get(id:string){return this.store.call<Task|null>('task',{id});}
 async slice(id:string){const t=await this.get(id);if(!t)throw new Error('Task not found');return graphSlice(t);}
 get isRunning(){return !!this.running||this.reservation;}
 get current(){return this.active;}
 private async save(kind='task.state',data:any={},memoryRecord?:any){if(!this.active)return;this.active.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task:this.active,event:{kind,data},memoryRecord});this.emit('task',this.active);this.emit('status',{taskId:this.active.id,text:this.active.status==='completed'?'Completed and verified':this.active.status});}
 private async timing(taskId:string,phase:string,start:number){await this.store.call('event',{taskId,kind:'planning.phase',data:{phase,latencyMs:Date.now()-start}});}
 private check(signal:AbortSignal){signal.throwIfAborted();if(!this.active)throw new Error('Task missing');}
 async submit(text:string,context:Record<string,any>={},fixture?:{procedure:Procedure;inputs:Record<string,any>}){
  if(this.reservation||this.running||this.active&&!terminal.has(this.active.status))throw new Error('Finish or cancel the current task first.');
  this.reservation=true;
  const epoch=this.epoch;let created!:()=>void;this.creation=new Promise<void>(resolve=>created=resolve);
  try{
   if(!text.trim())throw new Error('Describe a task.');
   const unfinished=(await this.list()).find(t=>!terminal.has(t.status));if(epoch!==this.epoch)throw new Error('Task cancelled before execution');if(unfinished){this.active=unfinished;throw new Error('Finish or cancel the current task first.');}
   const now=new Date().toISOString();const task:Task={id:randomUUID(),request:text.trim(),status:'planning',createdAt:now,updatedAt:now,frames:[],question:null,result:null,error:null,steps:0,repairs:0,pendingAction:null,planRevision:1,context:{...context,requestKey:requestKey(text,context)},timings:{}};
   this.active=task;await this.save('task.created');if(epoch!==this.epoch)throw new Error('Task cancelled before execution');this.launch(async signal=>{
    const start=Date.now();let phase=Date.now();const binding=fixture?null:await this.store.call('binding',{request:task.context.requestKey});await this.timing(task.id,'binding',phase);let proposal=fixture;
    if(binding){const p=await this.store.call<Procedure>('procedure',{id:binding.procedureId,version:binding.version});if(p?.status==='verified')proposal={procedure:p,inputs:binding.inputs};}
    if(!proposal&&!fixture){phase=Date.now();const rows=await this.store.call<any[]>('verifiedBindings',{prefix:normalized(text).slice(0,5),context:JSON.stringify(stable(context))});proposal=templateBinding(text,rows)||undefined;await this.timing(task.id,'template',phase);}
    const templateReused=!!proposal&&!binding&&!fixture;
    if(!proposal){phase=Date.now();const candidates=await this.retriever.search(text);await this.timing(task.id,'retrieval',phase);this.check(signal);task.context.planPreview=candidates.filter(p=>p.status==='verified').map(p=>p.title).slice(0,4);if(task.context.planPreview.length)await this.save('plan.preview');phase=Date.now();proposal=await this.planner.plan(task,candidates,this.tools.catalog(),signal);await this.timing(task.id,'modelAndValidation',phase);this.check(signal);await this.register(proposal.procedure,task.id);}
    else if(fixture)await this.register(fixture.procedure,task.id);
    this.check(signal);validateBindings(proposal.procedure.inputs,proposal.inputs);task.context.initial={procedureId:proposal.procedure.id,version:proposal.procedure.version,inputs:proposal.inputs};task.frames=[this.frame(proposal.procedure,proposal.inputs)];task.context.completedGraphs=[];task.context.unverified=[];task.timings.planningMs=Date.now()-start;task.status='running';await this.save('plan.ready',{reused:!!binding||templateReused,reuseKind:templateReused?'template':binding?'exact':'none'});this.retriever.startIndexing?.(signal,task.id);await this.execute(signal);
   });return task;
  }finally{this.reservation=false;created();this.creation=null;}
 }
 private frame(procedure:Procedure,inputs:any,nodeId=procedure.entry):Frame{return {id:randomUUID(),procedure,nodeId,inputs,locals:{},visits:{},evidence:{}};}
 private launch(work:(signal:AbortSignal)=>Promise<void>){
  const controller=new AbortController();this.controller=controller;
  this.running=(async()=>{try{await this.tools.startTask(this.active!.id,()=>{if(!controller.signal.aborted)void this.pause(this.active!.id,'Paused after physical input.').catch(()=>{});},(prefix,path)=>this.invalidate(prefix,path));await work(controller.signal);}
   catch(e:any){if(!controller.signal.aborted&&this.active){this.active.status='blocked';this.active.error=String(e.message||e);await this.save('task.blocked',{error:this.active.error});this.emit('reply',this.active.error);}}
   finally{this.retriever.stopIndexing?.();await this.tools.endTask(this.active?.status).catch(()=>{});if(this.controller===controller)this.controller=null;this.running=null;}})();
 }
 private async register(p:Procedure,taskId:string){
  const phase=Date.now();
  const calls=p.nodes.filter(n=>n.kind==='call');const callees=await Promise.all(calls.map(n=>this.store.call<Procedure>('procedure',{id:n.procedureId,version:n.version})));validateGraph(p,(id,version)=>callees.find(x=>x?.id===id&&x.version===version));await this.store.call('saveProcedure',{procedure:p,taskId});
  // Legacy fixture retrievers index inline; production records a durable pending index.
  if(!this.retriever.startIndexing)await this.retriever.index(p);
  await this.timing(taskId,'register',phase);
 }
 private scope(frame:Frame){return {evidence:frame.evidence||{},memory:this.active!.context.memoryValues||{},inputs:frame.inputs,locals:frame.locals,context:this.active!.context};}
 private context(signal:AbortSignal):ToolContext{return {taskId:this.active!.id,signal,source:'agent',facts:this.active!.context,userAnswers:this.active!.context.userAnswers||{},request:this.active!.request};}
 private references(value:any):string[]{
  if(!value||typeof value!=='object')return [];if(Array.isArray(value))return value.flatMap(v=>this.references(v));
  return Object.entries(value).flatMap(([k,v])=>((k==='$ref'||k==='ref')&&typeof v==='string'&&v.startsWith('locals.'))?[v.split('.')[1]]:this.references(v));
 }
 private observedStep(frame:Frame,value:any){const steps=this.references(value).map(key=>frame.evidence?.[key]?.baseline?undefined:frame.evidence?.[key]?.observedStep).filter((x):x is number=>x!==undefined);return steps.length?Math.min(...steps):undefined;}
 private historical(frame:Frame,value:any,seen=new Set<string>()){
  for(const key of this.references(value)){if(seen.has(key))continue;seen.add(key);const e=frame.evidence?.[key];if(!e)continue;e.baseline=true;const source=frame.procedure.nodes.find(n=>n.id===e.nodeId);if(source?.kind==='reason')this.historical(frame,source.context,seen);}
 }
 private gapInputs(frame:Frame,values:Record<string,any>){
  const equal=(a:any,b:any)=>typeof a===typeof b&&JSON.stringify(a)===JSON.stringify(b);
  return Object.fromEntries(Object.entries(values).map(([name,value])=>{
   // Reuse a renewable caller binding when its identity is unambiguous. Keep constants literal.
   for(const [scope,entries] of [['inputs',frame.inputs],['locals',frame.locals]] as const){
    if(Object.hasOwn(entries,name)&&equal(entries[name],value))return [name,{$ref:`${scope}.${name}`}];
    const matching=Object.entries(entries).filter(([,entry])=>equal(entry,value));if(matching.length===1)return [name,{$ref:`${scope}.${matching[0][0]}`}];
   }
   return [name,value];
  }));
 }
 private invalidate(prefix='',changedPath?:string){
  for(const frame of this.active?.frames||[])for(const [key,e] of Object.entries(frame.evidence||{})){
   const source=frame.procedure.nodes.find(n=>n.id===e.nodeId);
   if(changedPath&&source?.kind==='observe'&&source.tool==='files.inspect'&&frame.locals[key]?.path?.toLowerCase()!==changedPath.toLowerCase())continue;
   if(e.observedStep!==undefined&&(!prefix||source?.kind==='observe'&&source.tool.startsWith(prefix)||source?.kind==='reason'||source?.kind==='call'))e.stale=true;
  }
 }
 private async refresh(frame:Frame,value:any,signal:AbortSignal,seen=new Set<string>(),preserveBaselines=false){
  for(const key of new Set(this.references(value))){
   const evidence=frame.evidence?.[key];if(!evidence?.stale||preserveBaselines&&evidence.baseline)continue;if(seen.has(key))throw new Error('Circular observation dependency');seen.add(key);
   const source=frame.procedure.nodes.find(n=>n.id===evidence.nodeId);if(!source||!['observe','reason'].includes(source.kind))throw new Error(`Stale subprocedure output ${key}; inspect its current state before reuse`);
   await this.refresh(frame,source,signal,seen,preserveBaselines);this.check(signal);
   for(const requirement of source.memoryRequirements||[]){const r=await this.store.call('memoryResolve',{...requirement,taskId:this.active!.id});if(r.status!=='resolved'||!accepts(requirement.outputType,r.value))throw Object.assign(new Error('A memory dependency changed; resolve '+requirement.predicate+' before continuing.'),{notDispatched:true});this.active!.context.memoryValues[requirement.name]=r.value;}
   if(source.kind==='observe')frame.locals[key]=await this.tools.run(source.tool,bind(source.args,this.scope(frame)),this.context(signal),true);
   else if(source.kind==='reason'){const result=await this.planner.reason(source.instruction,bind(source.context,this.scope(frame)),signal,this.active!.id);if(!accepts(source.outputType,result))throw new Error('Refreshed reasoning result has the wrong type');frame.locals[key]=result;}
   this.check(signal);evidence.observedStep=source.kind==='observe'?this.active!.steps:this.observedStep(frame,source);evidence.stale=false;evidence.baseline=false;seen.delete(key);await this.save('observation.refreshed',{nodeId:source.id,output:key});
  }
 }
 private async execute(signal:AbortSignal){
  const task=this.active!;
  while(task.frames.length){
   this.check(signal);if(++task.steps>500)throw new Error('Task reached its 500-node execution limit.');
   const frame=task.frames[task.frames.length-1],node=frame.procedure.nodes.find(n=>n.id===frame.nodeId);if(!node)throw new Error('Current node is missing');
   const count=(frame.visits[node.id]||0)+1;if(count>node.maxVisits)throw new Error(`Visit limit reached: ${node.label}`);frame.visits[node.id]=count;
   await this.save('node.started',{nodeId:node.id,kind:node.kind,label:node.label});
   try{
    const memoryRevision=await this.store.call<number>('memoryRevision');
    if(task.context.memoryRevision!==undefined&&task.context.memoryRevision!==memoryRevision){this.invalidate();for(const f of task.frames)for(const e of Object.values(f.evidence||{}))if(!e.baseline&&['reason','call'].includes(e.kind))e.stale=true;}
    task.context.memoryRevision=memoryRevision;
    task.context.memoryValues||={};
    for(const requirement of node.memoryRequirements||[]){
     const result=await this.store.call('memoryResolve',{...requirement,taskId:task.id});
     if(result.status!=='resolved'||!accepts(requirement.outputType,result.value)){
      task.context.memoryRequirement=requirement;
      task.question={id:randomUUID(),taskId:task.id,nodeId:node.id,question:requirement.question,outputType:requirement.outputType,options:[],kind:'memory'};
      task.status='waiting';frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('question.opened',task.question);this.emit('question',task.question);return;
     }
     task.context.memoryValues[requirement.name]=result.value;
    }
    // A comparison's expected value and an action's prior inputs are historical evidence.
    // Refresh the actual side of verification, preserving pre-action snapshots in results.
    await this.refresh(frame,node.kind==='verify'?{$ref:node.condition.ref}:node,signal,new Set(),['return','reason','call','branch'].includes(node.kind));const scope=this.scope(frame);frame.evidence||={};frame.id||=randomUUID();
    if(node.kind==='ask'){
     task.question={id:randomUUID(),taskId:task.id,nodeId:node.id,question:node.question,outputType:node.outputType,options:node.options,kind:'input',...(node.choices?{choices:node.choices}:{}),...(node.allowOther!==undefined?{allowOther:node.allowOther}:{}),...(node.selection?{selection:node.selection}:{}),...(node.inputSchema?{inputSchema:node.inputSchema}:{}),...(node.inputHint?{inputHint:node.inputHint}:{})};task.status='waiting';await this.save('question.opened',task.question);this.emit('question',task.question);this.emit('reply',node.question);return;
    }
    if(node.kind==='branch'){frame.nodeId=testPredicate(node.condition,scope)?node.next!:node.otherwise;}
    else if(node.kind==='call'){
     const p=await this.store.call<Procedure>('procedure',{id:node.procedureId,version:node.version});if(!p)throw new Error('Pinned procedure is unavailable');if(task.frames.length>=16||task.frames.some(f=>f.procedure.id===p.id))throw new Error('Recursive/deep procedure call blocked');const inputs=bind(node.args,scope);validateBindings(p.inputs,inputs);const child=this.frame(p,inputs,node.entry||p.entry);child.callerOutput=node.output;child.callerNext=node.next;child.callerResultPath=node.resultPath;task.frames.push(child);
    }
    else if(node.kind==='learn'){await this.expand(frame,node,node.instruction,signal);}
    else if(node.kind==='reason'){const value=await this.planner.reason(node.instruction,{data:bind(node.context,scope),memory:await this.store.call('memoryFind',{query:task.request+' '+node.instruction,taskId:task.id,limit:40})},signal,task.id);this.check(signal);if(!accepts(node.outputType,value))throw new Error('Reasoning result has the wrong type');frame.locals[node.output]=value;frame.evidence[node.output]={nodeId:node.id,kind:'reason',observedStep:this.observedStep(frame,node.context)};frame.nodeId=node.next!;}
    else if(node.kind==='verify'){
     if(!node.condition.ref.startsWith('locals.'))throw new Error('Verify must use an observed result');
     const observed=this.observedStep(frame,{$ref:node.condition.ref}),outstanding=task.context.unverified||[];
     if(outstanding.length&&(observed===undefined||outstanding.some((effect:any)=>typeof effect==='string'||effect.step>observed)))throw new Error('Verification needs an independent observation taken after the dispatched effects');
     const proof=frame.evidence[node.condition.ref.split('.')[1]];
     if(outstanding.some((effect:any)=>typeof effect==='object'&&effect.tool?.startsWith('browser.'))&&proof?.kind!=='observe')throw new Error('Verify browser effects directly against a fresh page or tab observation, not a model interpretation.');
     const source=frame.procedure.nodes.find(n=>n.id===proof?.nodeId);
     if(outstanding.some((effect:any)=>typeof effect==='object'&&['browser.act','browser.run'].includes(effect.tool))&&(source?.kind!=='observe'||source.tool!=='browser.observe'))throw new Error('Verify page actions against the current page, not just its tab.');
     if(!testPredicate(node.condition,scope))throw new Error(node.message||'Expected effect was not verified');task.context.unverified=[];frame.nodeId=node.next!;
    }
    else if(node.kind==='return'){
     const values=bind(node.values,scope);validateBindings(frame.procedure.outputs,values);
     if(task.context.unverified?.some((effect:any)=>typeof effect==='string'||effect.frameId===frame.id||task.frames.length===1))throw new Error('Dispatched effects need an independent observation and verification before completion');
     task.context.completedGraphs=[...(task.context.completedGraphs||[]),frame].slice(-16);
     await this.store.call('promote',{id:frame.procedure.id,version:frame.procedure.version,taskId:task.id});task.frames.pop();
     if(task.frames.length){const parent=task.frames[task.frames.length-1];parent.evidence||={};parent.evidence[frame.callerOutput!]={nodeId:parent.nodeId,kind:'call',observedStep:this.observedStep(frame,node.values)};parent.locals[frame.callerOutput!]=frame.callerResultPath?readRef(values,frame.callerResultPath):values;parent.nodeId=frame.callerNext!;}
     else{task.result={values,summary:node.summary};task.status='completed';task.question=null;task.pendingAction=null;task.error=null;const initial=task.context.initial;if(initial)await this.store.call('saveBinding',{request:task.context.requestKey||requestKey(task.request,{}),...initial});await this.save('task.completed',task.result);this.emit('question',null);this.emit('reply',node.summary||'Completed and verified.');return;}
    }
    else{
     if(node.kind==='action')for(const condition of node.preconditions)if(!testPredicate(condition,scope))throw new Error('Action prerequisite is stale or missing');
     const args=bind(node.args,scope);
     if(node.kind==='action'){this.historical(frame,node.args);task.pendingAction={nodeId:node.id,tool:node.tool,args,at:new Date().toISOString()};await this.save('action.dispatched',task.pendingAction);}
     const value=await this.tools.run(node.tool,args,{taskId:task.id,signal,source:'agent',facts:scope,userAnswers:task.context.userAnswers||{},request:task.request},node.kind==='observe');this.check(signal);
     frame.locals[node.output]=value;task.pendingAction=null;frame.nodeId=node.next!;
     frame.evidence[node.output]={nodeId:node.id,kind:node.kind,...(node.kind==='observe'?{observedStep:task.steps}:{})};
     if(node.kind==='action'&&value?.verified!==true)task.context.unverified=[...(task.context.unverified||[]),{nodeId:node.id,frameId:frame.id,step:task.steps,tool:node.tool}];
    }
    await this.save('node.completed',{nodeId:node.id});
   }catch(e:any){
    if(signal.aborted)throw e;
    task.error=String(e.message||e);if(e.notDispatched)task.pendingAction=null;
    if(e.code==='BROWSER_DEBUG_SETUP'&&e.notDispatched){
     task.context.browserDebugQuestion={profileId:e.profileId,nodeId:node.id};task.question={id:randomUUID(),taskId:task.id,nodeId:node.id,question:e.message,outputType:'string',options:[],choices:[{label:'Continue',value:'continue'},{label:'Use visible controls',value:'desktop'}],allowOther:false,selection:'single',kind:'browser-debug'};
     task.status='waiting';task.error=null;frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('question.opened',task.question);this.emit('question',task.question);this.emit('reply',task.question.question);return;
    }
    if(e.code==='INPUT_REQUIRED'&&e.notDispatched){
     task.context.inputBinding=e.memoryBinding;task.question={id:randomUUID(),taskId:task.id,nodeId:node.id,question:e.message,outputType:'object',options:[],choices:e.choices,allowOther:false,kind:'memory'};
     task.status='waiting';task.error=null;frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('question.opened',task.question);this.emit('question',task.question);this.emit('reply',task.question.question);return;
    }
    if(e.code==='BROWSER_PROFILE_CHOICE'&&e.notDispatched&&Array.isArray(e.choices)&&e.choices.length){
     task.context.browserChoice={origin:e.origin,nodeId:node.id,remember:e.remember!==false};task.question={id:randomUUID(),taskId:task.id,nodeId:node.id,question:e.remember===false?e.message:`${e.message} I will remember your choice for this site.`,outputType:'string',options:[],choices:e.choices,allowOther:false,selection:'single',kind:'browser-profile'};task.status='waiting';task.error=null;frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('question.opened',task.question);this.emit('question',task.question);this.emit('reply',task.question.question);return;
    }
    if(e.code==='BROWSER_PROFILE_SETUP'&&e.notDispatched){
     task.context.browserSetupChoice={origin:e.origin,channel:e.channel,profile:e.profile};task.status='blocked';frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('browser.setup.required',{nodeId:node.id,origin:e.origin,channel:e.channel});this.emit('reply',task.error);return;
    }
    if(e.code==='BROWSER_PROFILE_OFFLINE'&&e.notDispatched){task.status='blocked';frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('browser.profile.offline',{nodeId:node.id,error:task.error});this.emit('reply',task.error);return;}
    // An uncertain write must be inspected before planning a replacement; never blindly repeat it.
    if(task.pendingAction){task.status='blocked';await this.save('action.uncertain',task.pendingAction);this.emit('reply',`${task.error}. The action may have occurred. Resume to inspect and repair.`);return;}
    // Replacing a failed predicate with a generated subprocedure can silently
    // discard the original condition. Keep it in place for an explicit resume
    // after the user or environment has resolved the failed verification.
    if(node.kind==='verify'){task.status='blocked';await this.save('verification.failed',{nodeId:node.id,error:task.error});this.emit('reply',`Could not verify the requested result: ${task.error}`);return;}
    if(task.repairs>=3)throw e;task.repairs++;await this.expand(frame,node,`Repair this failed node: ${task.error}. Preserve its required output and continuation.`,signal);await this.save('plan.repaired',{nodeId:node.id});
   }
  }
 }
 private async expand(frame:Frame,node:GraphNode,instruction:string,signal:AbortSignal){
  if(node.kind==='return')throw new Error('Cannot complete: return bindings or effect verification are incomplete');
  const restoreOutput=node.kind!=='learn'&&'output' in node;
  if(restoreOutput)instruction+=' Return a declared output port named replacement whose value has exactly the shape that the failed node would have written to locals.'+node.output+'. Do not wrap that value in another result object.';
  if(node.kind==='branch')instruction+=' Return a declared boolean output decision: true to use the original next edge, false to use otherwise. Resolve the condition from current evidence.';
  const task=this.active!,candidates=await this.retriever.search(instruction+' '+task.request);this.check(signal);
  const proposal=await this.planner.plan(task,candidates,this.tools.catalog(),signal,instruction);this.check(signal);validateBindings(proposal.procedure.inputs,proposal.inputs);await this.register(proposal.procedure,task.id);this.check(signal);
  if(restoreOutput&&!proposal.procedure.outputs.some(p=>p.name==='replacement'))throw new Error('Repair did not preserve the required output contract');
  if(node.kind==='branch'&&!proposal.procedure.outputs.some(p=>p.name==='decision'&&p.type==='boolean'))throw new Error('Repair did not preserve the branch decision');
  // The replaced node becomes a version-pinned call in a NEW task-local graph revision.
  const original=frame.procedure;const branchId='repair_'+randomUUID().replace(/-/g,'').slice(0,12);const replacement:any={id:node.id,label:node.label,kind:'call',procedureId:proposal.procedure.id,version:proposal.procedure.version,args:this.gapInputs(frame,proposal.inputs),output:'output' in node?node.output:'repairResult',next:node.kind==='branch'?branchId:node.next,maxVisits:Math.max(node.maxVisits,2),...(restoreOutput?{resultPath:'replacement'}:{})};
  const latest=await this.store.call<number>('latestVersion',{id:original.id});
  const nodes=original.nodes.map(n=>n.id===node.id?replacement:n);if(node.kind==='branch')nodes.push({id:branchId,label:node.label,kind:'branch',condition:{ref:'locals.repairResult.decision',op:'truthy'},next:node.next,otherwise:node.otherwise,maxVisits:node.maxVisits});
  const revised=validateGraph({...original,version:Math.max(latest,original.version)+1,origin:'repaired',status:'candidate',nodes});
  await this.register(revised,task.id);frame.procedure=revised;frame.visits[node.id]=0;
  // A repaired child must also update each pinned caller, or the next task would call its old version again.
  for(let index=task.frames.indexOf(frame)-1;index>=0;index--){
   const parent=task.frames[index],child=task.frames[index+1],latest=await this.store.call<number>('latestVersion',{id:parent.procedure.id});
   const next=validateGraph({...parent.procedure,version:Math.max(latest,parent.procedure.version)+1,status:'candidate',origin:'repaired',nodes:parent.procedure.nodes.map(n=>n.id===parent.nodeId&&n.kind==='call'?{...n,procedureId:child.procedure.id,version:child.procedure.version}:n)});
   await this.register(next,task.id);parent.procedure=next;
  }
  const root=task.frames[0];task.context.initial={procedureId:root.procedure.id,version:root.procedure.version,inputs:root.inputs};task.planRevision++;task.error=null;
 }
 async answer(taskId:string,questionId:string,value:any){
  if(this.reservation)throw new Error('A task transition is still in progress');this.reservation=true;const epoch=this.epoch;let finish!:()=>void;this.creation=new Promise<void>(resolve=>finish=resolve);
  try{
  if(this.running)await this.running;if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');const t=this.active;if(!t||t.id!==taskId||t.status!=='waiting'||t.question?.id!==questionId)throw new Error('That question is no longer active');
  validateQuestionAnswer(t.question,value);
  const f=t.frames[t.frames.length-1],n=f.procedure.nodes.find(x=>x.id===f.nodeId);
  if(t.question.kind==='browser-debug'){
   const choice=t.context.browserDebugQuestion;if(!choice||choice.nodeId!==f.nodeId||!['continue','desktop'].includes(value))throw new Error('That browser choice is no longer active.');
   t.context.browserDebugDecision={profileId:choice.profileId,action:value};delete t.context.browserDebugQuestion;t.question=null;t.status='running';await this.save('question.answered',{nodeId:f.nodeId,kind:'browser-debug'});this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }
  if(t.question.kind==='memory'){
   if(t.context.inputBinding){const memoryRecord={...t.context.inputBinding,value,source:'user',taskId:t.id,evidence:{questionId,nodeId:f.nodeId},replaceCurrent:true};delete t.context.inputBinding;t.question=null;t.status='running';await this.save('question.answered',{questionId},memoryRecord);this.emit('question',null);this.launch(signal=>this.execute(signal));return t;}
   const requirement=t.context.memoryRequirement;
   const found=await this.store.call('memoryFind',{entityId:requirement.entityId,taskId:t.id});
   const entity=found.entities.find((e:any)=>e.id===requirement.entityId);if(!entity)throw new Error('Resolve the memory entity before asking for its value');
   const memoryRecord={entity,predicate:requirement.predicate,value,source:'user',taskId:t.id,evidence:{questionId,nodeId:f.nodeId},replaceCurrent:true};
   delete t.context.memoryRequirement;t.question=null;t.status='running';await this.save('question.answered',{questionId},memoryRecord);this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }
  if(t.question.kind==='browser-profile'){
   const choice=t.context.browserChoice;if(!choice||choice.nodeId!==f.nodeId||typeof value!=='string')throw new Error('That browser choice is no longer active.');
   if(value.startsWith('setup:')){
    const match=value.match(/^setup:(chrome|msedge):(.+)$/);if(!match)throw new Error('That browser profile choice is invalid.');const profile=decodeURIComponent(match[2]);
    t.context.browserSetupChoice={origin:choice.origin,channel:match[1],profile};delete t.context.browserChoice;delete t.context.browserSelection;t.question=null;t.status='blocked';t.error='Pair the Muon extension in the chosen profile and identify it in Diagnostics, then resume this task.';await this.save('browser.setup.required',{nodeId:n?.id,origin:choice.origin,channel:match[1]});this.emit('question',null);this.emit('reply',t.error);return t;
   }
   if(choice.remember!==false){if(!this.tools.confirmBrowserProfile)throw new Error('Browser profile selection is unavailable.');await this.tools.confirmBrowserProfile(choice.origin,value);}if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');t.context.browserSelection={origin:choice.origin,profileId:value};delete t.context.browserSetupChoice;delete t.context.browserChoice;t.question=null;t.status='running';this.invalidate();await this.save('question.answered',{nodeId:n?.id,kind:'browser-profile'});this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }
  if(n?.kind!=='ask')throw new Error('Question node changed');
  const memoryRecord=n.memoryBinding?{...n.memoryBinding,value,source:'user',taskId:t.id,evidence:{questionId,nodeId:n.id},replaceCurrent:true}:undefined;
  f.locals[n.output]=value;f.evidence||={};f.evidence[n.output]={nodeId:n.id,kind:'ask'};t.context.userAnswers={...t.context.userAnswers,[n.output]:value};f.nodeId=n.next!;t.question=null;t.status='running';this.invalidate();await this.save('question.answered',{nodeId:n.id,value},memoryRecord);if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }finally{this.reservation=false;finish();this.creation=null;}
 }
 async pause(id:string,reason='Paused by you.'){
  if(!this.active||this.active.id!==id||terminal.has(this.active.status))throw new Error('No active task to pause');
  const epoch=++this.epoch;this.controller?.abort();await this.creation;await Promise.allSettled([this.tools.cancel(),this.retriever.close()]);if(this.running)await this.running;if(epoch!==this.epoch||terminal.has(this.active.status))return this.active;this.active.status='paused';this.active.error=reason;await this.save('task.paused');this.emit('question',null);return this.active;
 }
 async resume(id:string){
  if(this.reservation)throw new Error('A task transition is still in progress');this.reservation=true;const epoch=this.epoch;let finish!:()=>void;this.creation=new Promise<void>(resolve=>finish=resolve);
  try{
  if(this.running)throw new Error('A task is still running');if(this.active&&this.active.id!==id&&!terminal.has(this.active.status))throw new Error('Finish or cancel the current task first');
  const t=await this.get(id);if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');if(!t||!['paused','blocked','waiting'].includes(t.status))throw new Error('Task cannot be resumed');this.active=t;
  this.invalidate();if(knownPreDispatchBrowserFailure(t)){t.context.browserDeferredConnection={nodeId:t.pendingAction!.nodeId};t.pendingAction=null;}t.error=null;if(t.question){t.status='waiting';await this.save();this.emit('question',t.question);return t;}
  t.status='running';await this.save('task.resumed');if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');this.launch(async signal=>{
   if(t.pendingAction){const pending=t.pendingAction;const observation=await this.tools.run('environment.observe',{}, {taskId:id,signal,source:'agent',facts:{},userAnswers:{}},true);t.context.recovery={pending,observation};const f=t.frames.at(-1)!;if(!f)throw new Error('Interrupted task has no execution frame');const n=f.procedure.nodes.find(x=>x.id===f.nodeId)!;await this.expand(f,n,'Inspect and reconcile the interrupted action using current state. Do not repeat an effect that already occurred. Ask the user if the outcome cannot be determined. Restore the original output binding shape.',signal);t.pendingAction=null;}
   if(t.context.browserDeferredConnection){
    const f=t.frames.at(-1),node=f?.procedure.nodes.find(x=>x.id===f.nodeId),deferred=t.context.browserDeferredConnection;
    if(!f||!node||node.id!==deferred.nodeId||node.kind!=='action'||node.tool!=='browser.connect')throw new Error('The interrupted browser connection changed; inspect the task before continuing.');
    f.locals[node.output]={connected:false,deferred:true,verified:true};f.evidence||={};f.evidence[node.output]={nodeId:node.id,kind:'action'};f.nodeId=node.next!;delete t.context.browserDeferredConnection;await this.save('browser.connection.deferred',{nodeId:node.id});
   }
   if(!t.frames.length){const candidates=await this.retriever.search(t.request),p=await this.planner.plan(t,candidates,this.tools.catalog(),signal);this.check(signal);await this.register(p.procedure,t.id);validateBindings(p.procedure.inputs,p.inputs);t.context.initial={procedureId:p.procedure.id,version:p.procedure.version,inputs:p.inputs};t.frames=[this.frame(p.procedure,p.inputs)];}
   // Refresh only the observations needed by the continuation; never replay effects.
   for(const f of t.frames)f.visits[f.nodeId]=0;
   await this.execute(signal);
  });return t;
  }finally{this.reservation=false;finish();this.creation=null;}
 }
 async cancel(id?:string){if(id&&this.active?.id!==id){const old=await this.get(id);if(!old||terminal.has(old.status))throw new Error('No task to cancel');old.status='cancelled';old.question=null;old.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task:old});return old;}this.epoch++;this.controller?.abort();await this.creation;await Promise.allSettled([this.tools.cancel(),this.retriever.close()]);if(this.running)await this.running;if(this.active&&!terminal.has(this.active.status)){this.active.status='cancelled';this.active.question=null;await this.save('task.cancelled');}this.emit('question',null);return this.active;}
 async wait(){await this.running;}
 async close(){if(this.active&&!terminal.has(this.active.status))await this.pause(this.active.id,'Application closed.');await this.tools.close();await this.retriever.close();await this.store.close();}
}
