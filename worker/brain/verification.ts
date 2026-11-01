import {Task,Frame,GraphNode,bind,readRef,testPredicate} from './graph';
import path from 'node:path';
import {canonical} from './contracts';

/** Image metadata proves a capture happened, not what the image contains. */
export const isCaptureObservation=(tool:string)=>tool==='browser.capture'||tool==='screen.capture';
export function captureCannotProveOutcome(source:any,node:any,outcome:any){
 return source?.kind==='observe'&&isCaptureObservation(source.tool)&&((node.effects||[]).length>0||!!outcome&&!outcome.check);
}

/** The logo's unstructured visual outcomes require its independent review. */
export function needsIndependentLogoReview(task:Task,outcome:any){
 const training=task.context?.training,criteria=training?.criteria;return training?.environment==='live'&&training.lessonId==='lesson-09'&&training.canvaEditing?.exercise==='logo'&&!!training.canvaEditing?.reference?.sha256&&Array.isArray(criteria)&&criteria.length===3&&['logo-native','logo-reference','logo-visible'].every(id=>criteria.includes(id))&&outcome?.kind==='information'&&!outcome.check;
}
export function unassessedLogoOutcomes(task:Task){return (task.outcomes||[]).filter(e=>needsIndependentLogoReview(task,task.intent?.goal?.outcomes.find(o=>o.id===e.outcomeId))&&!(e as any).assessmentId);}

/** Find old outcome records that relied only on screenshot metadata. */
export function unsupportedCaptureOutcomes(task:Task){
 const frames=[...(task.frames||[]),...(task.context?.completedGraphs||[])];
 return (task.outcomes||[]).filter(e=>{const frame=frames.find((f:Frame)=>f.id===e.frameId),node=frame?.procedure.nodes.find((n:GraphNode)=>n.id===e.nodeId),source=frame?.procedure.nodes.find((n:GraphNode)=>n.id===e.observationNode),outcome=task.intent?.goal?.outcomes.find(o=>o.id===e.outcomeId);return !!node&&captureCannotProveOutcome(source,node,outcome);});
}

/** A current URL can establish navigation, but never a content or account goal. */
export function sameObservedUrl(expected:unknown,observation:any){
 if(typeof expected!=='string'||typeof observation?.url!=='string'||observation.securityChallenge===true)return false;
 try{const target=new URL(expected),actual=new URL(observation.url);return ['http:','https:'].includes(target.protocol)&&target.href===actual.href;}catch{return false;}
}
export function observedNavigationEffects(task:Task,frameId:string,step:number,observation:any){
 return (task.context.unverified||[]).filter((effect:any)=>effect&&effect.frameId===frameId&&effect.step<step&&['browser.open','browser.navigate'].includes(effect.tool)&&sameObservedUrl(effect.args?.url,observation)).map((effect:any)=>effect.id);
}

/** Confirm an explicit tab selection against the currently observed profile and tab. */
export function observedTabSelectionEffects(task:Task,frameId:string,step:number,observation:any){
 if(observation?.securityChallenge===true||!Number.isSafeInteger(observation?.tabId)||typeof observation?.profileId!=='string')return [];
 return (task.context.unverified||[]).filter((effect:any)=>{const profile=effect?.args?.profileId||task.context.resolvedBrowserProfileId;return effect&&effect.frameId===frameId&&effect.step<step&&effect.tool==='browser.select'&&Number.isSafeInteger(effect.args?.tabId)&&effect.args.tabId===observation.tabId&&typeof profile==='string'&&profile===observation.profileId;}).map((effect:any)=>effect.id);
}

/** Reconcile the specific guarded Canva creation only against a unique new editor tab. */
export function observedCanvaCreationEffects(task:Task,step:number,observation:any,tabs:any){
 const c=task.context.training?.canvaCreation;if(!c||observation?.securityChallenge===true||observation.profileId!==c.profileId||!Number.isSafeInteger(observation.tabId)||c.baselineTabIds.includes(observation.tabId)||!Array.isArray(tabs?.tabs))return [];
 const isEditor=(url:string)=>{try{const u=new URL(url);return u.origin==='https://www.canva.com'&&/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(u.pathname);}catch{return false;}};
 const created=tabs.tabs.filter((t:any)=>t.profileId===c.profileId&&!c.baselineTabIds.includes(t.id)&&isEditor(t.url));
 if(created.length!==1||created[0].id!==observation.tabId||created[0].url!==observation.url)return [];
 return (task.context.unverified||[]).filter((e:any)=>e.step<step&&e.tool==='browser.act'&&e.args?.action==='click'&&e.args?.role==='link'&&e.args?.name==='Whiteboard Create new (opens in a new tab or window)').map((e:any)=>e.id);
}

export function verifyOutcome(task:Task,frame:Frame,node:Extract<GraphNode,{kind:'verify'}>,scope:any){
 const proof=frame.evidence?.[node.condition.ref.split('.')[1]];
 const source=frame.procedure.nodes.find(n=>n.id===proof?.nodeId);
 const actual=readRef(scope,node.condition.ref);
 if(['truthy','exists'].includes(node.condition.op)&&actual!==null&&typeof actual==='object')throw new Error('An observation object is not outcome evidence; check a specific scalar field');
 if(!proof||proof.stale||proof.baseline||proof.observedStep===undefined||source?.kind!=='observe')throw new Error('Verify against a current independent tool observation');
 if(!testPredicate(node.condition,scope))throw new Error(node.message||'Requested outcome is not present');
 const outstanding:any[]=task.context.unverified||[];
 const matched=outstanding.filter(e=>(e.frameId===frame.id||task.recovery)&&(node.effects?node.effects.includes(e.nodeId):outstanding.length===1));
 // A returned call has already cleared its own effects and postconditions.
 // Accept its ID for bookkeeping only; it cannot clear another action here.
 const returnedCall=(id:string)=>frame.procedure.nodes.some(n=>n.id===id&&n.kind==='call')&&Object.values(frame.evidence||{}).some((e:any)=>e.kind==='call'&&e.nodeId===id&&!e.stale);
 const sameFrame=(e:any)=>e.frameId===frame.id||!!task.recovery;
 if(node.effects?.some(id=>!outstanding.some(e=>e.nodeId===id&&sameFrame(e))&&!task.context.completedEffects?.some((e:any)=>e.nodeId===id&&sameFrame(e))&&!returnedCall(id)))throw new Error('Verification refers to an unknown effect');
 const args=bind(source.args,scope),observation=frame.locals[source.output];
 if(source.tool==='browser.tabs'&&observation.complete===false)throw new Error('A disconnected browser cannot establish its tab state');
 for(const effect of matched){
  if(effect.step>proof.observedStep)throw new Error('Verification observation predates the effect');
  if(effect.tool==='apps.launch'&&(source.tool!=='apps.inspect'||observation.matched!==true||args.target!==effect.args.target))throw new Error('Application launch needs matching app identity evidence');
  if(effect.tool.startsWith('files.')&&(!source.tool.startsWith('files.')||source.tool==='files.list'))throw new Error('File effects need independent file inspection');
  if(effect.tool==='files.create'&&(observation.path?.toLowerCase()!==effect.args.path?.toLowerCase()||observation.exists!==true||!observation.isFile))throw new Error('File evidence does not establish creation at the requested target');
  if(effect.tool==='browser.mediaControl'&&source.tool!=='browser.media')throw new Error('Media control requires fresh playback evidence');
  if(effect.tool.startsWith('browser.')&&(!source.tool.startsWith('browser.')||['browser.act','browser.run','browser.pointer'].includes(effect.tool)&&!['browser.observe','browser.element','browser.selection','browser.media'].includes(source.tool)))throw new Error('Browser effect requires current page evidence');
 }
 const goal=task.intent?.goal;
 const fileTargetMatches=(o:any)=>{
  if(!o.target||typeof observation.path!=='string')return false;
  const folder=task.resources?.find(r=>r.id===o.resourceId&&r.kind==='folder');
  const target=path.isAbsolute(o.target)?o.target:folder?path.join(folder.value.path,o.target):o.target;
  return path.isAbsolute(target)?path.resolve(observation.path).toLowerCase()===path.resolve(target).toLowerCase():path.basename(observation.path).toLowerCase()===target.toLowerCase();
 };
 // A verified local component may satisfy a parent outcome only when its
 // fresh observation and bound predicate exactly match the immutable goal.
 const matches=(o:any)=>{const check=o.check;return !!check&&source.kind==='observe'&&source.tool===check.tool&&node.condition.ref===`locals.${source.output}.${check.field}`&&node.condition.op===check.op&&JSON.stringify(canonical(bind(node.condition.value,scope)))===JSON.stringify(canonical(check.value))&&(source.tool!=='files.inspect'||fileTargetMatches(o));};
 const localMatches=!node.outcomeId&&frame.procedure.contract?.scope==='local'?(goal?.outcomes.filter(matches)||[]):[];
 const outcome=goal?.outcomes.find(o=>o.id===node.outcomeId)||(localMatches.length===1?localMatches[0]:undefined);
 if(goal&&node.outcomeId&&!outcome)throw new Error('Verification refers to an unknown required outcome');
 if(captureCannotProveOutcome(source,node,outcome)||isCaptureObservation(source.tool)&&matched.length)throw new Error('Screenshot metadata cannot establish a visual outcome or verify an action.');
 // A fresh scalar observation may also establish an internal precondition
 // (for example, that a destination is absent before creating a file). It is
 // recorded as such and cannot satisfy a user outcome or clear an effect.
 if(outcome?.kind==='state'&&!outcome.check)throw new Error('The requested state needs a verification contract before execution');
 if(outcome?.check){const check=outcome.check;if(source.tool!==check.tool||node.condition.ref!==`locals.${source.output}.${check.field}`||node.condition.op!==check.op||JSON.stringify(canonical(bind(node.condition.value,scope)))!==JSON.stringify(canonical(check.value)))throw new Error('Verification cannot weaken the original outcome contract');}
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
 if(outcome?.kind==='state'&&outcome.check?.tool==='files.inspect'){
  if(!outcome.target||typeof observation.path!=='string')throw new Error('File state evidence needs the requested target path');
  if(!fileTargetMatches(outcome))throw new Error('File state observation is not the requested target');
 }
 const deferred=needsIndependentLogoReview(task,outcome);
 return {outcomeId:outcome?.id||node.id,matchedGoal:!!outcome&&!deferred,...(deferred?{deferredVisualReview:true}:{}),frameId:frame.id!,nodeId:node.id,observationNode:source.id,step:task.steps,description:outcome?.description||node.message,effectIds:matched.map(e=>e.id)};
}
