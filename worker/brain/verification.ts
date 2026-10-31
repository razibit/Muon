import {Task,Frame,GraphNode,bind,readRef,testPredicate} from './graph';
import path from 'node:path';
import {canonical} from './contracts';

export function verifyOutcome(task:Task,frame:Frame,node:Extract<GraphNode,{kind:'verify'}>,scope:any){
 const proof=frame.evidence?.[node.condition.ref.split('.')[1]];
 const source=frame.procedure.nodes.find(n=>n.id===proof?.nodeId);
 const actual=readRef(scope,node.condition.ref);
 if(['truthy','exists'].includes(node.condition.op)&&actual!==null&&typeof actual==='object')throw new Error('An observation object is not outcome evidence; check a specific scalar field');
 if(!proof||proof.stale||proof.baseline||proof.observedStep===undefined||source?.kind!=='observe')throw new Error('Verify against a current independent tool observation');
 if(!testPredicate(node.condition,scope))throw new Error(node.message||'Requested outcome is not present');
 const outstanding:any[]=task.context.unverified||[];
 const matched=outstanding.filter(e=>(e.frameId===frame.id||task.recovery)&&(node.effects?node.effects.includes(e.nodeId):outstanding.length===1));
 if(node.effects?.some(id=>!outstanding.some(e=>e.nodeId===id)&&!task.context.completedEffects?.some((e:any)=>e.nodeId===id)))throw new Error('Verification refers to an unknown effect');
 const args=bind(source.args,scope),observation=frame.locals[source.output];
 for(const effect of matched){
  if(effect.step>proof.observedStep)throw new Error('Verification observation predates the effect');
  if(effect.tool==='apps.launch'&&(source.tool!=='apps.inspect'||observation.matched!==true||args.target!==effect.args.target))throw new Error('Application launch needs matching app identity evidence');
  if(effect.tool.startsWith('files.')&&(!source.tool.startsWith('files.')||source.tool==='files.list'))throw new Error('File effects need independent file inspection');
  if(effect.tool==='files.create'&&(observation.path?.toLowerCase()!==effect.args.path?.toLowerCase()||observation.exists!==true||!observation.isFile))throw new Error('File evidence does not establish creation at the requested target');
  if(effect.tool.startsWith('browser.')&&(!source.tool.startsWith('browser.')||['browser.act','browser.run'].includes(effect.tool)&&source.tool!=='browser.observe'))throw new Error('Browser effect requires current page evidence');
 }
 const goal=task.intent?.goal,outcome=goal?.outcomes.find(o=>o.id===node.outcomeId);
 if(goal&&node.outcomeId&&!outcome)throw new Error('Verification refers to an unknown required outcome');
 if(goal&&!outcome&&!matched.length)throw new Error('Verification must identify a required outcome or a dispatched effect');
 if(outcome?.kind==='state'&&!outcome.check)throw new Error('The requested state needs a verification contract before execution');
 if(outcome?.check){const check=outcome.check;if(source.tool!==check.tool||node.condition.ref!==`locals.${source.output}.${check.field}`||node.condition.op!==check.op||JSON.stringify(canonical(node.condition.value))!==JSON.stringify(canonical(check.value)))throw new Error('Verification cannot weaken the original outcome contract');}
 if(outcome?.kind==='app_open'){
  const resource=task.resources?.find(r=>r.id===outcome.resourceId);
  if(source.tool!=='apps.inspect'||actual!==true||node.condition.ref!==`locals.${source.output}.matched`||args.target!==resource?.value.target)throw new Error('The requested application identity has not been verified');
 }
 if(outcome?.kind==='file_exists'){
  if(source.tool!=='files.inspect'||node.condition.ref!==`locals.${source.output}.exists`||actual!==true||!observation.isFile)throw new Error('The requested file must be independently observed');
  const folder=task.resources?.find(r=>r.id===outcome.resourceId&&r.kind==='folder');
  if(folder&&!observation.path?.toLowerCase().startsWith(folder.value.path.toLowerCase()+'\\'))throw new Error('File is outside the requested folder');
  if(outcome.target){const target=path.isAbsolute(outcome.target)?outcome.target:folder?path.join(folder.value.path,outcome.target):outcome.target;if(path.isAbsolute(target)?path.resolve(observation.path).toLowerCase()!==path.resolve(target).toLowerCase():path.basename(observation.path).toLowerCase()!==target.toLowerCase())throw new Error('File observation is not the requested filename');}
 }
 return {outcomeId:outcome?.id||node.id,frameId:frame.id!,nodeId:node.id,observationNode:source.id,step:task.steps,description:outcome?.description||node.message,effectIds:matched.map(e=>e.id)};
}
