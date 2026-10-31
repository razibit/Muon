import path from 'node:path';
import type {Task} from './graph';
import type {ToolHost,ToolContext} from './runtime';
import {Store} from './store';
import {preferenceEntity,ResourceBinding} from './contracts';

export async function resolveResources(task:Task,tools:ToolHost,store:Store,signal:AbortSignal){
 const context:ToolContext={taskId:task.id,signal,source:'agent',facts:{context:task.context},userAnswers:task.context.userAnswers||{},request:task.request};
 task.resources||=[];task.context.resources||={};
 for(const request of task.intent?.goal?.resources||[]){
  if(request.kind==='browser')continue; // Existing browser coordinator resolves account/site identities at destination time.
  const entity=preferenceEntity(request.kind,request.query),preference=await store.call('memoryResolve',{entityId:entity.id,predicate:'default',taskId:task.id});
  let options:any[]=[];
  if(request.kind==='application')options=(await tools.run('apps.find',{query:request.query},context,true)).apps.map((v:any)=>({...v,id:v.id||v.target.toLowerCase()}));
  else {
   const known=await tools.run('environment.folders',{},context,true),match=Object.entries<any>(known.folders).find(([name])=>name.toLowerCase()===request.query.toLowerCase());
   if(match)options=[{id:'folder:'+match[0].toLowerCase(),name:match[0],...match[1]}];
   else if(path.isAbsolute(request.query)){const info=await tools.run('files.inspect',{path:request.query},context,true);if(info.exists&&!info.isFile)options=[{id:'folder:'+info.path.toLowerCase(),name:request.query,path:info.path}];}
  }
  const selected=task.context.resourceSelections?.[request.id];
  if(request.kind==='folder'&&selected?.manual&&path.isAbsolute(selected.path)){const info=await tools.run('files.inspect',{path:selected.path},context,true);if(info.exists&&!info.isFile){selected.id='folder:'+info.path.toLowerCase();options=[{id:selected.id,name:request.query,path:info.path}];}}
  const matching=options.filter(v=>request.include.every(s=>v.name.toLowerCase().includes(s.toLowerCase()))&&request.exclude.every(s=>!v.name.toLowerCase().includes(s.toLowerCase())));
  let value=matching.find(v=>v.id===selected?.id);
  let source:ResourceBinding['source']=value?'user':'observed';
  if(!value&&preference.status==='resolved'){value=matching.find(v=>v.id===preference.value.id);if(value)source='preference';}
  if(!value&&matching.length===1)value=matching[0];
  if(!value){
   const message=matching.length?`Which ${request.query} should I use? I will remember your choice.`:`I could not identify ${request.query} from the current machine. ${request.kind==='folder'?'Select its folder.':'Open or install the intended application, then tell me what changed.'}`;
   throw Object.assign(new Error(message),{code:'RESOURCE_REQUIRED',resource:request,choices:matching.map(v=>({label:v.name,value:v})),notDispatched:true});
  }
  const correction=task.intent?.corrections.find(c=>c.resourceId===request.id);
  if((correction&&!correction.temporary&&!task.context.savedCorrections?.includes(request.id)||selected?.remember)&&source!=='preference'){
   await store.call('remember',{entity,predicate:'default',value,source:'user',taskId:task.id,evidence:{userMessage:task.context.originalMessage||task.request,resourceId:request.id},replaceCurrent:true});
   task.context.savedCorrections=[...(task.context.savedCorrections||[]),request.id];
   task.context.preferenceNotice=`I will use ${value.name} for “${request.query}” unless you request another version.`;
   if(selected)selected.remember=false;
  }
  const binding:ResourceBinding={id:request.id,kind:request.kind,query:request.query,value,source,observedAt:Date.now(),...(source==='preference'?{factId:preference.factId}:{})};
  task.resources=task.resources.filter(v=>v.id!==binding.id).concat(binding);task.context.resources[binding.id]=binding;
 }
}
