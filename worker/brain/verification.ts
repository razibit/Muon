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
/** A guarded practice stroke is reviewed visually after execution. */
export function needsIndependentStrokeReview(task:Task,outcome:any){
 const training=task.context?.training,criteria=training?.criteria;return training?.environment==='live'&&training.lessonId==='lesson-09'&&training.canvaEditing?.exercise==='stroke-practice'&&!!training.canvaEditing?.reference?.sha256&&Array.isArray(criteria)&&criteria.length===2&&['practice-visible','practice-saved'].every(id=>criteria.includes(id))&&outcome?.kind==='information'&&!outcome.check;
}
export function deferredStrokeEffects(task:Task){
 const effects=task.context?.unverified,completed=task.context?.completedEffects,region=task.context?.training?.canvaEditing?.practiceRegion;if(task.pendingAction||!region||!task.intent?.goal?.outcomes.some(o=>needsIndependentStrokeReview(task,o))||!Array.isArray(effects)||effects.length!==1||!Array.isArray(completed))return null;
 const e=effects[0],points=e?.args?.points;if(!e||typeof e.id!=='string'||e.tool!=='browser.pointer'||e.args?.action!=='stroke'||!Array.isArray(points)||points.length<2||points.some((p:any)=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<region.left||p.x>region.right||p.y<region.top||p.y>region.bottom)||!completed.some((c:any)=>c.id===e.id&&c.tool===e.tool&&c.step===e.step&&c.nodeId===e.nodeId&&JSON.stringify(c.args)===JSON.stringify(e.args)))return null;
 return [e.id];
}
/** Defer only bounded Canva-editor effects to the logo's final visual review.
 * They remain unverified and cannot be used as evidence of individual actions. */
export function deferredLogoEffects(task:Task){
 const effects=task.context?.unverified,completed=task.context?.completedEffects;
 if(task.pendingAction||!task.intent?.goal?.outcomes.some(o=>needsIndependentLogoReview(task,o))||!Array.isArray(effects)||!effects.length||!Array.isArray(completed))return null;
 const ids=new Set<string>();for(const e of effects){
  if(!e||typeof e.id!=='string'||ids.has(e.id)||!completed.some((c:any)=>c.id===e.id&&c.tool===e.tool&&c.step===e.step&&c.nodeId===e.nodeId&&JSON.stringify(c.args)===JSON.stringify(e.args)))return null;
  if(e.tool==='browser.act'){if(!['click','fill','select','check','press'].includes(e.args?.action))return null;}
  else if(e.tool==='browser.pointer'){if(!['click','stroke','drag','moveSelection'].includes(e.args?.action))return null;if(e.args.action==='moveSelection'&&(!Number.isFinite(e.args.dx)||!Number.isFinite(e.args.dy)||Math.abs(e.args.dx)>300||Math.abs(e.args.dy)>300||Math.abs(e.args.dx)+Math.abs(e.args.dy)<1))return null;}
  else return null;ids.add(e.id);
 }
 return [...ids];
}
export function unassessedLogoOutcomes(task:Task){return (task.outcomes||[]).filter(e=>{const o=task.intent?.goal?.outcomes.find(o=>o.id===e.outcomeId);return (needsIndependentLogoReview(task,o)||needsIndependentStrokeReview(task,o))&&!(e as any).assessmentId;});}
/** Old deferred visual checks may have incorrectly cleared action effects. */
export function invalidDeferredLogoEffectEvidence(task:Task){
 if(!task.intent?.goal?.outcomes.some(o=>needsIndependentLogoReview(task,o)))return [];
 return (task.context?.effectEvidence||[]).filter((e:any)=>e?.deferredVisualReview===true&&Array.isArray(e.effectIds)&&e.effectIds.length);
}
/** An existing positive X coordinate does not establish that a move happened. */
export function invalidWeakSelectionMoveEvidence(task:Task){
 const frames=[...(task.frames||[]),...(task.context?.completedGraphs||[])],effects=task.context?.completedEffects||[];
 return (task.context?.effectEvidence||[]).filter((e:any)=>{if(!Array.isArray(e?.effectIds)||!e.effectIds.some((id:string)=>effects.some((effect:any)=>effect.id===id&&effect.tool==='browser.pointer'&&effect.args?.action==='moveSelection')))return false;const frame=frames.find((f:Frame)=>f.id===e.frameId),node=frame?.procedure.nodes.find((n:GraphNode)=>n.id===e.nodeId),source=frame?.procedure.nodes.find((n:GraphNode)=>n.id===e.observationNode);return node?.kind==='verify'&&source?.kind==='observe'&&source.tool==='browser.selection'&&['truthy','exists'].includes(node.condition.op)&&/^locals\.[^.]+\.(?:x|y|centerX|centerY)$/.test(node.condition.ref);});
}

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

/** Classify only unambiguous Canva drawing panels in a bounded snapshot. */
export function canvaPanelState(snapshot:unknown,name:string){
 if(typeof snapshot!=='string'||snapshot.length>=30000)return null;const count=(role:string,label:string)=>snapshot.split('\n').filter(line=>line==='- '+role+' '+JSON.stringify(label)).length,button=(n:string)=>count('button',n),weight=['slider','spinbutton'].map(role=>count(role,'Weight'));if(button(name)!==1)return null;if(name==='Draw'){const tools=['Pen','Marker','Highlighter'].map(button);return tools.every(n=>n===1)?'open':tools.every(n=>n===0)&&button('Select')===1?'closed':null;}if(name==='Settings'&&button('Pen')===1)return weight.every(n=>n===1)?'open':weight.every(n=>n===0)?'closed':null;return null;
}

/** An editor-panel click is proven only by observations bracketing that exact
 * action in the same frame. The guarded preflight can supply the before state.
 * This establishes a UI transition, not a drawing. */
export function observedCanvaPanelEffects(task:Task,frame:Frame):{effectId:string;control:string;before:{frameId:string;nodeId:string;step:number;observedAt:number};after:{frameId:string;nodeId:string;step:number;observedAt:number}}[]{
 const training=task.context?.training,editing=training?.canvaEditing,completed=task.context?.completedEffects;
 if(task.pendingAction||training?.environment!=='live'||!['lesson-08','lesson-09'].includes(training.lessonId)||!editing||!Array.isArray(completed)||!Number.isSafeInteger(editing.tabId)||typeof editing.profileId!=='string'||!editing.profileId)return [];
 try{const url=new URL(editing.designUrl);if(url.origin!=='https://www.canva.com'||!/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(url.pathname))return [];}catch{return [];}
 const observations=Object.entries(frame.locals||{}).flatMap(([key,value]:[string,any])=>{const evidence=frame.evidence?.[key],node=frame.procedure.nodes.find(n=>n.id===evidence?.nodeId);if(evidence?.kind!=='observe'||node?.kind!=='observe'||node.tool!=='browser.observe'||node.output!==key||!Number.isFinite(evidence.observedStep)||!Number.isFinite(value?.observedAt)||value?.url!==editing.designUrl||value?.profileId!==editing.profileId||value?.tabId!==editing.tabId||value?.securityChallenge===true||typeof value?.snapshot!=='string'||value.snapshot.length>=30000)return [];return [{frameId:frame.id,nodeId:node.id,step:Number(evidence.observedStep),at:Number(value.observedAt),snapshot:value.snapshot}];});
 const state=canvaPanelState;
 return (task.context.unverified||[]).flatMap((effect:any)=>{
  if(!effect||effect.frameId!==frame.id||effect.tool!=='browser.act'||effect.args?.action!=='click'||effect.args?.role!=='button'||!['Draw','Settings'].includes(effect.args?.name)||!Number.isFinite(effect.step)||effect.dispatch==='indeterminate'||!completed.some((c:any)=>c.id===effect.id&&c.nodeId===effect.nodeId&&c.step===effect.step&&c.tool===effect.tool&&JSON.stringify(c.args)===JSON.stringify(effect.args)))return [];
  const action=frame.procedure.nodes.find(n=>n.id===effect.nodeId);if(action?.kind!=='action'||action.tool!=='browser.act')return [];
  const pre=effect.panelPreflight,recorded=completed.find((c:any)=>c.id===effect.id),guarded=pre&&JSON.stringify(pre)===JSON.stringify(recorded?.panelPreflight)&&pre.frameId===effect.frameId&&pre.nodeId===effect.nodeId&&pre.control===effect.args.name&&pre.url===editing.designUrl&&pre.profileId===editing.profileId&&pre.tabId===editing.tabId&&pre.securityChallenge===false&&Number.isFinite(pre.observedAt)&&typeof pre.snapshot==='string'&&pre.snapshot.length<30000?{frameId:effect.frameId,nodeId:effect.nodeId,step:effect.step-.5,at:pre.observedAt,snapshot:pre.snapshot}:null;
  const post=effect.panelPostflight,guardedAfter=post&&JSON.stringify(post)===JSON.stringify(recorded?.panelPostflight)&&post.frameId===effect.frameId&&post.nodeId===effect.nodeId&&post.control===effect.args.name&&post.url===editing.designUrl&&post.profileId===editing.profileId&&post.tabId===editing.tabId&&post.securityChallenge===false&&Number.isFinite(post.observedAt)&&typeof post.snapshot==='string'&&post.snapshot.length<30000?{frameId:effect.frameId,nodeId:effect.nodeId,step:effect.step+.5,at:post.observedAt,snapshot:post.snapshot}:null;
  const before=[...observations,...(guarded?[guarded]:[])].filter(o=>o.step<effect.step&&state(o.snapshot,effect.args.name)!==null).sort((a,b)=>b.step-a.step),after=[...observations,...(guardedAfter?[guardedAfter]:[])].filter(o=>o.step>effect.step&&state(o.snapshot,effect.args.name)!==null).sort((a,b)=>a.step-b.step);
  for(const b of before)for(const a of after){if(state(b.snapshot,effect.args.name)===state(a.snapshot,effect.args.name)||a.at<=b.at||a.at-b.at>30000)continue;const changed=completed.some((c:any)=>c.id!==effect.id&&Number.isFinite(c.step)&&c.step>b.step&&c.step<a.step&&!(c.tool==='browser.select'&&c.args?.tabId===editing.tabId&&(!c.args.profileId||c.args.profileId===editing.profileId)));if(!changed)return [{effectId:effect.id,control:effect.args.name,before:{frameId:b.frameId,nodeId:b.nodeId,step:b.step,observedAt:b.at},after:{frameId:a.frameId,nodeId:a.nodeId,step:a.step,observedAt:a.at}}];}
  return [];
 });
}

/** Reconcile the specific guarded Canva creation only against a unique new editor tab. */
export function observedCanvaCreationEffects(task:Task,step:number,observation:any,tabs:any){
 const c=task.context.training?.canvaCreation;if(!c||observation?.securityChallenge===true||observation.profileId!==c.profileId||!Number.isSafeInteger(observation.tabId)||c.baselineTabIds.includes(observation.tabId)||!Array.isArray(tabs?.tabs))return [];
 const isEditor=(url:string)=>{try{const u=new URL(url);return u.origin==='https://www.canva.com'&&/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(u.pathname);}catch{return false;}};
 const created=tabs.tabs.filter((t:any)=>t.profileId===c.profileId&&!c.baselineTabIds.includes(t.id)&&isEditor(t.url));
 if(created.length!==1||created[0].id!==observation.tabId||created[0].url!==observation.url)return [];
 return (task.context.unverified||[]).filter((e:any)=>e.step<step&&e.tool==='browser.act'&&e.args?.action==='click'&&e.args?.role==='link'&&e.args?.name==='Whiteboard Create new (opens in a new tab or window)').map((e:any)=>e.id);
}

export function selectionMoveVerification(effect:any,task:Task,frame:Frame,node:Extract<GraphNode,{kind:'verify'}>,source:Extract<GraphNode,{kind:'observe'}>){
 const producer=frame.procedure.nodes.find(n=>n.id===effect.nodeId),reference=(source.args?.move as any)?.$ref,delta=source.tool==='browser.selectionDelta'&&producer?.kind==='action'&&producer.tool==='browser.pointer'&&reference===`locals.${producer.output}.move`&&frame.evidence?.[producer.output]?.kind==='action'&&frame.locals[producer.output]?.move?.dx===effect.args.dx&&frame.locals[producer.output]?.move?.dy===effect.args.dy&&node.condition.ref===`locals.${source.output}.matches`&&node.condition.op==='equals'&&node.condition.value===true;
 const trainedHeart=source.tool==='browser.selection'&&!!task.context.training?.canvaEditing?.resizeMoveBaseline&&node.condition.ref===`locals.${source.output}.meetsTrainingTransform`&&node.condition.op==='equals'&&node.condition.value===true;return !!(delta||trainedHeart);
}

export function verifyOutcome(task:Task,frame:Frame,node:Extract<GraphNode,{kind:'verify'}>,scope:any){
 const proof=frame.evidence?.[node.condition.ref.split('.')[1]];
 const source=frame.procedure.nodes.find(n=>n.id===proof?.nodeId);
 const actual=readRef(scope,node.condition.ref);
 if(['truthy','exists'].includes(node.condition.op)&&actual!==null&&typeof actual==='object')throw new Error('An observation object is not outcome evidence; check a specific scalar field');
 if(!proof||proof.stale||proof.baseline||proof.observedStep===undefined||source?.kind!=='observe')throw new Error('Verify against a current independent tool observation');
 if(!testPredicate(node.condition,scope))throw new Error(node.message||'Requested outcome is not present');
 const outstanding:any[]=task.context.unverified||[];
 const indeterminate=(e:any)=>e?.tool==='browser.pointer'&&e?.dispatch==='indeterminate';
 if(node.effects?.some(id=>outstanding.some(e=>indeterminate(e)&&e.nodeId===id)))throw new Error('An indeterminate pointer dispatch cannot be verified as an applied action.');
 const args=bind(source.args,scope),observation=frame.locals[source.output];
 // An implicitly inferred effect must match a pressed-control observation.
 // An unrelated pending click remains unresolved while this goal is checked.
 const relatedControl=(e:any)=>source.tool!=='browser.controlState'||e.tool==='browser.act'&&e.args?.action==='click'&&args.role===e.args?.role&&args.name===e.args?.name&&node.condition.ref===`locals.${source.output}.pressed`&&node.condition.op==='equals'&&node.condition.value===true&&observation?.pressed===true;
 const matched=outstanding.filter(e=>!indeterminate(e)&&(e.frameId===frame.id||task.recovery)&&(node.effects?node.effects.includes(e.nodeId):outstanding.length===1&&relatedControl(e)));
 // A returned call has already cleared its own effects and postconditions.
 // Accept its ID for bookkeeping only; it cannot clear another action here.
 const returnedCall=(id:string)=>frame.procedure.nodes.some(n=>n.id===id&&n.kind==='call')&&Object.values(frame.evidence||{}).some((e:any)=>e.kind==='call'&&e.nodeId===id&&!e.stale);
 const sameFrame=(e:any)=>e.frameId===frame.id||!!task.recovery;
 if(node.effects?.some(id=>!outstanding.some(e=>e.nodeId===id&&sameFrame(e))&&!task.context.completedEffects?.some((e:any)=>e.nodeId===id&&sameFrame(e))&&!returnedCall(id)))throw new Error('Verification refers to an unknown effect');
 if(source.tool==='browser.tabs'&&observation.complete===false)throw new Error('A disconnected browser cannot establish its tab state');
 for(const effect of matched){
  if(effect.step>proof.observedStep)throw new Error('Verification observation predates the effect');
  if(effect.tool==='apps.launch'&&(source.tool!=='apps.inspect'||observation.matched!==true||args.target!==effect.args.target))throw new Error('Application launch needs matching app identity evidence');
  if(effect.tool.startsWith('files.')&&(!source.tool.startsWith('files.')||source.tool==='files.list'))throw new Error('File effects need independent file inspection');
  if(effect.tool==='files.create'&&(observation.path?.toLowerCase()!==effect.args.path?.toLowerCase()||observation.exists!==true||!observation.isFile))throw new Error('File evidence does not establish creation at the requested target');
  if(effect.tool==='browser.mediaControl'&&source.tool!=='browser.media')throw new Error('Media control requires fresh playback evidence');
  if(effect.tool.startsWith('browser.')&&(!source.tool.startsWith('browser.')||['browser.act','browser.run','browser.pointer'].includes(effect.tool)&&!['browser.observe','browser.element','browser.controlState','browser.selection','browser.selectionDelta','browser.media'].includes(source.tool)))throw new Error('Browser effect requires current page evidence');
  if(source.tool==='browser.controlState'&&(effect.tool!=='browser.act'||effect.args?.action!=='click'||args.role!==effect.args?.role||args.name!==effect.args?.name||node.condition.ref!==`locals.${source.output}.pressed`||node.condition.op!=='equals'||node.condition.value!==true||observation.pressed!==true))throw new Error('A control-state check can verify only selecting that same pressed control.');
  if(task.context?.training?.canvaEditing?.exercise==='stroke-practice'&&effect.tool==='browser.pointer'&&effect.args?.action==='stroke'&&!needsIndependentStrokeReview(task,task.intent?.goal?.outcomes.find(o=>o.id===node.outcomeId)))throw new Error('A practice stroke requires independent visual assessment.');
  if(effect.tool==='browser.pointer'&&effect.args?.action==='moveSelection'&&!selectionMoveVerification(effect,task,frame,node,source))throw new Error('A selected-object move needs a fresh comparison against its pre-move bounds and requested displacement.');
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
 const penGoal=outcome?.id==='pen-active-training'||outcome?.check?.tool==='browser.controlState'&&outcome.check.field==='pressed'&&outcome.check.op==='equals'&&outcome.check.value===true&&/\bpen\b/i.test(String(outcome.description||''))&&/\b(?:active|selected)\b/i.test(String(outcome.description||''));if(penGoal&&task.context?.training?.canvaEditing?.exercise==='pen-settings'){const editing=task.context.training.canvaEditing;if(source.tool!=='browser.controlState'||args.role!=='button'||args.name!=='Pen'||observation.role!=='button'||observation.name!=='Pen'||observation.pressed!==true||observation.disabled!==false||observation.url!==editing.designUrl||observation.profileId!==editing.profileId||observation.tabId!==editing.tabId)throw new Error('The requested Pen must be active in the bound training editor.');}
 if(task.context?.training?.canvaEditing?.exercise==='pen-settings'&&/\bweight\b/i.test(String(outcome?.description||''))&&outcome?.check?.tool==='browser.element'&&outcome.check.field==='value'&&String(outcome.check.value)===String(task.context.training.canvaEditing.targetWeight)){const editing=task.context.training.canvaEditing;if(args.role!=='spinbutton'||args.name!=='Weight'||observation.role!=='spinbutton'||observation.name!=='Weight'||observation.url!==editing.designUrl||observation.disabled!==false||observation.focused!==false)throw new Error('The requested Pen weight must be read from the unfocused Weight control in the bound editor.');}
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
 const deferred=needsIndependentLogoReview(task,outcome)||needsIndependentStrokeReview(task,outcome);
 return {outcomeId:outcome?.id||node.id,matchedGoal:!!outcome&&!deferred,...(deferred?{deferredVisualReview:true}:{}),frameId:frame.id!,nodeId:node.id,observationNode:source.id,step:task.steps,description:outcome?.description||node.message,effectIds:deferred?[]:matched.map(e=>e.id)};
}
