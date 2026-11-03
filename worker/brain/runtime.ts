import {randomUUID} from 'node:crypto';
import {Store} from './store';
import {Retriever} from './retrieval';
import {Planner,validateRoutedIntent,groundBoundTrainingCanvaProfile} from './model';
import {Task,Procedure,Frame,GraphNode,bind,readRef,accepts,validateBindings,validateGraph,validateQuestionAnswer,parseQuestionAnswer,testPredicate,graphSlice} from './graph';
import {IntentEnvelope,CONTRACT_VERSION,goalKey,digest,permits,stableEvidence,failureFingerprint,strategyFingerprint} from './contracts';
import {resolveResources} from './resources';
import {verifyOutcome,selectionMoveVerification,sameObservedUrl,observedNavigationEffects,observedTabSelectionEffects,observedCanvaPanelEffects,observedCanvaCreationEffects,isCaptureObservation,unsupportedCaptureOutcomes,unassessedLogoOutcomes,needsIndependentLogoReview,needsIndependentStrokeReview,deferredLogoEffects,deferredStrokeEffects,invalidDeferredLogoEffectEvidence,invalidWeakSelectionMoveEvidence} from './verification';
import {prepareReusableFrame,localContractCompatible,localBindingsAuthorized} from './local-contract';
import {validateLessonEvidence,validateLessonEvidenceSet,validateResizedPracticeReview} from './training-evaluate';
import {compareCanvaSelectionMove} from './training-browser';
export type ToolContext={taskId:string;signal:AbortSignal;source:'agent';facts:Record<string,any>;userAnswers:Record<string,any>;request?:string;frameId?:string;nodeId?:string;procedureId?:string;procedureVersion?:number;runId?:string;lessonId?:string};
export type ToolSpec={name:string;description:string;effect:'read'|'write';parameters:Record<string,string>;inputSchema?:any;outputSchema?:any;operations?:string[];observation?:string;dispatchStatus?:string[];execute:(args:any,context:ToolContext)=>Promise<any>};
export interface ToolHost {catalog():Omit<ToolSpec,'execute'>[];run(name:string,args:any,context:ToolContext,readOnly:boolean):Promise<any>;startTask(taskId:string,onTakeover:()=>void,onInvalidated?:(toolPrefix:string,path?:string)=>void):Promise<void>;endTask(status?:string):Promise<void>;cancel():Promise<void>;close():Promise<void>;confirmBrowserProfile?(origin:string,profileId:string):Promise<any>;}
const terminal=new Set(['completed','cancelled']);
const fixtureTraining=(training:any)=>training?.environment==='fixture'||!!training?.visualFixture;
/** The frozen pen lesson requires both the requested value and the active
 * tool. Add the omitted tool-state outcome without weakening the user's goal. */
export function groundPenTrainingIntent(intent:any,training:any){
 if(training?.environment!=='live'||training?.lessonId!=='lesson-09'||training?.canvaEditing?.exercise!=='pen-settings'||intent?.kind!=='task'||!intent.goal||!Array.isArray(intent.goal.outcomes)||!Array.isArray(intent.goal.permittedTools))return {intent,changed:false};
 const weight=training.canvaEditing.targetWeight;let weightGrounded=false,penGrounded=false;
 const outcomes=intent.goal.outcomes.map((o:any)=>{const c=o?.check,description=String(o?.description||'');if(o?.kind==='state'&&/\bpen\b/i.test(description)&&/\b(?:active|selected)\b/i.test(description)&&c?.tool==='browser.controlState'&&c.field==='selected'&&c.op==='equals'&&c.value===true){penGrounded=true;return {...o,check:{...c,field:'pressed'}};}if(!Number.isInteger(weight)||o?.kind!=='state'||!/\bweight\b/i.test(description)||c?.tool!=='browser.observe'||!['text','snapshot'].includes(c.field)||!['contains','equals'].includes(c.op)||String(c.value)!==String(weight))return o;weightGrounded=true;return {...o,check:{tool:'browser.element',field:'value',op:'equals',value:String(weight)}};});
 const id='pen-active-training',existing=outcomes.find((o:any)=>o.id===id),expected={id,description:'The Pen tool is active in the training editor',kind:'state',check:{tool:'browser.controlState',field:'pressed',op:'equals',value:true}};
 if(existing&&JSON.stringify(existing)!==JSON.stringify(expected))throw new Error('The pen lesson has a conflicting tool-state outcome.');
 const equivalent=outcomes.some((o:any)=>o?.kind==='state'&&/\bpen\b/i.test(String(o.description||''))&&/\b(?:active|selected)\b/i.test(String(o.description||''))&&o.check?.tool==='browser.controlState'&&o.check.field==='pressed'&&o.check.op==='equals'&&o.check.value===true),permitted=intent.goal.permittedTools.includes('browser.controlState')||intent.goal.permittedTools.includes('browser.*'),elementPermitted=intent.goal.permittedTools.includes('browser.element')||intent.goal.permittedTools.includes('browser.*');if((existing||equivalent)&&permitted&&!weightGrounded&&!penGrounded)return {intent,changed:false};
 const tools=[...intent.goal.permittedTools];if(!permitted)tools.push('browser.controlState');if(weightGrounded&&!elementPermitted)tools.push('browser.element');return {intent:{...intent,goal:{...intent.goal,outcomes:existing||equivalent?outcomes:[...outcomes,expected],permittedTools:tools}},changed:true};
}
/** A page URL alone cannot establish that a drawing exists. Preserve the
 * routed outcome and require the frozen lesson's independent visual review. */
export function groundStrokeTrainingIntent(intent:any,training:any){
 const editing=training?.canvaEditing,criteria=training?.criteria;
 if(training?.environment!=='live'||training?.lessonId!=='lesson-09'||editing?.exercise!=='stroke-practice'||!editing?.reference?.sha256||!Array.isArray(criteria)||criteria.length!==2||!['practice-visible','practice-saved'].every(id=>criteria.includes(id))||intent?.kind!=='task'||!Array.isArray(intent.goal?.outcomes))return {intent,groundedIds:[] as string[]};
 const groundedIds:string[]=[],outcomes=intent.goal.outcomes.map((outcome:any)=>{
  const check=outcome?.check;if(outcome?.kind!=='state'||check?.tool!=='browser.observe'||check.field!=='url'||check.op!=='equals'||check.value!==editing.designUrl)return outcome;
  const {check:discarded,...rest}=outcome;groundedIds.push(outcome.id);return {...rest,kind:'information'};
 });
 return {intent:groundedIds.length?{...intent,goal:{...intent.goal,outcomes}}:intent,groundedIds};
}
/** Keep executable continuations and nodes that still explain the current
 * frame's evidence. Older graph versions and the action journal stay intact. */
export function retainContinuationNodes(nodes:GraphNode[],roots:string[]):GraphNode[]{
 const byId=new Map(nodes.map(node=>[node.id,node]));if(byId.size!==nodes.length)throw new Error('Duplicate node ID');
 const keep=new Set<string>(),pending=[...new Set(roots)];
 while(pending.length){const id=pending.pop()!;if(keep.has(id))continue;const node=byId.get(id);if(!node)throw new Error(`Missing continuation node ${id}`);keep.add(id);if(node.next)pending.push(node.next);if(node.kind==='branch')pending.push(node.otherwise);}
 return nodes.filter(node=>keep.has(node.id));
}
/** A fresh, unique editable control can correct only a mistaken compatible role. */
export function alternativeEditableRole(args:any,observation:any){
 const roles=['textbox','spinbutton','searchbox'];if(args?.action!=='fill'||!roles.includes(args.role)||typeof args.name!=='string'||!args.name||observation?.securityChallenge===true||typeof observation?.snapshot!=='string'||observation.snapshot.length>=30000)return null;
 const matches=observation.snapshot.split('\n').flatMap((line:string)=>{const match=line.match(/^- (textbox|spinbutton|searchbox) (".*")$/);if(!match)return [];try{return JSON.parse(match[2])===args.name?[match[1]]:[];}catch{return [];}});
 return matches.length===1&&matches[0]!==args.role?matches[0]:null;
}
/** Repeat only when a fresh field or tab state proves the target changed. */
export function observedTabBecameInactive(name:string,element:any,previous:any[],current:any,afterStep:number){
 const has=(snapshot:string,role:string)=>snapshot.split('\n').includes('- '+role+' '+JSON.stringify(name));
 if(!element||element.disabled!==false||typeof element.url!=='string'||!current||current.url!==element.url||current.securityChallenge===true||!Number.isSafeInteger(current.tabId)||typeof current.profileId!=='string'||typeof current.snapshot!=='string'||current.snapshot.length>=30000||!has(current.snapshot,'tab')||has(current.snapshot,'tabpanel')||!/(?:^|\n)- tabpanel /m.test(current.snapshot))return false;
 return previous.some(p=>p.step>afterStep&&p.url===current.url&&p.tabId===current.tabId&&p.profileId===current.profileId&&p.securityChallenge!==true&&typeof p.snapshot==='string'&&p.snapshot.length<30000&&has(p.snapshot,'tab')&&has(p.snapshot,'tabpanel'));
}
/** A reopened panel is safe only when its previous open state and current
 * closed state are both observed on the same page and profile. */
export function observedButtonPanelClosed(name:string,element:any,previous:any[],current:any,afterStep:number,rebind?:any){
 const line=(label:string)=>'- button '+JSON.stringify(label),has=(snapshot:string,label:string)=>snapshot.split('\n').filter(x=>x===line(label)).length===1;
 if(!element||element.disabled!==false||typeof element.url!=='string'||!current||current.url!==element.url||current.securityChallenge===true||!Number.isSafeInteger(current.tabId)||typeof current.profileId!=='string'||typeof current.snapshot!=='string'||current.snapshot.length>=30000||!has(current.snapshot,name)||current.snapshot.split('\n').includes(line(name+' panel open')))return false;
 return previous.some(p=>{const sameTab=p.tabId===current.tabId||rebind&&rebind.previousTabId===p.tabId&&rebind.tabId===current.tabId&&rebind.profileId===current.profileId&&rebind.designUrl===current.url;return p.step>afterStep&&p.url===current.url&&p.profileId===current.profileId&&sameTab&&p.securityChallenge!==true&&typeof p.snapshot==='string'&&p.snapshot.length<30000&&has(p.snapshot,name+' panel open');});
}
/** Canva exposes the open Draw panel as three tools, rather than an expanded
 * Draw button. Require the Select tool to be active before reopening it. */
export function observedCanvaDrawPanelClosed(element:any,previous:any[],current:any,afterStep:number,select:any,editing:any){
 const count=(snapshot:string,name:string)=>snapshot.split('\n').filter(line=>line==='- button '+JSON.stringify(name)).length,tools=['Pen','Marker','Highlighter'],valid=(page:any)=>page?.securityChallenge!==true&&typeof page?.snapshot==='string'&&page.snapshot.length<30000&&page.url===editing?.designUrl&&page.tabId===editing?.tabId&&page.profileId===editing?.profileId;
 try{const url=new URL(editing?.designUrl);if(url.origin!=='https://www.canva.com'||!/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(url.pathname))return false;}catch{return false;}
 if(!editing||!valid(current)||element?.disabled!==false||element.url!==current.url||count(current.snapshot,'Draw')!==1||count(current.snapshot,'Select')!==1||tools.some(name=>count(current.snapshot,name)!==0)||select?.role!=='button'||select.name!=='Select'||select.disabled!==false||select.pressed!==true||select.url!==current.url||!Number.isFinite(select.observedAt)||!Number.isFinite(current.observedAt)||Math.abs(select.observedAt-current.observedAt)>10000)return false;
 return previous.some(page=>valid(page)&&page.step>afterStep&&count(page.snapshot,'Draw')===1&&tools.every(name=>count(page.snapshot,name)===1));
}
/** Settings is repeatable only when its prior Weight controls were observed
 * open and the same current control explicitly reports a collapsed state. */
export function observedCanvaSettingsPanelClosed(element:any,previous:any[],current:any,afterStep:number,settings:any,editing:any){
 const count=(snapshot:string,role:string,name:string)=>snapshot.split('\n').filter(line=>line==='- '+role+' '+JSON.stringify(name)).length,valid=(page:any)=>page?.securityChallenge!==true&&typeof page?.snapshot==='string'&&page.snapshot.length<30000&&page.url===editing?.designUrl&&page.tabId===editing?.tabId&&page.profileId===editing?.profileId;
 try{const url=new URL(editing?.designUrl);if(url.origin!=='https://www.canva.com'||!/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(url.pathname))return false;}catch{return false;}
 if(!valid(current)||element?.disabled!==false||element.url!==current.url||count(current.snapshot,'button','Settings')!==1||count(current.snapshot,'button','Pen')!==1||count(current.snapshot,'spinbutton','Weight')!==0||count(current.snapshot,'slider','Weight')!==0||settings?.role!=='button'||settings.name!=='Settings'||settings.disabled!==false||settings.expanded!==false||settings.url!==current.url||!Number.isFinite(settings.observedAt)||!Number.isFinite(current.observedAt)||Math.abs(settings.observedAt-current.observedAt)>10000)return false;
 return previous.some(page=>valid(page)&&page.step>afterStep&&count(page.snapshot,'button','Settings')===1&&count(page.snapshot,'spinbutton','Weight')===1&&count(page.snapshot,'slider','Weight')===1);
}
/** Tab may commit a new edit, but never repeat a bare key press. */
export function repeatedTabAfterFreshFill(args:any,effects:any[],frame:Frame,element:any){
 if(args?.action!=='press'||args.value!=='Tab'||!['textbox','searchbox','combobox'].includes(args.role)||typeof args.name!=='string'||element?.disabled!==false||typeof element.value!=='string'||typeof element.url!=='string')return false;
 const presses=effects.filter(e=>e?.tool==='browser.act'&&digest(e.args)===digest(args)&&Number.isFinite(e.step)),lastPress=Math.max(-1,...presses.map(e=>e.step)),fill=[...effects].reverse().find(e=>e?.tool==='browser.act'&&e.frameId===frame.id&&e.args?.action==='fill'&&e.args.role===args.role&&e.args.name===args.name&&typeof e.args.value==='string'&&Number.isFinite(e.step));
 if(!fill||fill.step<=lastPress||effects.some(e=>Number.isFinite(e?.step)&&e.step>fill.step&&['browser.open','browser.navigate','browser.select'].includes(e.tool)))return false;
 const requested=fill.args.value,actual=element.value,matching=actual===requested||/^-?\d+(?:\.\d+)?$/.test(requested)&&actual.trim().replace(/\s*px$/i,'')===requested;
 if(!matching)return false;return Object.entries(frame.locals||{}).some(([key,value]:[string,any])=>{const evidence=frame.evidence?.[key];return evidence?.kind==='observe'&&typeof evidence.observedStep==='number'&&Number.isFinite(evidence.observedStep)&&evidence.observedStep<=fill.step&&value?.role===args.role&&value?.name===args.name&&value?.url===element.url;});
}
export async function repeatedBrowserActionChanged(tool:string,args:any,inspect:(role:string,name:string)=>Promise<any>,inspectHistory?:(element:any)=>Promise<boolean>){
 if(tool==='browser.select')return true;
 if(tool!=='browser.act'||typeof args.role!=='string'||typeof args.name!=='string')return false;
 if(args.action==='click'&&args.role==='tab'){const element=await inspect(args.role,args.name);if(element?.disabled!==false)return false;if(element.selected===false)return true;if(element.selected===true||!inspectHistory)return false;return inspectHistory(element);}
 if(args.action==='click'&&args.role==='button'&&inspectHistory){const element=await inspect(args.role,args.name);return element?.disabled===false&&await inspectHistory(element);}
 if(args.action==='press'&&args.value==='Tab'&&inspectHistory){const element=await inspect(args.role,args.name);return element?.disabled===false&&await inspectHistory(element);}
 if(args.action!=='fill'||typeof args.value!=='string')return false;
 const element=await inspect(args.role,args.name);return element?.disabled===false&&typeof element.value==='string'&&element.value!==args.value;
}
/** A trainer may abandon an uncertain selection click only after reviewing the
 * current, bound training canvas. This does not establish whether it fired. */
export function inspectedCanvaSelection(task:any,page:any,shot:any,review:any,now=Date.now()){
 const training=task?.context?.training,editing=training?.canvaEditing,pending=task?.pendingAction,frame=task?.frames?.find((f:any)=>f.id===pending?.frameId),node=frame?.procedure?.nodes?.find((n:any)=>n.id===pending?.nodeId);
 if(task?.status!=='paused'||training?.environment!=='live'||!['lesson-08','lesson-09'].includes(training.lessonId)||!editing||pending?.tool!=='browser.pointer'||pending.args?.action!=='click'||!Array.isArray(pending.args.points)||pending.args.points.length!==1||!['x','y'].every(k=>Number.isFinite(pending.args.points[0]?.[k])&&pending.args.points[0][k]>=0&&pending.args.points[0][k]<=1000)||node?.kind!=='action'||node.tool!=='browser.pointer'||!/\bselect/i.test(node.label||''))return false;
 if(review?.selection!=='none'||typeof review.note!=='string'||review.note.trim().length<20||review.note.length>1000)return false;
 const after=Date.parse(pending.at),fresh=(e:any)=>{const when=Date.parse(e?.created);return Number.isFinite(after)&&Number.isFinite(when)&&when>=after&&when<=now+5000&&now-when<=300000;};
 const p=page?.content,s=shot?.content,snapshot=p?.snapshot;
 return page?.tool==='browser.observe'&&shot?.tool==='browser.capture'&&fresh(page)&&fresh(shot)&&p?.profileId===editing.profileId&&p?.tabId===editing.tabId&&p?.url===editing.designUrl&&p?.securityChallenge!==true&&typeof snapshot==='string'&&snapshot.length<30000&&/^- application "Canvas content"$/m.test(snapshot)&&/^- button "Select"$/m.test(snapshot)&&!/(?:Resize selection from|Toggle font selector|Font size selector)/i.test(snapshot)&&s?.tabId===editing.tabId&&s?.url===editing.designUrl&&Number.isFinite(s?.width)&&s.width>0&&Number.isFinite(s?.height)&&s.height>0;
}
/** Record a timed-out move as indeterminate only after a trainer has reviewed
 * the same selection, and independent measurements bracket its dispatch. */
export function inspectedCanvaMove(task:any,beforeEvidence:any,afterEvidence:any,shot:any,review:any,current:any,now=Date.now()){
 const training=task?.context?.training,editing=training?.canvaEditing,pending=task?.pendingAction,frame=task?.frames?.find((f:any)=>f.id===pending?.frameId),node=frame?.procedure?.nodes?.find((n:any)=>n.id===pending?.nodeId);
 if(task?.status!=='paused'||training?.environment!=='live'||!['lesson-08','lesson-09'].includes(training.lessonId)||!editing||pending?.tool!=='browser.pointer'||pending.args?.action!=='moveSelection'||node?.kind!=='action'||node.tool!=='browser.pointer'||node.args?.action!=='moveSelection'||review?.selection!=='same'||typeof review.note!=='string'||review.note.trim().length<20||review.note.length>1000)return null;
 const dispatch=Date.parse(pending.at),beforeAt=Date.parse(beforeEvidence?.created),afterAt=Date.parse(afterEvidence?.created),shotAt=Date.parse(shot?.created),before=beforeEvidence?.content,after=afterEvidence?.content;
 if(![dispatch,beforeAt,afterAt,shotAt].every(Number.isFinite)||beforeAt>dispatch||dispatch-beforeAt>60000||afterAt<dispatch||shotAt<dispatch||afterAt>now+5000||shotAt>now+5000||now-afterAt>300000||now-shotAt>300000||beforeEvidence?.tool!=='browser.selection'||afterEvidence?.tool!=='browser.selection'||shot?.tool!=='browser.capture'||!Number.isFinite(before?.observedAt)||!Number.isFinite(after?.observedAt)||!Number.isFinite(current?.observedAt)||before.observedAt>dispatch||after.observedAt<dispatch||Math.abs(beforeAt-before.observedAt)>5000||Math.abs(afterAt-after.observedAt)>5000||current.observedAt<after.observedAt||current.observedAt>now+5000||now-current.observedAt>30000)return null;
 if(before?.profileId!==editing.profileId||before?.tabId!==editing.tabId||before?.url!==editing.designUrl||shot?.content?.tabId!==editing.tabId||shot?.content?.url!==editing.designUrl||shot?.content?.width!==after?.viewportWidth||shot?.content?.height!==after?.viewportHeight)return null;
 try{
  const move={before,dx:pending.args.dx,dy:pending.args.dy},delta=compareCanvaSelectionMove(move,after),unchanged=compareCanvaSelectionMove({before:after,dx:pending.args.dx,dy:pending.args.dy},current),axis=(actual:number,requested:number)=>Math.abs(requested)<1?Math.abs(actual)<=3:actual*requested>=0&&Math.abs(actual)<=Math.abs(requested)+3;
  if(!axis(delta.deltaX,move.dx)||!axis(delta.deltaY,move.dy)||Math.abs(delta.widthChange)>3||Math.abs(delta.heightChange)>3||Math.abs(unchanged.deltaX)>1||Math.abs(unchanged.deltaY)>1||Math.abs(unchanged.widthChange)>1||Math.abs(unchanged.heightChange)>1)return null;
  return {x:delta.deltaX,y:delta.deltaY,widthChange:delta.widthChange,heightChange:delta.heightChange};
 }catch{return null;}
}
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
 private routing:AbortController|null=null;
 constructor(readonly store:Store,private retriever:Retriever,private planner:Planner,private tools:ToolHost,private emit:(event:string,data:any)=>void){
  planner.setBudget?.(async id=>{const t=this.active;if(!t||id!==t.id||!t.recovery)return;this.tickRecovery();if(t.recovery.calls>=20||t.recovery.activeMs>=600000)throw Object.assign(new Error('Investigation budget reached; continue or provide help.'),{code:'RECOVERY_BUDGET'});t.recovery.calls++;await this.save('recovery.model-call',{calls:t.recovery.calls});});
 }
 private tickRecovery(){const r=this.active?.recovery;if(!r)return;const now=Date.now();if(r.startedAt)r.activeMs+=now-r.startedAt;r.startedAt=now;}
 async message(text:string,context:Record<string,any>={},expectedQuestion?:{taskId:string;id:string}|null):Promise<{task?:Task;reply?:string}>{
  if(this.routing)throw new Error('Still interpreting the previous message.');
  const controller=new AbortController();this.routing=controller;const epoch=this.epoch,start=Date.now();let intent:IntentEnvelope;
  const independentTraining=!!context.__training;
  const question=!independentTraining&&this.active?.status==='waiting'?this.active.question:null;
  const checkAnswer=()=>{if(expectedQuestion!==undefined&&((expectedQuestion?.id||null)!==(question?.id||null)||(expectedQuestion?.taskId||null)!==(question?.taskId||null)))throw new Error('The question changed while you were speaking. Please answer the current question.');};
  try{
   if(!text.trim())throw new Error('Enter a message.');
   // Trainer hints are evidence for the current lesson, never corrections to
   // the user's objective or a new task. Do not send them through intent
   // routing, which can otherwise weaken the goal or replace its authority.
   if(context.__trainerGuidance){
    const task=this.active;if(!task?.context.training||terminal.has(task.status)||task.status==='evaluating')throw new Error('No active training task to guide.');
     if(task.context.training.replanAfterSelectionInspection||task.context.training.replanAfterMoveInspection)throw new Error('Resume the inspected selection checkpoint before giving further guidance.');
    if(task.status!=='paused')await this.pause(task.id,'Updating the lesson from trainer guidance.');controller.signal.throwIfAborted();
    const assessmentFeedback=task.context.training.failedAssessment;
    const repeated=task.context.guidance?.at(-1)===text;task.context.guidance=[...(task.context.guidance||[]),text];task.context.guidanceSources=[...(task.context.guidanceSources||[]),'trainer'];
    if(task.recovery&&!repeated){task.recovery.calls=0;task.recovery.activeMs=0;task.recovery.startedAt=0;task.recovery.episode++;}
    task.question=null;task.error='Trainer supplied additional guidance';await this.save('training.guidance',{source:'trainer',text});
    this.launch(async signal=>{if(!await this.prepareResources(signal))return;if(await this.investigate(new Error(task.error!),undefined,undefined,signal)){if(assessmentFeedback&&task.context.training.failedAssessment===assessmentFeedback){delete task.context.training.failedAssessment;await this.save('training.assessment-guidance-planned');}await this.execute(signal);}});
    return {task};
   }
   const routeKey=digest({text:text.trim(),version:CONTRACT_VERSION,routeRevision:3});
   let cached=!question&&!this.isRunning?await this.store.call<IntentEnvelope|null>('intentRoute',{key:routeKey}):null;
   // Cached routing is only a speed hint; current contracts still apply.
   if(cached)try{cached=validateRoutedIntent(cached,this.tools.catalog());}catch{cached=null;}
   if(cached?.contextDependent===false)intent=cached;
   else if(this.planner.route)intent=await this.planner.route(text,{question,active:!independentTraining&&this.active?{id:this.active.id,request:this.active.request,status:this.active.status,goal:this.active.intent?.goal}:null,recent:independentTraining?null:this.active?.result},this.tools.catalog(),controller.signal);
   else if(question){checkAnswer();await this.answer(question.taskId,question.id,parseQuestionAnswer(question,text));return {task:this.active!};}
   else return {task:await this.submit(text,context)};
   controller.signal.throwIfAborted();if(epoch!==this.epoch)throw new Error('Message cancelled');if(independentTraining&&intent.kind!=='task')throw new Error('A new lesson attempt requires a standalone task.');if(independentTraining)intent=groundStrokeTrainingIntent(groundPenTrainingIntent(intent,context.__training).intent,context.__training).intent;
   if(intent.kind==='conversation'){this.emit('reply',intent.reply);return {reply:intent.reply};}
   if(intent.kind==='answer'){
    checkAnswer();
    if(!question){const reply='There is no active question. Please tell me the task you want to do.';this.emit('reply',reply);return {reply};}
    await this.answer(question.taskId,question.id,parseQuestionAnswer(question,text));return {task:this.active!};
   }
   if(intent.kind==='control'){
    const task=this.active;if(!task)throw new Error('No task selected');
    if(intent.control==='resume')return {task:await this.resume(task.id)};
    if(intent.control==='cancel')return {task:await this.cancel(task.id)||undefined};
    return {task:await this.pause(task.id,intent.control==='defer'?'Saved for later.':'Paused by you.')};
   }
   if(intent.kind==='guidance'||intent.kind==='correction'&&this.active&&!terminal.has(this.active.status)){
    const task=this.active;if(!task)throw new Error('No task to guide');
    await this.pause(task.id,'Updating the task from your guidance.');
    controller.signal.throwIfAborted();
    task.context.guidance=[...(task.context.guidance||[]),text];task.context.guidanceSources=[...(task.context.guidanceSources||[]),context.__trainerGuidance?'trainer':'user'];task.context.originalMessage=text;
    if(intent.kind==='correction'&&intent.goal){task.context.objectiveHistory=[...(task.context.objectiveHistory||[]),task.intent];task.intent=intent;task.request=intent.request;task.resources=[];task.outcomes=[];task.context.resources={};task.context.resourceSelections={};task.context.savedCorrections=[];}
    if(task.recovery){task.recovery.calls=0;task.recovery.activeMs=0;task.recovery.startedAt=0;task.recovery.episode++;}
    task.question=null;task.error='User supplied additional guidance';
    this.launch(async signal=>{if(!await this.prepareResources(signal))return;if(await this.investigate(new Error(task.error!),undefined,undefined,signal))await this.execute(signal);});
    return {task};
   }
   if(this.active&&!terminal.has(this.active.status)&&this.active.status!=='paused')await this.pause(this.active.id,'Saved while another task runs.');
   controller.signal.throwIfAborted();
   if(intent.kind==='task'&&intent.contextDependent===false)await this.store.call('saveIntentRoute',{key:routeKey,intent});
   controller.signal.throwIfAborted();
   return {task:await this.submit(intent.request||text,{...context,__intent:intent,__originalMessage:text,__routingMs:Date.now()-start})};
  }finally{if(this.routing===controller)this.routing=null;}
 }
 async initialize(){
  const tasks=await this.store.call<Task[]>('unfinished');
  for(const task of tasks)if(!terminal.has(task.status)){
   const penIntent=groundPenTrainingIntent(task.intent,task.context?.training);if(penIntent.changed){const invalid=(task.outcomes||[]).filter(e=>e.outcomeId!=='pen-active-training');task.context.invalidatedOutcomeEvidence=[...(task.context.invalidatedOutcomeEvidence||[]),...invalid.map(e=>({...e,reason:'The weight was checked without confirming that the Pen tool was active.'}))];task.outcomes=(task.outcomes||[]).filter(e=>!invalid.includes(e));task.intent=penIntent.intent;task.context.initial=null;task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'training.pen-goal-grounded',data:{invalidatedOutcomeIds:invalid.map(e=>e.outcomeId)}}});}
   const strokeIntent=groundStrokeTrainingIntent(task.intent,task.context?.training);if(strokeIntent.groundedIds.length){const invalid=(task.outcomes||[]).filter(e=>strokeIntent.groundedIds.includes(e.outcomeId)),existing=new Set((task.context.unverified||[]).map((e:any)=>typeof e==='string'?e:e.id));task.context.invalidatedOutcomeEvidence=[...(task.context.invalidatedOutcomeEvidence||[]),...invalid.map(e=>({...e,reason:'The page URL cannot verify the drawing.'}))];for(const id of invalid.flatMap(e=>e.effectIds||[])){const effect=(task.context.completedEffects||[]).find((e:any)=>e.id===id&&e.tool==='browser.pointer'&&e.args?.action==='stroke');if(effect&&!existing.has(id)){task.context.unverified=[...(task.context.unverified||[]),effect];existing.add(id);}}task.outcomes=(task.outcomes||[]).filter(e=>!invalid.includes(e));task.context.training.originalStrokeOutcomes=task.intent?.goal?.outcomes.filter(o=>strokeIntent.groundedIds.includes(o.id));task.intent=strokeIntent.intent;task.context.initial=null;task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'training.stroke-goal-grounded',data:{outcomeIds:strokeIntent.groundedIds,invalidatedOutcomeIds:invalid.map(e=>e.outcomeId)}}});}
   const training=task.context?.training,shot=training?.canvaCapture,region=training?.canvaEditing?.practiceRegion,stroke=(task.context?.completedEffects||[]).find((e:any)=>e.tool==='browser.pointer'&&e.args?.action==='stroke'&&e.args.captureId===shot?.captureId);if(training?.canvaEditing?.exercise==='stroke-practice'&&!training.practiceActionCapture&&shot&&stroke&&region&&shot.width===region.width&&shot.height===region.height&&shot.tabId===training.canvaEditing.tabId&&shot.url===training.canvaEditing.designUrl){training.practiceActionCapture={...shot};task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'training.practice-capture-recovered',data:{captureId:shot.captureId,effectId:stroke.id}}});}
   const captures=unsupportedCaptureOutcomes(task),visual=unassessedLogoOutcomes(task),invalid=[...new Set([...captures,...visual])];
   if(invalid.length){task.outcomes=(task.outcomes||[]).filter(e=>!invalid.includes(e));task.context.invalidatedOutcomeEvidence=[...(task.context.invalidatedOutcomeEvidence||[]),...invalid.map(e=>({...e,reason:captures.includes(e)?'Screenshot metadata does not prove visual content or an action.':'The visual outcome requires independent assessment.'}))];task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'outcome.evidence-invalidated',data:{outcomeIds:invalid.map(e=>e.outcomeId),reason:captures.length?'capture-metadata':'independent-visual-review'}}});}
   const invalidVisual=invalidDeferredLogoEffectEvidence(task),invalidMove=invalidWeakSelectionMoveEvidence(task),invalidEffects=[...new Set([...invalidVisual,...invalidMove])];
   if(invalidEffects.length){const valid=(task.context.effectEvidence||[]).filter((e:any)=>!invalidEffects.includes(e)),stillProven=new Set([...valid,...(task.outcomes||[])].flatMap((e:any)=>e.effectIds||[])),existing=new Set((task.context.unverified||[]).map((e:any)=>typeof e==='string'?e:e.id)),restored:string[]=[];
    for(const id of new Set<string>(invalidEffects.flatMap((e:any)=>e.effectIds))){if(existing.has(id)||stillProven.has(id))continue;const effect=(task.context.completedEffects||[]).find((e:any)=>e.id===id);task.context.unverified=[...(task.context.unverified||[]),effect||id];existing.add(id);restored.push(id);}
    task.context.effectEvidence=valid;task.context.invalidatedEffectEvidence=[...(task.context.invalidatedEffectEvidence||[]),...invalidEffects.map((e:any)=>({...e,reason:invalidMove.includes(e)?'A positive coordinate alone does not prove that the object moved.':'A deferred visual outcome does not verify individual actions.'}))];task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'effect.evidence-invalidated',data:{effectIds:restored,reason:invalidMove.length?'insufficient-movement-evidence':'independent-visual-review'}}});
   }
   if(task.status==='evaluating'&&task.context.training?.evaluatingAt)continue;const cleared=knownPreDispatchBrowserFailure(task);if(cleared){task.context.browserDeferredConnection={nodeId:task.pendingAction!.nodeId};task.pendingAction=null;}if(task.recovery)task.recovery.startedAt=0;task.status='paused';task.error=task.pendingAction?'Interrupted after action dispatch. Inspect the actual effect before continuing.':'Task interrupted. Resume to refresh the environment.';task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'task.recovered',data:{pendingAction:task.pendingAction,clearedPreDispatchBrowserFailure:cleared}}});
  }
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
 async submit(text:string,context:Record<string,any>={},fixture?:{procedure:Procedure;inputs:Record<string,any>}):Promise<Task>{
  if(this.planner.route&&!fixture&&!context.__intent){const routed=await this.message(text,context);if(!routed.task)throw new Error('This message was handled as conversation, without creating a task.');return routed.task;}
  if(this.reservation||this.running||this.active&&!terminal.has(this.active.status)&&!['paused','evaluating'].includes(this.active.status))throw new Error('Pause the current task before starting another.');
  this.reservation=true;
  const epoch=this.epoch;let created!:()=>void;this.creation=new Promise<void>(resolve=>created=resolve);
  try{
   if(!text.trim())throw new Error('Describe a task.');
   if(epoch!==this.epoch)throw new Error('Task cancelled before execution');
   const {__intent:declaredIntent,__originalMessage:originalMessage,__routingMs:routingMs,__training:training,...taskContext}=context;
   const groundedIntent=training?groundStrokeTrainingIntent(groundPenTrainingIntent(declaredIntent,training).intent,training).intent:declaredIntent;const now=new Date().toISOString();const task:Task={id:randomUUID(),request:text.trim(),status:'planning',createdAt:now,updatedAt:now,frames:[],question:null,result:null,error:null,steps:0,repairs:0,pendingAction:null,planRevision:1,context:{...taskContext,originalMessage,requestKey:requestKey(text,taskContext),...(training?{training}: {})},timings:{routingMs:routingMs||0},intent:groundedIntent?structuredClone(groundedIntent):undefined,resources:[],outcomes:[]};
   this.active=task;await this.save('task.created');if(training)await this.store.call('trainingRun',{taskId:task.id,runId:training.runId,lessonId:training.lessonId,content:training});if(epoch!==this.epoch)throw new Error('Task cancelled before execution');this.launch(async signal=>{
    const start=Date.now();let phase=Date.now();const binding=fixture?null:await this.store.call('binding',{request:task.context.requestKey});await this.timing(task.id,'binding',phase);let proposal=fixture,exactReused=false;
    phase=Date.now();if(!await this.prepareResources(signal))return;await this.timing(task.id,'resources',phase);task.timings.lookupMs=Date.now()-start;
    if(binding){const p=await this.store.call<Procedure>('procedure',{id:binding.procedureId,version:binding.version});if(p?.status==='verified'&&await this.compatible(p)){proposal={procedure:p,inputs:binding.inputs};exactReused=true;}}
    if(!proposal&&!fixture){phase=Date.now();const rows=await this.store.call<any[]>('verifiedBindings',{prefix:normalized(text).slice(0,5),context:JSON.stringify(stable(taskContext))});proposal=templateBinding(text,rows)||undefined;await this.timing(task.id,'template',phase);}
    if(proposal&&!fixture&&!await this.compatible(proposal.procedure))proposal=undefined;
    const templateReused=!!proposal&&!exactReused&&!fixture;
    if(!proposal){phase=Date.now();const candidates=await this.candidates(text);await this.timing(task.id,'retrieval',phase);this.check(signal);task.context.planPreview=candidates.filter(p=>p.status==='verified').map(p=>p.title).slice(0,4);if(task.context.planPreview.length)await this.save('plan.preview');phase=Date.now();proposal=await this.planner.plan(task,candidates,this.tools.catalog(),signal);await this.timing(task.id,'modelAndValidation',phase);this.check(signal);await this.register(proposal.procedure,task.id);}
    else if(fixture)await this.register(fixture.procedure,task.id);
    this.check(signal);validateBindings(proposal.procedure.inputs,proposal.inputs);task.context.initial={procedureId:proposal.procedure.id,version:proposal.procedure.version,inputs:proposal.inputs};task.frames=[this.frame(proposal.procedure,proposal.inputs)];task.context.completedGraphs=[];task.context.unverified=[];task.timings.planningMs=Date.now()-start;task.status='running';await this.save('plan.ready',{reused:exactReused||templateReused,reuseKind:templateReused?'template':exactReused?'exact':'none'});this.retriever.startIndexing?.(signal,task.id);await this.execute(signal);
   });return task;
  }finally{this.reservation=false;created();this.creation=null;}
 }
 private frame(procedure:Procedure,inputs:any,nodeId=procedure.entry):Frame{return {id:randomUUID(),procedure,nodeId,inputs,locals:{},visits:{},evidence:{}};}
 private async candidates(query:string){const fixture=fixtureTraining(this.active?.context.training),found=await this.retriever.search(query,fixture);return fixture?found:found.filter(p=>p.trainingEnvironment!=='fixture');}
 private async compatible(p:Procedure,seen=new Set<string>()):Promise<boolean>{
  if(p.trainingEnvironment==='fixture'&&!fixtureTraining(this.active?.context.training))return false;
  if(!this.active?.intent?.goal)return true;
  const key=p.id+'@'+p.version;if(seen.has(key))return false;seen.add(key);
  if(p.contract?.scope==='local')return localContractCompatible(p,this.active.intent.goal.permittedTools,this.tools.catalog());
  if(p.contract?.version!==CONTRACT_VERSION||p.contract.goalKey!==goalKey(this.active.intent.goal))return false;
  if(p.contract.resourcesKey!==this.resourceKey()||p.contract.toolsKey!==digest(this.tools.catalog()))return false;
  for(const node of p.nodes){
   if((node.kind==='action'||node.kind==='observe')&&!permits(this.active.intent.goal.permittedTools,node.tool)&&!(this.active.recovery&&this.tools.catalog().find(t=>t.name===node.tool)?.effect==='read'))return false;
   if(node.kind==='call'){const child=await this.store.call<Procedure>('procedure',{id:node.procedureId,version:node.version});if(!child||!await this.compatible(child,new Set(seen)))return false;}
  }return true;
 }
 private resourceKey(){return digest((this.active?.resources||[]).map(r=>({id:r.id,kind:r.kind,value:stableEvidence(r.value)})));}
 private async prepareResources(signal:AbortSignal){
  try{await resolveResources(this.active!,this.tools,this.store,signal);if(this.active!.context.preferenceNotice){this.emit('reply',this.active!.context.preferenceNotice);delete this.active!.context.preferenceNotice;}return true;}
  catch(e:any){if(e.code!=='RESOURCE_REQUIRED')throw e;const t=this.active!;t.context.resourceQuestion=e.resource;
   t.question={id:randomUUID(),taskId:t.id,nodeId:t.frames.at(-1)?.nodeId||'resources',question:e.message,outputType:e.choices.length?'object':'string',options:[],kind:'resource',purpose:'information',choices:e.choices,allowOther:!e.choices.length,...(e.resource.kind==='folder'&&!e.choices.length?{inputHint:'folder' as const}:{})};
   t.status='waiting';await this.save('resource.choice',t.question);this.emit('question',t.question);this.emit('reply',t.question.question);return false;
  }
 }
 private async requestHelp(message:string,purpose:'information'|'manual_action'|'demonstration'|'continue'='information',surface?:number){
  const t=this.active!;
  if(purpose==='demonstration'){
   if(!surface||!Number.isSafeInteger(surface))purpose='manual_action';
   else try{const observation=await this.tools.run('screen.capture',{handle:surface},this.context(this.controller?.signal||new AbortController().signal),true);if(t.recovery)t.recovery.before=observation;}catch{purpose='manual_action';}
  }
  if(t.recovery){this.tickRecovery();t.recovery.startedAt=0;t.recovery.awaiting=purpose;t.recovery.surface=surface;t.timings.recoveryMs=t.recovery.activeMs;}
  t.question={id:randomUUID(),taskId:t.id,nodeId:t.frames.at(-1)?.nodeId||'planning',question:message,outputType:'string',options:[],kind:'recovery',purpose,allowOther:true,choices:purpose==='continue'?[{label:'Continue investigating',value:'continue'},{label:'Save for later',value:'defer'}]:purpose==='manual_action'||purpose==='demonstration'?[{label:'Done — inspect the result',value:'done'},{label:'Save for later',value:'defer'}]:undefined};
  t.status='waiting';await this.save('recovery.help',t.question);this.emit('question',t.question);this.emit('reply',message);return false;
 }
 private async investigate(error:Error,frame:Frame|undefined,node:GraphNode|undefined,signal:AbortSignal):Promise<boolean>{
  const t=this.active!;t.error=error.message;t.status='investigating';
  t.recovery||={episode:1,calls:0,activeMs:0,startedAt:Date.now(),attempts:[]};this.tickRecovery();
  const r=t.recovery,observations=t.frames.map(f=>Object.fromEntries(Object.entries(f.locals).filter(([k])=>['observe','ask'].includes(f.evidence?.[k]?.kind||''))));
  const fingerprint=failureFingerprint(error.message,node,t.resources),evidenceHash=digest(stableEvidence(observations));
  const currentEpisode=(a:any)=>(a.episode??1)===r.episode,repeats=r.attempts.filter(a=>currentEpisode(a)&&a.fingerprint===fingerprint&&a.evidenceHash===evidenceHash);
  r.needsDifferentStrategy=repeats.length>=1;r.failure=error.message;
  const attempt={fingerprint,evidenceHash,strategy:r.strategy||node?.kind||'planning',error:error.message,at:new Date().toISOString(),progress:!repeats.length,episode:r.episode};r.attempts.push(attempt);r.attempts=r.attempts.slice(-40);
  await this.store.call('recoveryExperience',{taskId:t.id,goalKey:t.intent?.goal?goalKey(t.intent.goal):t.request,fingerprint,content:attempt});await this.save('recovery.started',attempt);
  if(t.pendingAction&&await this.reconcilePending(signal))return true;
  if(repeats.length>=2&&!t.pendingAction){const message=`The same failure recurred without new evidence: ${error.message}. Inspect the target or supply a different observation before continuing.`;if(t.context.training){t.status='blocked';t.error=message;await this.save('recovery.no-progress',{fingerprint,evidenceHash,attempts:repeats.length+1});this.emit('status',{taskId:t.id,text:t.status});return false;}return this.requestHelp(message,'information');}
  if(r.calls>=20||r.activeMs>=600000)return this.requestHelp('I have saved the task and the evidence from this investigation. Continue investigating, give me new information, or save it for later.','continue');
  try{
   const history=await this.store.call('recoveryExperiences',{goalKey:t.intent?.goal?goalKey(t.intent.goal):t.request});
   const decision=this.planner.recover?await this.planner.recover(t,{failedNode:node,frames:t.frames,history,events:await this.store.call('events',{taskId:t.id})},this.tools.catalog(),signal):{kind:'investigate' as const,strategy:'repair '+error.message,instruction:'Repair the failure using new evidence: '+error.message,question:'',purpose:'information' as const};
   this.check(signal);
   if(decision.kind==='help')return this.requestHelp(decision.question||`I need help with ${node?.label||t.request}. ${error.message}`,decision.purpose,decision.surface);
   if(repeats.length>=2&&repeats.some(a=>a.strategy===decision.strategy))return this.requestHelp(`I have repeated the same unsuccessful approach to ${node?.label||t.request}. ${error.message}. Please provide a different fact, show the intended control, or describe a change I can inspect.`);
   r.strategy=decision.strategy;
   if(!this.planner.recover&&repeats.length>=2)return this.requestHelp(`I need new information to continue: ${error.message}`);
   // A production recovery replaces the remaining continuation, including its dependencies.
   if(this.planner.recover){const hint=error.message==='Trainer supplied additional guidance'&&t.context.guidanceSources?.at(-1)==='trainer'?t.context.guidance?.at(-1):undefined;const instruction=typeof hint==='string'&&hint?`${decision.instruction}\nThe trainer's next-step guidance is: ${hint}\nApply it when current evidence supports it and the original goal and permissions allow it; otherwise inspect or stop.`:decision.instruction;await this.replanRemaining(instruction,signal);}
   else if(frame&&node&&node.kind!=='verify'&&node.kind!=='return'&&!t.pendingAction){t.repairs++;await this.expand(frame,node,decision.instruction,signal);}
   else return this.requestHelp(`I need help verifying the result: ${error.message}. Describe what you see or what changed.`,'information');
   t.status='running';t.error=null;await this.save('recovery.plan',{strategy:r.strategy});return true;
  }catch(e:any){if(signal.aborted)throw e;if(this.planner.recover&&!['RECOVERY_BUDGET','RECOVERY_REPEAT'].includes(e.code)&&r.calls<20&&r.activeMs<600000&&r.attempts.filter(a=>currentEpisode(a)&&a.fingerprint===failureFingerprint(e.message,node,t.resources)).length<2)return this.investigate(e,frame,node,signal);return this.requestHelp(`I could not complete the next investigation: ${e.message}. You can provide guidance, continue investigating, or save this task for later.`,'continue');}
 }
 private async verifyCanvaPanels(task:Task,frame:Frame){
  const proofs=observedCanvaPanelEffects(task,frame);if(!proofs.length)return;
  const ids=proofs.map(proof=>proof.effectId);task.context.unverified=(task.context.unverified||[]).filter((effect:any)=>!ids.includes(effect.id));task.context.effectEvidence=[...(task.context.effectEvidence||[]),...proofs.map(proof=>({kind:'canva-panel-transition',frameId:frame.id,step:proof.after.step,control:proof.control,before:proof.before,after:proof.after,effectIds:[proof.effectId]}))];await this.save('training.canva-panel.verified',{frameId:frame.id,proofs});
 }
 private async reconcilePending(signal:AbortSignal){
  const t=this.active!,pending=t.pendingAction!,frame:Frame=t.context.pendingFrame||t.frames.find(f=>f.id===pending.frameId)||t.frames.at(-1),node=frame?.procedure.nodes.find(n=>n.id===pending.nodeId);if(!frame||!node||node.kind!=='action')return false;
  let observed:any;let reconciledOutput:any;let contractApplied=false;
  if(pending.reconciliation){const spec=this.tools.catalog().find(s=>s.name===pending.reconciliation!.tool);if(spec?.effect!=='read')throw new Error('Reconciliation must use an observation tool');const r=pending.reconciliation;if(isCaptureObservation(r.tool)){await this.save('action.reconciliation-insufficient',{nodeId:node.id,tool:r.tool,reason:'capture-metadata'});return false;}observed=await this.tools.run(r.tool,r.args,this.context(signal),true);const scope={locals:{observation:observed}};const actual=readRef(scope,r.applied.ref);if(actual!==null&&typeof actual==='object')throw new Error('Reconciliation needs a specific scalar predicate');contractApplied=testPredicate(r.applied,scope);if(contractApplied)reconciledOutput=bind(r.output,scope);else if(r.notApplied&&testPredicate(r.notApplied,scope)){t.pendingAction=null;await this.save('action.not-applied',{nodeId:node.id});return true;}}
  else if(pending.tool==='apps.launch')observed=await this.tools.run('apps.inspect',{target:pending.args.target},this.context(signal),true);
  else if(pending.tool==='files.create')observed=await this.tools.run('files.inspect',{path:pending.args.path,readText:true},this.context(signal),true);
  else if(pending.tool==='browser.select'&&Number.isSafeInteger(pending.args?.tabId)&&typeof (pending.args?.profileId||t.context.resolvedBrowserProfileId)==='string'){try{const page=await this.tools.run('browser.observe',{},this.context(signal),true);observed={profileId:page?.profileId,tabId:page?.tabId,url:page?.url,securityChallenge:page?.securityChallenge};}catch(e){if(signal.aborted)throw e;}}
  const selected=!pending.reconciliation&&pending.tool==='browser.select'&&observed?.securityChallenge!==true&&typeof observed?.url==='string'&&!!observed.url&&observed?.tabId===pending.args?.tabId&&observed?.profileId===(pending.args?.profileId||t.context.resolvedBrowserProfileId)&&typeof observed?.profileId==='string';
  const applied=contractApplied||selected||(pending.tool==='apps.launch'?observed?.matched===true:pending.tool==='files.create'&&observed?.exists&&observed?.text===String(pending.args.text||''));
  if(pending.tool==='files.create'&&observed?.exists===false){t.pendingAction=null;await this.save('action.not-applied',{nodeId:node.id});return true;}
  if(!applied)return false;
  frame.locals[node.output]=reconciledOutput??{...observed,reconciled:true,verified:false};frame.evidence||={};frame.evidence[node.output]={nodeId:node.id,kind:'action'};frame.nodeId=node.next!;
  const effect={id:randomUUID(),frameId:frame.id,nodeId:node.id,tool:node.tool,args:pending.args,step:t.steps,...(selected?{reconciled:true,dispatch:'indeterminate'}:{})};if(selected)t.context.effectEvidence=[...(t.context.effectEvidence||[]),{kind:'tab-selection',frameId:frame.id,step:t.steps,profileId:observed.profileId,tabId:observed.tabId,url:observed.url,effectIds:[effect.id],dispatch:'indeterminate'}];else t.context.unverified=[...(t.context.unverified||[]),effect];t.context.completedEffects=[...(t.context.completedEffects||[]),effect];t.pendingAction=null;await this.save('action.reconciled',{nodeId:node.id,observation:observed,...(selected?{dispatch:'indeterminate',basis:'current-tab'}:{})});return true;
 }
 private async replanRemaining(instruction:string,signal:AbortSignal){
  const t=this.active!;t.context.checkpoint=t.frames.map(f=>({procedure:f.procedure.title,node:f.nodeId,inputs:f.inputs,locals:f.locals,evidence:f.evidence}));
  if(t.pendingAction&&!t.context.pendingFrame)t.context.pendingFrame=structuredClone(t.frames.find(f=>f.id===t.pendingAction!.frameId)||t.frames.at(-1));
  const root=t.frames[0];const contract=root?`Return all original root output ports: ${JSON.stringify(root.procedure.outputs)}.`:'';
  const candidates=await this.candidates(t.request);this.check(signal);
  const proposal=await this.planner.plan(t,candidates,this.tools.catalog(),signal,`${instruction} Rebuild ONLY the remaining continuation from context.checkpoint and completedEffects. ${contract} Keep all original required outcomes. Never repeat completed effects. Any corrected path or identity must flow into ALL remaining dependents. Pending actions may only be inspected; do not dispatch another write while pendingAction is unresolved.`);this.check(signal);
  validateBindings(proposal.procedure.inputs,proposal.inputs);
  const strategy=strategyFingerprint(proposal.procedure.nodes);
  if(t.recovery?.needsDifferentStrategy&&t.context.recoveryStrategies?.includes(strategy))throw Object.assign(new Error('The proposed investigation repeats the same operations without new evidence'),{code:'RECOVERY_REPEAT'});
  t.context.recoveryStrategies=[...(t.context.recoveryStrategies||[]),strategy].slice(-30);
  if(root&&root.procedure.outputs.some(p=>!proposal.procedure.outputs.some(q=>q.name===p.name&&q.type===p.type)))throw new Error('Recovery must preserve required result bindings');
  await this.register(proposal.procedure,t.id);
  if(root){
   const existingIds=new Set(root.procedure.nodes.map(n=>n.id));let returnId='recoveryDone'+t.planRevision;for(let suffix=1;existingIds.has(returnId);suffix++)returnId='recoveryDone'+t.planRevision+'_'+suffix;
   const call:any={id:root.nodeId,label:'Investigate and complete remaining work',kind:'call',procedureId:proposal.procedure.id,version:proposal.procedure.version,args:proposal.inputs,output:'recoveryResult',next:returnId,maxVisits:1};
   const finish:any={id:returnId,label:'Return verified remaining work',kind:'return',values:Object.fromEntries(root.procedure.outputs.map(p=>[p.name,{$ref:'locals.recoveryResult.'+p.name}])),summary:'Required outcomes verified.',maxVisits:1};
   const expanded=[...root.procedure.nodes.map(n=>n.id===root.nodeId?call:n),finish],evidenceNodes=Object.values(root.evidence||{}).map(e=>e.nodeId).filter(id=>existingIds.has(id));
   const nodes=retainContinuationNodes(expanded,[root.procedure.entry,...root.procedure.entryPoints,root.nodeId,...evidenceNodes]);
   const revised=validateGraph({...root.procedure,version:await this.store.call<number>('latestVersion',{id:root.procedure.id})+1,status:'candidate',origin:'repaired',nodes});
   await this.register(revised,t.id);if(nodes.length!==expanded.length)await this.store.call('event',{taskId:t.id,kind:'graph.compacted',data:{procedureId:revised.id,fromVersion:root.procedure.version,toVersion:revised.version,removedNodes:expanded.length-nodes.length,retainedNodes:nodes.length}});root.procedure=revised;root.visits[root.nodeId]=0;t.frames=[root];
   // Outstanding effects remain associated with their original frame and must still be proved.
   for(const e of t.context.unverified||[])e.frameId=root.id;
  }else t.frames=[this.frame(proposal.procedure,proposal.inputs)];
  const rebind=t.context.training?.rebindPending,editing=t.context.training?.canvaEditing;if(rebind&&editing&&!t.pendingAction&&rebind.profileId===editing.profileId&&rebind.tabId===editing.tabId&&rebind.designUrl===editing.designUrl){delete t.context.training.rebindPending;await this.store.call('event',{taskId:t.id,kind:'training.canva-rebind-continuation',data:{profileId:rebind.profileId,tabId:rebind.tabId}});}
  t.planRevision++;t.repairs++;t.context.initial=null; // Continuations depend on checkpoints; do not cache as whole-task entrypoints.
 }
 private launch(work:(signal:AbortSignal)=>Promise<void>){
  const controller=new AbortController();this.controller=controller;
  this.running=(async()=>{try{await this.tools.startTask(this.active!.id,()=>{if(!controller.signal.aborted)void this.pause(this.active!.id,'Paused after physical input.').catch(()=>{});},(prefix,path)=>this.invalidate(prefix,path));await work(controller.signal);}
   catch(e:any){if(!controller.signal.aborted&&this.active){try{if(await this.investigate(e,undefined,undefined,controller.signal))await this.execute(controller.signal);}catch(failure:any){if(!controller.signal.aborted)await this.requestHelp(`The task is saved. I need help resolving: ${failure.message}`,'continue');}}}
   finally{if(this.active?.recovery){this.tickRecovery();this.active.recovery.startedAt=0;await this.save('recovery.checkpoint');}this.retriever.stopIndexing?.();await this.tools.endTask(this.active?.status).catch(()=>{});if(this.controller===controller)this.controller=null;this.running=null;}})();
 }
 private async register(p:Procedure,taskId:string){
  if(fixtureTraining(this.active?.context.training))p.trainingEnvironment='fixture';else if(p.trainingEnvironment==='fixture')throw new Error('Fixture training cannot become live experience');
  if(this.active?.intent?.goal)p.contract={version:CONTRACT_VERSION,goalKey:goalKey(this.active.intent.goal),permittedTools:this.active.intent.goal.permittedTools,resourcesKey:this.resourceKey(),toolsKey:digest(this.tools.catalog())};
  const phase=Date.now();
  const calls=p.nodes.filter(n=>n.kind==='call');const callees=await Promise.all(calls.map(n=>this.store.call<Procedure>('procedure',{id:n.procedureId,version:n.version})));for(const child of callees)if(child&&child.status!=='verified'&&!(p.origin==='fixture'&&child.origin==='fixture')&&!(this.active?.context.registeredGraphs||[]).includes(`${child.id}@${child.version}`))throw new Error('An unverified procedure from another task cannot be called');validateGraph(p,(id,version)=>callees.find(x=>x?.id===id&&x.version===version));await this.store.call('saveProcedure',{procedure:p,taskId});if(this.active?.id===taskId)this.active.context.registeredGraphs=[...new Set([...(this.active.context.registeredGraphs||[]),`${p.id}@${p.version}`])];
  // Legacy fixture retrievers index inline; production records a durable pending index.
  if(!this.retriever.startIndexing)await this.retriever.index(p);
  await this.timing(taskId,'register',phase);
 }
 private scope(frame:Frame){return {evidence:frame.evidence||{},memory:this.active!.context.memoryValues||{},inputs:frame.inputs,locals:frame.locals,context:this.active!.context};}
 private context(signal:AbortSignal):ToolContext{return {taskId:this.active!.id,signal,source:'agent',facts:{context:this.active!.context,pendingAction:this.active!.pendingAction},userAnswers:this.active!.context.userAnswers||{},request:this.active!.request,runId:this.active!.context.training?.runId,lessonId:this.active!.context.training?.lessonId};}
 private references(value:any):string[]{
  if(!value||typeof value!=='object')return [];if(Array.isArray(value))return value.flatMap(v=>this.references(v));
  return Object.entries(value).flatMap(([k,v])=>((k==='$ref'||k==='ref')&&typeof v==='string'&&v.startsWith('locals.'))?[v.split('.')[1]]:this.references(v));
 }
 private observedStep(frame:Frame,value:any){const steps=this.references(value).map(key=>frame.evidence?.[key]?.baseline?undefined:frame.evidence?.[key]?.observedStep).filter((x):x is number=>x!==undefined);return steps.length?Math.min(...steps):undefined;}
 private reasoningContext(frame:Frame,value:any){return {data:bind(value,this.scope(frame)),observations:Object.fromEntries(Object.entries(frame.locals).filter(([key])=>{const e=frame.evidence?.[key];return e?.kind==='observe'&&!e.stale&&!e.baseline;})),goal:this.active!.intent?.goal,resources:this.active!.resources,...(this.active!.context.training?.canvaEditing?.reference?{trainingReference:this.active!.context.training.canvaEditing.reference}:{})};}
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
   else if(source.kind==='reason'){const result=await this.planner.reason(source.instruction,this.reasoningContext(frame,source.context),signal,this.active!.id,source.outputSchema||(source.outputType==='any'?{}:{type:source.outputType}));if(!accepts(source.outputType,result))throw new Error('Refreshed reasoning result has the wrong type');frame.locals[key]=result;}
   this.check(signal);evidence.observedStep=source.kind==='observe'?this.active!.steps:this.observedStep(frame,source);evidence.stale=false;evidence.baseline=false;seen.delete(key);await this.save('observation.refreshed',{nodeId:source.id,output:key});
  }
 }
 /** Stop the bounded practice as soon as its single write is journaled. The
  * trainer must review fresh evidence; URL checks cannot prove the stroke. */
 private async checkpointPracticeStroke(task:Task){
  if(task.context.training?.failedAssessment||task.context.training?.reassessing||!task.frames.length)return false;
  const effects=deferredStrokeEffects(task),outcomes=task.intent?.goal?.outcomes||[],unmet=outcomes.filter(o=>!(task.outcomes||[]).some(e=>e.outcomeId===o.id));
  if(!effects||!unmet.length||unmet.some(o=>!needsIndependentStrokeReview(task,o)))return false;
  const capture=task.context.training.canvaCapture,stroke=(task.context.completedEffects||[]).find((e:any)=>effects.includes(e.id));if(capture&&stroke?.args?.captureId===capture.captureId)task.context.training.practiceActionCapture={...capture};
  task.context.training.deferredVisualEffects=effects;task.context.training.deferredVisualOutcomes=unmet.map(o=>o.id);
  task.context.completedGraphs=[...(task.context.completedGraphs||[]),...[...task.frames].reverse()].slice(-80);task.frames=[];task.result={values:{},summary:'Execution finished; independent visual assessment is pending.'};task.question=null;task.error=null;task.status='evaluating';task.context.training.evaluatingAt=new Date().toISOString();
  await this.save('training.evaluating',{runId:task.context.training.runId,lessonId:task.context.training.lessonId,reason:'bounded-practice-stroke',effectIds:effects});this.emit('question',null);this.emit('reply','The task has finished; independent training assessment is pending.');return true;
 }
 private async execute(signal:AbortSignal){
  const task=this.active!,started=Date.now(),recoveryAtStart=task.recovery?.activeMs||0;
  try{
  if(this.planner.route&&!task.intent&&task.frames[0]?.procedure.origin!=='fixture'){
   const intent=await this.planner.route(task.request,{savedTask:true},this.tools.catalog(),signal);this.check(signal);
   if(!intent.goal){await this.requestHelp('This older task has no executable objective. Please state the task you want to perform; the saved history is retained.');return;}
   task.intent=intent;task.resources=[];task.outcomes=[];if(!await this.prepareResources(signal))return;
   await this.replanRemaining('Validate this older saved task against current contracts. Preserve completed work and reconcile uncertain effects. Do not reuse unvalidated old procedures.',signal);
  }
  while(task.frames.length){
   if(await this.checkpointPracticeStroke(task))return;
   this.check(signal);if(++task.steps>(task.context.executionLimit||500)){const current=task.frames.at(-1);task.context.executionLimitCheckpoint=current?{frameId:current.id,nodeId:current.nodeId}:null;await this.requestHelp('The task reached its execution limit. Its completed work is saved. Continue investigating or save it for later.','continue');return;}
   const frame=task.frames[task.frames.length-1],node=frame.procedure.nodes.find(n=>n.id===frame.nodeId);if(!node)throw new Error('Current node is missing');frame.id||=randomUUID();const nodeStarted=performance.now(),span={frameId:frame.id,nodeId:node.id,procedureId:frame.procedure.id,procedureVersion:frame.procedure.version};
   const count=(frame.visits[node.id]||0)+1;frame.visits[node.id]=count;
   await this.save('node.started',{...span,kind:node.kind,label:node.label});
   try{
    if(count>node.maxVisits)throw new Error(`Visit limit reached: ${node.label}`);
    if(task.recovery){this.tickRecovery();if(task.recovery.activeMs>=600000){await this.requestHelp('The investigation time limit was reached. Continue with the saved evidence or provide help.','continue');return;}}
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
     const p=await this.store.call<Procedure>('procedure',{id:node.procedureId,version:node.version});if(!p)throw new Error('Pinned procedure is unavailable');if(p.status!=='verified'&&!(frame.procedure.origin==='fixture'&&p.origin==='fixture')&&!(task.context.registeredGraphs||[]).includes(`${p.id}@${p.version}`))throw new Error('An unverified procedure from another task cannot be called');if(!await this.compatible(p))throw new Error('Pinned procedure is incompatible with the current goal or tool contracts');if(task.frames.length>=16||task.frames.some(f=>f.procedure.id===p.id))throw new Error('Recursive/deep procedure call blocked');const inputs=bind(node.args,scope);validateBindings(p.inputs,inputs);if(p.contract?.scope==='local'&&!localBindingsAuthorized(p,inputs,task.context.originalMessage||task.request))throw Object.assign(new Error('A reused procedure URL was not explicitly requested.'),{notDispatched:true});for(const condition of p.contract?.scope==='local'?p.contract.preconditions||[]:[])if(!testPredicate(condition,{inputs}))throw new Error('Local procedure input precondition failed');const child=this.frame(p,inputs,node.entry||p.entry);child.callerOutput=node.output;child.callerNext=node.next;child.callerResultPath=node.resultPath;task.frames.push(child);
    }
    else if(node.kind==='learn'){await this.expand(frame,node,node.instruction,signal);}
    else if(node.kind==='reason'){const value=await this.planner.reason(node.instruction,{...this.reasoningContext(frame,node.context),memory:await this.store.call('memoryFind',{query:task.request+' '+node.instruction,taskId:task.id,limit:40})},signal,task.id,node.outputSchema||(node.outputType==='any'?{}:{type:node.outputType}));this.check(signal);if(!accepts(node.outputType,value))throw new Error('Reasoning result has the wrong type');frame.locals[node.output]=value;frame.evidence[node.output]={nodeId:node.id,kind:'reason',observedStep:this.observedStep(frame,node.context)};frame.nodeId=node.next!;}
    else if(node.kind==='verify'){
     if(task.intent?.goal){const evidence=verifyOutcome(task,frame,node,scope);if(evidence.matchedGoal)task.outcomes=[...(task.outcomes||[]).filter(e=>e.outcomeId!==evidence.outcomeId),evidence];else task.context.effectEvidence=[...(task.context.effectEvidence||[]),evidence];task.context.unverified=(task.context.unverified||[]).filter((e:any)=>!evidence.effectIds.includes(e.id));frame.nodeId=node.next!;}else{
     if(!node.condition.ref.startsWith('locals.'))throw new Error('Verify must use an observed result');
     const observed=this.observedStep(frame,{$ref:node.condition.ref}),indeterminate=(task.context.unverified||[]).filter((effect:any)=>effect?.tool==='browser.pointer'&&effect?.dispatch==='indeterminate'),outstanding=(task.context.unverified||[]).filter((effect:any)=>!indeterminate.includes(effect));
     if(outstanding.length&&(observed===undefined||outstanding.some((effect:any)=>typeof effect==='string'||effect.step>observed)))throw new Error('Verification needs an independent observation taken after the dispatched effects');
     const proof=frame.evidence[node.condition.ref.split('.')[1]];
     if(outstanding.some((effect:any)=>typeof effect==='object'&&effect.tool?.startsWith('browser.'))&&proof?.kind!=='observe')throw new Error('Verify browser effects directly against a fresh page or tab observation, not a model interpretation.');
     const source=frame.procedure.nodes.find(n=>n.id===proof?.nodeId);
     if(source?.kind==='observe'&&source.tool==='browser.tabs'&&frame.locals[source.output]?.complete===false)throw new Error('A disconnected browser cannot establish its tab state');
     if(outstanding.some((effect:any)=>typeof effect==='object'&&effect.tool==='browser.mediaControl')&&(source?.kind!=='observe'||source.tool!=='browser.media'))throw new Error('Media control requires fresh playback evidence');
     if(outstanding.some((effect:any)=>typeof effect==='object'&&['browser.act','browser.run','browser.pointer'].includes(effect.tool))&&(source?.kind!=='observe'||!['browser.observe','browser.element','browser.controlState','browser.selection','browser.selectionDelta','browser.media'].includes(source.tool)))throw new Error('Verify page actions against the current page, not just its tab.');
     if(source?.kind==='observe'&&source.tool==='browser.controlState'&&outstanding.some((effect:any)=>{if(effect?.tool!=='browser.act')return true;const a=bind(source.args,scope);return effect.args?.action!=='click'||a.role!==effect.args?.role||a.name!==effect.args?.name||node.condition.ref!==`locals.${source.output}.pressed`||node.condition.op!=='equals'||node.condition.value!==true||frame.locals[source.output]?.pressed!==true;}))throw new Error('A control-state check can verify only selecting that same pressed control.');
     if(outstanding.some((effect:any)=>effect?.tool==='browser.pointer'&&effect.args?.action==='moveSelection'&&(source?.kind!=='observe'||!selectionMoveVerification(effect,task,frame,node,source))))throw new Error('A selected-object move needs a fresh comparison against its pre-move bounds and requested displacement.');
     if(!testPredicate(node.condition,scope))throw new Error(node.message||'Expected effect was not verified');task.context.unverified=indeterminate;frame.nodeId=node.next!;}
    }
    else if(node.kind==='return'){
     await this.verifyCanvaPanels(task,frame);
     if(frame.procedure.contract?.scope==='local'){const checks=frame.procedure.contract.postconditions||[];await this.refresh(frame,checks.map(c=>({$ref:c.ref})),signal);for(const condition of checks){const proof=frame.evidence?.[condition.ref.split('.')[1]];if(!proof||proof.kind!=='observe'||proof.stale||proof.baseline||!testPredicate(condition,this.scope(frame)))throw new Error('Local procedure postcondition is not supported by fresh evidence');}}
     const values=bind(node.values,scope);validateBindings(frame.procedure.outputs,values);
     if(task.context.unverified?.some((effect:any)=>typeof effect==='string'||effect.frameId===frame.id||task.frames.length===1)){const deferred=task.frames.length===1?(deferredLogoEffects(task)||deferredStrokeEffects(task)):null;if(!deferred)throw new Error('Dispatched effects need an independent observation and verification before completion');task.context.training.deferredVisualEffects=deferred;}
     if(task.frames.length===1){if(task.pendingAction)throw new Error('An uncertain action remains unresolved');const deferred:string[]=[];for(const outcome of task.intent?.goal?.outcomes||[])if(!task.outcomes?.some(e=>e.outcomeId===outcome.id)){if(needsIndependentLogoReview(task,outcome)||needsIndependentStrokeReview(task,outcome))deferred.push(outcome.id);else throw new Error('Required outcome has not been verified: '+outcome.description);}if(deferred.length)task.context.training.deferredVisualOutcomes=deferred;}
     task.context.completedGraphs=[...(task.context.completedGraphs||[]),frame].slice(-80);task.frames.pop();
     if(task.frames.length){const parent=task.frames[task.frames.length-1];parent.evidence||={};parent.evidence[frame.callerOutput!]={nodeId:parent.nodeId,kind:'call',observedStep:this.observedStep(frame,node.values)};parent.locals[frame.callerOutput!]=frame.callerResultPath?readRef(values,frame.callerResultPath):values;parent.nodeId=frame.callerNext!;}
     else{const summary=task.context.training?.deferredVisualOutcomes?.length?'Execution finished; independent visual assessment is pending.':task.intent?.goal?'Verified: '+task.outcomes!.map(e=>e.description).join('; '):node.summary;task.result={values,summary};task.question=null;task.pendingAction=null;task.error=null;
      if(task.context.training){task.status='evaluating';task.context.training.evaluatingAt=new Date().toISOString();await this.save('training.evaluating',{...span,runId:task.context.training.runId,lessonId:task.context.training.lessonId});this.emit('question',null);this.emit('reply','The task has finished; independent training assessment is pending.');return;}
      for(const completed of task.context.completedGraphs)await this.store.call('promote',{id:completed.procedure.id,version:completed.procedure.version,taskId:task.id});task.status='completed';const initial=task.context.initial;if(initial)await this.store.call('saveBinding',{request:task.context.requestKey||requestKey(task.request,{}),...initial});if(task.recovery)await this.save('recovery.succeeded',{assisted:!!task.context.humanAssistance?.length,attempts:task.recovery.attempts.length});await this.save('task.completed',task.result);this.emit('question',null);this.emit('reply',task.result.summary||'Completed and verified.');return;}
    }
    else{
     if(node.kind==='action'&&node.tool==='browser.select'&&!task.pendingAction){const grounded=groundBoundTrainingCanvaProfile(frame.procedure,frame.inputs,task,node.id);if(grounded){this.check(signal);await this.save('action.binding-grounded',{...span,...grounded,reason:'authorized-training-editor-profile'});}}
     if(node.kind==='action')for(const condition of node.preconditions)if(!testPredicate(condition,scope))throw new Error('Action prerequisite is stale or missing');
     const args=bind(node.args,scope);
     const spec=this.tools.catalog().find(s=>s.name===node.tool);
     if(task.intent?.goal&&!permits(task.intent.goal.permittedTools,node.tool)&&!(task.recovery&&spec?.effect==='read'))throw Object.assign(new Error('Operation exceeds the requested scope: '+node.tool),{notDispatched:true});
     if(node.kind==='action'){
      if(task.pendingAction)throw new Error('Inspect the uncertain action before dispatching another effect');
      if((task.recovery||task.context.training?.reassessing)&&(task.context.completedEffects||[]).some((e:any)=>e.tool===node.tool&&digest(e.args)===digest(args))){
       let changed=false;try{changed=await repeatedBrowserActionChanged(node.tool,args,(role,name)=>this.tools.run('browser.element',{role,name},this.context(signal),true),async element=>{if(args.action==='press')return repeatedTabAfterFreshFill(args,task.context.completedEffects||[],frame,element);const steps=(task.context.completedEffects||[]).filter((e:any)=>e.tool===node.tool&&digest(e.args)===digest(args)&&Number.isFinite(e.step)).map((e:any)=>e.step);if(!steps.length)return false;const afterStep=Math.max(...steps),frames=[...(task.context.completedGraphs||[]),...task.frames],previous=frames.flatMap((f:Frame)=>Object.entries(f.locals||{}).flatMap(([key,value]:[string,any])=>value&&typeof value==='object'&&typeof value.snapshot==='string'&&f.evidence?.[key]?.kind==='observe'&&Number.isFinite(f.evidence[key].observedStep)?[{...value,step:f.evidence[key].observedStep}]:[])),current=await this.tools.run('browser.observe',{},this.context(signal),true),editing=task.context.training?.canvaEditing;if(args.role==='button'&&task.context.training?.environment==='live'&&editing){if(args.name==='Draw'){const select=await this.tools.run('browser.controlState',{role:'button',name:'Select'},this.context(signal),true);if(observedCanvaDrawPanelClosed(element,previous,current,afterStep,select,editing))return true;}if(args.name==='Settings'){const settings=await this.tools.run('browser.controlState',{role:'button',name:'Settings'},this.context(signal),true);if(observedCanvaSettingsPanelClosed(element,previous,current,afterStep,settings,editing))return true;}}return args.role==='button'?observedButtonPanelClosed(args.name,element,previous,current,afterStep,editing?.rebind):observedTabBecameInactive(args.name,element,previous,current,afterStep);});}catch(e){if(signal.aborted)throw e;}
       if(!changed)throw Object.assign(new Error('This effect already completed; reuse its result and inspect its outcome'),{notDispatched:true});
       await this.save('recovery.changed-target',{...span,tool:node.tool});
      }
      if(node.tool==='apps.launch'&&task.resources?.some(r=>r.kind==='application')&&!task.resources.some(r=>r.kind==='application'&&r.value.target===args.target))throw Object.assign(new Error('Launch target does not match the selected application identity'),{notDispatched:true});
      // A learned child sometimes repeats its parent's exact navigation. Reuse
      // only that same ancestor node after independently checking the current tab.
      if(node.tool==='browser.open'&&task.frames.length>1&&(!task.intent?.goal||permits(task.intent.goal.permittedTools,'browser.observe'))){
       const ancestors=task.frames.slice(0,-1),prior=(task.context.completedEffects||[]).find((e:any)=>e.tool===node.tool&&e.nodeId===node.id&&digest(e.args)===digest(args)&&ancestors.some(f=>f.id===e.frameId));
       if(prior){let observation:any;try{observation=await this.tools.run('browser.observe',{},this.context(signal),true);}catch(e){if(signal.aborted)throw e;}
        if(sameObservedUrl(args.url,observation)){const ancestor=ancestors.find(f=>f.id===prior.frameId)!,producer=ancestor.procedure.nodes.find(n=>n.id===prior.nodeId&&n.kind==='action');const previous=producer?.kind==='action'?ancestor.locals[producer.output]:null;frame.locals[node.output]={...(previous&&typeof previous==='object'?previous:{}),url:observation.url,reused:true};frame.evidence[node.output]={nodeId:node.id,kind:'action'};frame.nodeId=node.next!;task.context.completedEffects=[...(task.context.completedEffects||[]),{id:randomUUID(),nodeId:node.id,frameId:frame.id,step:task.steps,tool:node.tool,args,reused:true,reusedFrom:prior.id}];await this.save('action.reused',{...span,tool:node.tool,reusedFrom:prior.id,observedUrl:observation.url});await this.save('node.completed',{...span,latencyMs:Math.round(performance.now()-nodeStarted)});continue;}
       }
      }
     }
     if(node.kind==='action'){this.historical(frame,node.args);delete task.context.pendingFrame;task.pendingAction={nodeId:node.id,frameId:frame.id,tool:node.tool,args,at:new Date().toISOString(),...(node.reconciliation?{reconciliation:{...node.reconciliation,args:bind(node.reconciliation.args,scope)}}:{})};await this.save('action.dispatched',task.pendingAction);}
     const actionStarted=Date.now(),invoke=()=>this.tools.run(node.tool,args,{taskId:task.id,signal,source:'agent',facts:{...scope,pendingAction:task.pendingAction},userAnswers:task.context.userAnswers||{},request:task.request,...span,runId:task.context.training?.runId,lessonId:task.context.training?.lessonId},node.kind==='observe');let value:any;
     try{value=await invoke();}catch(original:any){
      const goal=task.intent?.goal,requestedRole=String(args.role||''),explicitRole=['textbox','spinbutton','searchbox'].includes(requestedRole)&&new RegExp('\\b'+requestedRole+'\\b','i').test(task.context.originalMessage||task.request),allowed=!goal||permits(goal.permittedTools,'browser.observe')&&permits(goal.permittedTools,'browser.element');
      if(node.kind!=='action'||node.tool!=='browser.act'||args.action!=='fill'||!original.notDispatched||!/^MUON_TARGET_MISSING/.test(original.message||'')||explicitRole||!allowed)throw original;
      let candidate:string|null=null;try{const page=await this.tools.run('browser.observe',{},this.context(signal),true),editing=task.context.training?.canvaEditing,frames=[...task.frames,...(task.context.completedGraphs||[])],bound=editing&&page.profileId===editing.profileId&&page.tabId===editing.tabId&&page.url===editing.designUrl||frames.some((f:Frame)=>Object.entries(f.locals||{}).some(([key,v]:[string,any])=>f.evidence?.[key]?.kind==='observe'&&v?.url===page.url&&Number.isSafeInteger(page.tabId)&&v.tabId===page.tabId&&typeof page.profileId==='string'&&v.profileId===page.profileId));candidate=bound?alternativeEditableRole(args,page):null;if(candidate){const target=await this.tools.run('browser.element',{role:candidate,name:args.name},this.context(signal),true);if(target?.disabled!==false||target.url!==page.url)candidate=null;}}catch(e){if(signal.aborted)throw e;throw original;}
      if(!candidate)throw original;const rebound={...args,role:candidate};if((task.context.completedEffects||[]).some((e:any)=>e.tool===node.tool&&digest(e.args)===digest(rebound))&&!await repeatedBrowserActionChanged(node.tool,rebound,(role,name)=>this.tools.run('browser.element',{role,name},this.context(signal),true)))throw original;
      this.check(signal);args.role=candidate;task.pendingAction!.args=args;delete task.pendingAction!.reconciliation;await this.save('action.rebound',{...span,tool:node.tool,fromRole:requestedRole,toRole:candidate,reason:'unique-current-editable-control'});value=await invoke();
     }this.check(signal);
     if(task.timings.firstUsefulActionMs===undefined&&node.kind==='action'&&!['browser.connect','browser.select','windows.focus'].includes(node.tool)){task.timings.firstUsefulActionMs=actionStarted-Date.parse(task.createdAt)+(task.timings.routingMs||0);await this.save('timing.first-useful-action',{...span,tool:node.tool,startedAt:new Date(actionStarted).toISOString(),latencyMs:task.timings.firstUsefulActionMs});}
     frame.locals[node.output]=value;if(node.kind==='action')task.pendingAction=null;frame.nodeId=node.next!;
     frame.evidence[node.output]={nodeId:node.id,kind:node.kind,...(node.kind==='observe'?{observedStep:task.steps}:{})};
     if(node.kind==='observe'&&node.tool==='browser.observe'&&value?.securityChallenge===true){frame.nodeId=node.id;frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);if(task.context.training){task.status='blocked';task.error='The website requires a security verification. The lesson is saved until access is available.';await this.save('browser.challenge',{...span});this.emit('status',{taskId:task.id,text:task.status});return;}await this.requestHelp('The website requires a security verification. Complete it in the browser, then choose Done so I can inspect the page again.','manual_action');return;}
     if(node.kind==='observe'&&node.tool==='browser.observe'){
      const ids=observedNavigationEffects(task,frame.id,task.steps,value);if(ids.length){task.context.unverified=(task.context.unverified||[]).filter((e:any)=>!ids.includes(e.id));task.context.effectEvidence=[...(task.context.effectEvidence||[]),{kind:'navigation',frameId:frame.id,observationNode:node.id,step:task.steps,url:value.url,effectIds:ids}];await this.save('navigation.verified',{...span,url:value.url,effectIds:ids});}
      const selections=observedTabSelectionEffects(task,frame.id,task.steps,value);if(selections.length){task.context.unverified=(task.context.unverified||[]).filter((e:any)=>!selections.includes(e.id));task.context.effectEvidence=[...(task.context.effectEvidence||[]),{kind:'tab-selection',frameId:frame.id,observationNode:node.id,step:task.steps,profileId:value.profileId,tabId:value.tabId,effectIds:selections}];await this.save('browser.selection.verified',{...span,profileId:value.profileId,tabId:value.tabId,effectIds:selections});}
      await this.verifyCanvaPanels(task,frame);
      if(task.context.training?.canvaCreation&&(task.context.unverified||[]).some((e:any)=>e.tool==='browser.act'&&e.args?.name==='Whiteboard Create new (opens in a new tab or window)')){
       const tabs=await this.tools.run('browser.tabs',{},this.context(signal),true),created=observedCanvaCreationEffects(task,task.steps,value,tabs);
       if(created.length){task.context.unverified=(task.context.unverified||[]).filter((e:any)=>!created.includes(e.id));task.context.effectEvidence=[...(task.context.effectEvidence||[]),{kind:'new-editor',frameId:frame.id,observationNode:node.id,step:task.steps,url:value.url,effectIds:created}];await this.save('training.canva-creation.verified',{...span,tabId:value.tabId,effectIds:created});}
      }
     }
     if(node.kind==='action'){const preflight=task.context.training?.panelPreflight,postflight=task.context.training?.panelPostflight,matching=preflight&&node.tool==='browser.act'&&args.action==='click'&&args.role==='button'&&preflight.frameId===frame.id&&preflight.nodeId===node.id&&preflight.control===args.name;const effect={id:randomUUID(),nodeId:node.id,frameId:frame.id,step:task.steps,tool:node.tool,args,...(matching?{panelPreflight:preflight,...(postflight?{panelPostflight:postflight}:{})}:{})};if(task.context.training){delete task.context.training.panelPreflight;delete task.context.training.panelPostflight;}task.context.completedEffects=[...(task.context.completedEffects||[]),effect];if(value?.verified!==true)task.context.unverified=[...(task.context.unverified||[]),effect];if(matching&&postflight)await this.verifyCanvaPanels(task,frame);}
    }
    await this.save('node.completed',{...span,latencyMs:Math.round(performance.now()-nodeStarted)});
   }catch(e:any){
    if(signal.aborted)throw e;
    task.error=String(e.message||e);if(node.kind==='action'&&task.context.training?.panelPreflight?.nodeId===node.id)delete task.context.training.panelPreflight;await this.save('node.failed',{...span,latencyMs:Math.round(performance.now()-nodeStarted),message:task.error});if(e.notDispatched&&node.kind==='action'&&task.pendingAction?.nodeId===node.id)task.pendingAction=null;
    if(e.code==='TRAINING_REVIEW_REQUIRED'&&e.notDispatched&&task.context.training){task.status='blocked';await this.save('training.review-required',{...span,reason:task.error});this.emit('status',{taskId:task.id,text:task.status});return;}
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
     task.context.browserSetupChoice={origin:e.origin,channel:e.channel,profile:e.profile};task.status='waiting';frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('browser.setup.required',{nodeId:node.id,origin:e.origin,channel:e.channel});await this.requestHelp(task.error,'manual_action');return;
    }
    if(e.code==='BROWSER_PROFILE_OFFLINE'&&e.notDispatched){task.status='waiting';frame.visits[node.id]=Math.max(0,(frame.visits[node.id]||1)-1);await this.save('browser.profile.offline',{nodeId:node.id,error:task.error});await this.requestHelp(task.error,'manual_action');return;}
    if(!await this.investigate(e,frame,node,signal))return;
   }
  }
  }finally{if(task.recovery?.startedAt)this.tickRecovery();task.timings.executionMs=(task.timings.executionMs||0)+Math.max(0,Date.now()-started-((task.recovery?.activeMs||0)-recoveryAtStart));task.timings.recoveryMs=task.recovery?.activeMs||0;await this.save('timing.execution',{executionMs:task.timings.executionMs,recoveryMs:task.timings.recoveryMs});}
 }
 private async expand(frame:Frame,node:GraphNode,instruction:string,signal:AbortSignal){
  if(node.kind==='return')throw new Error('Cannot complete: return bindings or effect verification are incomplete');
  if(node.kind==='learn')instruction='Expand only this missing step using the current frames and observations. Earlier actions have already happened; do not reopen the site or repeat completed writes. '+instruction;
  const restoreOutput=node.kind!=='learn'&&'output' in node;
  if(restoreOutput)instruction+=' Return a declared output port named replacement whose value has exactly the shape that the failed node would have written to locals.'+node.output+'. Do not wrap that value in another result object.';
  if(node.kind==='branch')instruction+=' Return a declared boolean output decision: true to use the original next edge, false to use otherwise. Resolve the condition from current evidence.';
  const task=this.active!,candidates=await this.candidates(instruction+' '+task.request);this.check(signal);
  const proposal=await this.planner.plan(task,candidates,this.tools.catalog(),signal,instruction);this.check(signal);validateBindings(proposal.procedure.inputs,proposal.inputs);await this.register(proposal.procedure,task.id);this.check(signal);
  if(restoreOutput&&!proposal.procedure.outputs.some(p=>p.name==='replacement'))throw new Error('Repair did not preserve the required output contract');
  if(node.kind==='branch'&&!proposal.procedure.outputs.some(p=>p.name==='decision'&&p.type==='boolean'))throw new Error('Repair did not preserve the branch decision');
  // The replaced node becomes a version-pinned call in a NEW task-local graph revision.
  const original=frame.procedure;const branchId='repair_'+randomUUID().replace(/-/g,'').slice(0,12);
  // A learn node writes the named value itself. If the learned procedure has
  // exactly that single named output, do not wrap it a second time in locals.
  const learnPath=node.kind==='learn'&&proposal.procedure.outputs.length===1&&proposal.procedure.outputs[0].name===node.output?node.output:undefined;
  const replacement:any={id:node.id,label:node.label,kind:'call',procedureId:proposal.procedure.id,version:proposal.procedure.version,args:this.gapInputs(frame,proposal.inputs),output:'output' in node?node.output:'repairResult',next:node.kind==='branch'?branchId:node.next,maxVisits:Math.max(node.maxVisits,2),...(restoreOutput?{resultPath:'replacement'}:learnPath?{resultPath:learnPath}:{})};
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
 async answer(taskId:string,questionId:string,value:any,source:'user'|'trainer'='user'){
  if(!this.active||this.active.id!==taskId||this.active.status!=='waiting'||this.active.question?.id!==questionId)throw new Error('That question is no longer active');
  if(this.reservation)throw new Error('A task transition is still in progress');this.reservation=true;const epoch=this.epoch;let finish!:()=>void;this.creation=new Promise<void>(resolve=>finish=resolve);
  try{
  if(this.running)await this.running;if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');const t=this.active;if(!t||t.id!==taskId||t.status!=='waiting'||t.question?.id!==questionId)throw new Error('That question is no longer active');
  validateQuestionAnswer(t.question,value);
  if(t.question.kind==='resource'||t.question.kind==='recovery'){
   const question=t.question,limitCheckpoint=t.context.executionLimitCheckpoint,current=t.frames.at(-1),resumeCheckpoint=question.kind==='recovery'&&question.purpose==='continue'&&value==='continue'&&!!limitCheckpoint&&!!current&&!t.pendingAction&&current.id===limitCheckpoint.frameId&&current.nodeId===limitCheckpoint.nodeId,previousResources=this.resourceKey();delete t.context.executionLimitCheckpoint;t.question=null;this.emit('question',null);
   if(value==='defer'){t.status='paused';await this.save('task.deferred');return t;}
   if(question.kind==='resource'){
    const resource=t.context.resourceQuestion;if(!resource)throw new Error('Resource question is no longer active');
    if(typeof value==='string'&&resource.kind==='folder'){t.context.resourceSelections={...t.context.resourceSelections,[resource.id]:{path:value,manual:true,source}};}
    else t.context.resourceSelections={...t.context.resourceSelections,[resource.id]:{...value,remember:source==='user',source}};
    delete t.context.resourceQuestion;
   }else{
    t.context.humanAssistance=[...(t.context.humanAssistance||[]),{question:question.question,purpose:question.purpose,value,source}];
    if(t.recovery){t.recovery.calls=0;t.recovery.activeMs=0;t.recovery.startedAt=Date.now();t.recovery.episode++;delete t.recovery.awaiting;}
    t.context.executionLimit=Math.max(t.context.executionLimit||500,t.steps+500);for(const frame of t.frames)frame.visits[frame.nodeId]=0;
   }
   t.status='investigating';this.invalidate();await this.save('assistance.received',{questionId,purpose:question.purpose});
   this.launch(async signal=>{
    if(!await this.prepareResources(signal))return;
    if(question.kind==='recovery'){
     if(question.purpose==='demonstration'&&t.recovery?.surface){const observation=await this.tools.run('screen.capture',{handle:t.recovery.surface},this.context(signal),true);t.context.demonstration={surface:t.recovery.surface,observation};}
     if(question.purpose==='manual_action'){const frame=t.frames.at(-1),node=frame?.procedure.nodes.find(n=>n.id===frame.nodeId);if(frame&&node)await this.refresh(frame,node.kind==='verify'?{$ref:node.condition.ref}:node,signal);}
     if(t.pendingAction&&!await this.reconcilePending(signal)){await this.requestHelp('The action is still uncertain after inspection. Please describe its actual result and the affected resource.');return;}
     if(resumeCheckpoint){if(previousResources!==this.resourceKey())await this.replanRemaining('A resource changed while the task was paused. Rebuild the remaining continuation from the saved checkpoint without replaying completed work.',signal);await this.save('recovery.execution-limit-resumed',{frameId:current!.id,nodeId:current!.nodeId});}
     else if(this.planner.recover&&!await this.investigate(new Error('Continue using the human assistance and fresh observations'),t.frames.at(-1),undefined,signal))return;
    }else if(t.frames.length){await this.replanRemaining('The resource choice has been resolved. Replace dependent paths and identities in the remaining steps; retain completed effects.',signal);}else if(!t.frames.length){const proposal=await this.planner.plan(t,await this.candidates(t.request),this.tools.catalog(),signal);this.check(signal);await this.register(proposal.procedure,t.id);validateBindings(proposal.procedure.inputs,proposal.inputs);t.frames=[this.frame(proposal.procedure,proposal.inputs)];t.context.initial={procedureId:proposal.procedure.id,version:proposal.procedure.version,inputs:proposal.inputs};}
    t.status='running';await this.execute(signal);
   });return t;
  }
  const f=t.frames[t.frames.length-1],n=f.procedure.nodes.find(x=>x.id===f.nodeId);
  if(t.question.kind==='browser-debug'){
   const choice=t.context.browserDebugQuestion;if(!choice||choice.nodeId!==f.nodeId||!['continue','desktop'].includes(value))throw new Error('That browser choice is no longer active.');
   t.context.browserDebugDecision={profileId:choice.profileId,action:value};delete t.context.browserDebugQuestion;t.question=null;t.status='running';await this.save('question.answered',{nodeId:f.nodeId,kind:'browser-debug'});this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }
  if(t.question.kind==='memory'){
   if(t.context.inputBinding){const memoryRecord={...t.context.inputBinding,value,source:source==='user'?'user':'inferred',taskId:t.id,evidence:{questionId,nodeId:f.nodeId,source},replaceCurrent:true};delete t.context.inputBinding;t.question=null;t.status='running';await this.save('question.answered',{questionId,source},memoryRecord);this.emit('question',null);this.launch(signal=>this.execute(signal));return t;}
   const requirement=t.context.memoryRequirement;
   const found=await this.store.call('memoryFind',{entityId:requirement.entityId,taskId:t.id});
   const entity=found.entities.find((e:any)=>e.id===requirement.entityId);if(!entity)throw new Error('Resolve the memory entity before asking for its value');
   const memoryRecord={entity,predicate:requirement.predicate,value,source:source==='user'?'user':'inferred',taskId:t.id,evidence:{questionId,nodeId:f.nodeId,source},replaceCurrent:true};
   delete t.context.memoryRequirement;t.question=null;t.status='running';await this.save('question.answered',{questionId,source},memoryRecord);this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }
  if(t.question.kind==='browser-profile'){
   const choice=t.context.browserChoice;if(!choice||choice.nodeId!==f.nodeId||typeof value!=='string')throw new Error('That browser choice is no longer active.');
   if(value.startsWith('setup:')){
    const match=value.match(/^setup:(chrome|msedge):(.+)$/);if(!match)throw new Error('That browser profile choice is invalid.');const profile=decodeURIComponent(match[2]);
    t.context.browserSetupChoice={origin:choice.origin,channel:match[1],profile};delete t.context.browserChoice;delete t.context.browserSelection;t.question=null;t.status='blocked';t.error='Pair the Muon extension in the chosen profile and identify it in Diagnostics, then resume this task.';await this.save('browser.setup.required',{nodeId:n?.id,origin:choice.origin,channel:match[1]});await this.requestHelp(t.error,'manual_action');return t;
   }
   if(source==='user'&&choice.remember!==false){if(!this.tools.confirmBrowserProfile)throw new Error('Browser profile selection is unavailable.');await this.tools.confirmBrowserProfile(choice.origin,value);}if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');t.context.browserSelection={origin:choice.origin,profileId:value};delete t.context.browserSetupChoice;delete t.context.browserChoice;t.question=null;t.status='running';this.invalidate();await this.save('question.answered',{nodeId:n?.id,kind:'browser-profile',source});this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }
  if(n?.kind!=='ask')throw new Error('Question node changed');
  const memoryRecord=n.memoryBinding?{...n.memoryBinding,value,source:source==='user'?'user':'inferred',taskId:t.id,evidence:{questionId,nodeId:n.id,source},replaceCurrent:true}:undefined;
  f.locals[n.output]=value;f.evidence||={};f.evidence[n.output]={nodeId:n.id,kind:'ask'};const answerKey=source==='user'?'userAnswers':'trainerAnswers';t.context[answerKey]={...t.context[answerKey],[n.output]:value};f.nodeId=n.next!;t.question=null;t.status='running';this.invalidate();await this.save('question.answered',{nodeId:n.id,value,source},memoryRecord);if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');this.emit('question',null);this.launch(signal=>this.execute(signal));return t;
  }finally{this.reservation=false;finish();this.creation=null;}
 }
 async assessTraining(taskId:string,checks:any[]){
  if(this.active?.id===taskId&&this.running)await this.running;
  const t=await this.get(taskId),training=t?.context.training;
  if(!t||t.status!=='evaluating'||!training?.evaluatingAt)throw new Error('The training task is not awaiting assessment');
  if(!Array.isArray(checks)||checks.length!==training.criteria.length)throw new Error('Assess every frozen criterion exactly once');
  const seen=new Set<string>(),after=Date.parse(training.evaluatingAt),evidenceByCriterion:Record<string,any>={},resizeReviews:any[]=[];
  for(const c of checks){if(!c||typeof c.id!=='string'||!training.criteria.includes(c.id)||seen.has(c.id)||typeof c.passed!=='boolean'||!['browser','window','screenshot','file','fixture'].includes(c.source)||typeof c.reference!=='string'||!c.reference.trim()||c.reference.length>2000||typeof c.evidenceId!=='string')throw new Error('Assessment needs fresh, referenced evidence for every criterion');if(training.environment==='live'&&c.source==='fixture')throw new Error('Fixture evidence cannot establish a live lesson');const evidence=await this.store.call<any>('trainingEvidenceGet',{id:c.evidenceId,taskId:t.id});if(!evidence||Date.parse(evidence.created)<after)throw new Error('Assessment needs fresh, referenced evidence for every criterion');const categories:Record<string,string[]>={browser:['browser.observe','browser.element','browser.controlState','browser.selection','browser.media'],window:['windows.inspect','windows.readControl','windows.monitors'],screenshot:['browser.capture','screen.capture'],file:['files.inspect'],fixture:['test.observe']};if(!categories[c.source].includes(evidence.tool))throw new Error('Assessment source does not match its independent evidence');if(c.passed&&(training.environment==='live'||training.lessonId==='lesson-10'&&training.environment==='fixture')&&!validateLessonEvidence(t,c.id,evidence)){if(c.id==='practice-visible'&&c.source==='screenshot'&&c.viewportReview)resizeReviews.push({check:c,evidence});else throw new Error('The independent evidence does not satisfy '+c.id);}evidenceByCriterion[c.id]=evidence;seen.add(c.id);}
  for(const item of resizeReviews){const c=training.canvaEditing,review=item.check.viewportReview;if(typeof c?.baselineTaskId!=='string'||typeof c.baselineEvidenceId!=='string'||typeof review?.baselinePageEvidenceId!=='string')throw new Error('A resized practice review needs the original independently observed baseline.');const [baseline,baselinePage]=await Promise.all([this.store.call<any>('trainingEvidenceGet',{id:c.baselineEvidenceId,taskId:c.baselineTaskId}),this.store.call<any>('trainingEvidenceGet',{id:review.baselinePageEvidenceId,taskId:c.baselineTaskId})]);if(!validateResizedPracticeReview(t,review,item.evidence,baseline,baselinePage,evidenceByCriterion['practice-saved']))throw new Error('The resized practice review does not establish the same canvas, zoom and bounded action.');}
  if(training.environment==='live'&&checks.every((c:any)=>c.passed)&&!validateLessonEvidenceSet(t,evidenceByCriterion))throw new Error('The independent observations do not jointly satisfy the frozen lesson criteria.');
  const assessment={id:randomUUID(),runId:training.runId,lessonId:training.lessonId,at:new Date().toISOString(),passed:checks.every(c=>c.passed),checks};
  if(assessment.passed&&training.deferredVisualEffects?.length){const current=deferredLogoEffects(t)||deferredStrokeEffects(t);if(!current||JSON.stringify(current)!==JSON.stringify(training.deferredVisualEffects))throw new Error('The effects awaiting visual review changed before assessment.');training.visualEffectsDisposition={assessmentId:assessment.id,effectIds:current,disposition:'superseded-by-assessed-final-state'};t.context.unverified=[];delete training.deferredVisualEffects;}
  if(assessment.passed&&training.deferredVisualOutcomes?.length){const outcomes=training.deferredVisualOutcomes.map((id:string)=>t.intent?.goal?.outcomes.find(o=>o.id===id));if(outcomes.some((o:any)=>!o||!needsIndependentLogoReview(t,o)&&!needsIndependentStrokeReview(t,o)))throw new Error('The deferred visual outcomes changed before assessment.');const visualEvidence=evidenceByCriterion[training.canvaEditing?.exercise==='stroke-practice'?'practice-visible':'logo-visible'];if(!visualEvidence)throw new Error('The visual assessment evidence is missing.');for(const outcome of outcomes){t.outcomes=[...(t.outcomes||[]).filter(e=>e.outcomeId!==outcome.id),{outcomeId:outcome.id,frameId:'training-assessment',nodeId:assessment.id,observationNode:visualEvidence.id,step:t.steps,description:outcome.description,effectIds:[],assessmentId:assessment.id,evidenceIds:checks.map((c:any)=>c.evidenceId)}];}if(t.result)t.result.summary='Verified after independent visual assessment: '+outcomes.map((o:any)=>o.description).join('; ');delete training.deferredVisualOutcomes;}
  if(assessment.passed){const live=training.environment==='live'&&!fixtureTraining(training),frames:Frame[]=t.context.completedGraphs||[],extracted=live?await this.extractTrainingFrames(t,assessment.id):[],clean=!t.recovery&&t.repairs===0&&!t.context.indeterminateSelectionMoves?.length&&!['select-stroke','stroke-practice'].includes(training.canvaEditing?.exercise||'')&&!training.visualEffectsDisposition;training.extractedProcedures=extracted;const started=Date.parse(training.startedAt||t.createdAt);if(Number.isFinite(started))t.timings.totalVerifiedMs=Math.max(0,Date.now()-started);t.status='completed';t.error=null;t.updatedAt=new Date().toISOString();const initial=t.context.initial;await this.store.call('finishTraining',{task:t,assessment,procedures:live?[...(clean?frames.map((f:Frame)=>({id:f.procedure.id,version:f.procedure.version})):[]),...extracted]:[],binding:live&&clean&&initial?{request:t.context.requestKey||requestKey(t.request,{}),...initial}:null});}
  else{const completed=t.context.completedGraphs||[],root=completed.pop();if(!root)throw new Error('Training checkpoint is missing its root frame');t.frames=[root];t.outcomes=[];t.result=null;t.status='paused';t.error='Independent assessment failed; resume to inspect and correct the current result.';training.failedAssessment=checks.filter(c=>!c.passed).map(c=>c.id+': '+c.reference).join('; ');training.reassessing=true;t.updatedAt=new Date().toISOString();await this.store.call('trainingAssessment',{taskId:t.id,assessment});await this.store.call('saveTask',{task:t,event:{kind:'training.assessment.failed',data:{assessmentId:assessment.id}}});}
  if(this.active?.id===t.id){this.active=t;await this.tools.endTask(t.status).catch(()=>{});this.emit('task',t);this.emit('status',{taskId:t.id,text:t.status});}
  return {task:t,assessment};
 }
 async retryTrainingResource(taskId:string){
  const task=this.active;if(!task||task.id!==taskId||!task.context.training||task.status!=='waiting'||task.question?.kind!=='resource')throw new Error('No training resource question is awaiting discovery');
  task.question=null;delete task.context.resourceQuestion;task.status='paused';task.error='Retrying machine resource discovery.';await this.save('training.resource-retry');this.emit('question',null);return this.resume(taskId);
 }
 private async extractTrainingFrames(task:Task,assessmentId:string){const extracted:{id:string;version:number}[]=[];if(task.context.indeterminateSelectionMoves?.length||task.context.training?.canvaEditing?.exercise==='stroke-practice')return extracted;for(const frame of (task.context.completedGraphs||[]) as Frame[]){if(frame.procedure.contract?.scope==='local'||extracted.some(p=>p.id===frame.procedure.id))continue;const prepared=prepareReusableFrame(frame,this.tools.catalog());if(!prepared)continue;const version=await this.store.call<number>('latestVersion',{id:frame.procedure.id})+1;const local=validateGraph({...prepared.procedure,version,status:'candidate',contract:prepared.contract});await this.store.call('saveProcedure',{taskId:task.id,procedure:local,evidence:[{kind:'training-assessment',assessmentId}]});extracted.push({id:local.id,version});}return extracted;}
 async extractCompletedTraining(taskId:string){const task=await this.get(taskId);if(!task||task.status!=='completed'||!task.context.training)throw new Error('A completed training task is required');if(task.context.training.environment!=='live'||fixtureTraining(task.context.training))throw new Error('Fixture training cannot establish live procedures');const assessments=await this.store.call<any[]>('trainingAssessments',{taskId});const assessment=assessments.slice().reverse().find((a:any)=>a.passed);if(!assessment)throw new Error('The task has no passing independent assessment');const existing=task.context.training.extractedProcedures||[];if(existing.length)return existing;const extracted=await this.extractTrainingFrames(task,assessment.id);for(const item of extracted)await this.store.call('promote',{...item,taskId});task.context.training.extractedProcedures=extracted;task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'training.extracted',data:{procedures:extracted,assessmentId:assessment.id}}});if(this.active?.id===task.id)this.active=task;return extracted;}
 async auditRecoveredTraining(taskId:string){
  const task=await this.get(taskId);if(!task||task.status!=='completed'||!task.context.training||!task.recovery&&task.repairs===0)throw new Error('A completed recovered training task is required.');
  const procedures=(task.context.completedGraphs||[]).filter((f:Frame)=>f.procedure.status==='candidate').map((f:Frame)=>({id:f.procedure.id,version:f.procedure.version}));
  return this.store.call('quarantineRecoveredTraining',{taskId,procedures});
 }
 async auditVisualSelectionTraining(taskId:string){
  const task=await this.get(taskId);if(!task||task.status!=='completed'||task.context.training?.canvaEditing?.exercise!=='select-stroke')throw new Error('A completed guided stroke-selection lesson is required.');
  const procedures=(task.context.completedGraphs||[]).filter((f:Frame)=>f.procedure.status==='candidate').map((f:Frame)=>({id:f.procedure.id,version:f.procedure.version})),initial=task.context.initial;
  const audit=await this.store.call('quarantineVisualSelection',{taskId,procedures,ownedBinding:initial?{request:task.context.requestKey,...initial}:null});task.context.training.assistanceLevel='guided';task.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task,event:{kind:'training.provenance',data:{assistanceLevel:'guided',reason:'Trainer supplied the screenshot target coordinates.'}}});if(this.active?.id===task.id)this.active=task;return audit;
 }
 async rebindTrainingCanva(taskId:string,binding:{profileId:string;tabId:number;designUrl:string}){
  const t=this.active,c=t?.context.training?.canvaEditing;if(!t||t.id!==taskId||t.status!=='paused'||this.running||t.pendingAction||!c||binding.profileId!==c.profileId||binding.designUrl!==c.designUrl||!Number.isSafeInteger(binding.tabId))throw new Error('A paused, unambiguous Canva training checkpoint is required.');
  if(binding.tabId===c.tabId)return {changed:false,profileId:c.profileId,tabId:c.tabId};
  const previousTabId=c.tabId;c.tabId=binding.tabId;c.rebind={previousTabId,tabId:binding.tabId,profileId:binding.profileId,designUrl:binding.designUrl};delete t.context.training.canvaCapture;t.context.training.rebindPending=c.rebind;t.question=null;t.error='The training editor was reidentified after its browser tab changed.';
  await this.save('training.canva-rebound',{previousTabId,tabId:binding.tabId,profileId:binding.profileId,designUrl:binding.designUrl});return {changed:true,previousTabId,profileId:binding.profileId,tabId:binding.tabId};
 }
 async inspectUncertainCanvaSelection(taskId:string,pageEvidenceId:string,shotEvidenceId:string,review:any){
  const t=this.active;if(!t||t.id!==taskId||this.running||this.reservation)throw new Error('A paused training checkpoint is required.');
  const [page,shot]=await Promise.all([this.store.call<any>('trainingEvidenceGet',{id:pageEvidenceId,taskId}),this.store.call<any>('trainingEvidenceGet',{id:shotEvidenceId,taskId})]);
  if(!inspectedCanvaSelection(t,page,shot,review))throw new Error('Fresh same-page evidence and a trainer review of an unselected Canva canvas are required.');
  const record={pendingAction:structuredClone(t.pendingAction),pageEvidenceId,shotEvidenceId,review:{selection:'none',note:review.note.trim(),source:'trainer'},at:new Date().toISOString(),dispatch:'indeterminate'};
  t.context.indeterminateSelectionClicks=[...(t.context.indeterminateSelectionClicks||[]),record];t.pendingAction=null;delete t.context.pendingFrame;t.context.training.replanAfterSelectionInspection=true;t.error='Selection inspected; resume to replan without replaying the uncertain click.';
  await this.save('training.selection-inspected',record);return {taskId:t.id,dispatch:'indeterminate',requiresReplan:true};
 }
 async inspectUncertainCanvaMove(taskId:string,beforeEvidenceId:string,afterEvidenceId:string,shotEvidenceId:string,review:any){
  const t=this.active;if(!t||t.id!==taskId||this.running||this.reservation||t.status!=='paused')throw new Error('A paused training checkpoint is required.');
  this.reservation=true;const epoch=this.epoch,pending=t.pendingAction;
  try{
   const [before,after,shot]=await Promise.all([this.store.call<any>('trainingEvidenceGet',{id:beforeEvidenceId,taskId}),this.store.call<any>('trainingEvidenceGet',{id:afterEvidenceId,taskId}),this.store.call<any>('trainingEvidenceGet',{id:shotEvidenceId,taskId})]);
   const current=await this.tools.run('browser.selection',{},this.context(AbortSignal.timeout(30000)),true);
   if(this.active!==t||this.epoch!==epoch||t.pendingAction!==pending)throw new Error('The training checkpoint changed during inspection.');
   const observedDelta=inspectedCanvaMove(t,before,after,shot,review,current);if(!observedDelta)throw new Error('Fresh, comparable selection measurements and a reviewed same-selection screenshot are required.');
   const record={pendingAction:structuredClone(pending),beforeEvidenceId,afterEvidenceId,shotEvidenceId,observedDelta,review:{selection:'same',note:review.note.trim(),source:'trainer'},at:new Date().toISOString(),dispatch:'indeterminate'},effect={id:randomUUID(),frameId:pending!.frameId,nodeId:pending!.nodeId,tool:pending!.tool,args:structuredClone(pending!.args),step:t.steps,dispatch:'indeterminate',inspection:record};
   t.context.indeterminateSelectionMoves=[...(t.context.indeterminateSelectionMoves||[]),record];t.context.completedEffects=[...(t.context.completedEffects||[]),effect];t.context.unverified=[...(t.context.unverified||[]),effect];t.pendingAction=null;delete t.context.pendingFrame;t.context.training.replanAfterMoveInspection=true;t.error='Move inspected but dispatch remains indeterminate; resume without replaying it.';
   await this.save('training.move-inspected',{...record,effectId:effect.id});return {taskId:t.id,dispatch:'indeterminate',observedDelta,effectId:effect.id,requiresReplan:true};
  }finally{this.reservation=false;}
 }
 async pause(id:string,reason='Paused by you.'){
  if(!this.active||this.active.id!==id||terminal.has(this.active.status))throw new Error('No active task to pause');
  if(this.active.status==='evaluating')return this.active;
  const epoch=++this.epoch;this.controller?.abort();await this.creation;await Promise.allSettled([this.tools.cancel(),this.retriever.close()]);if(this.running)await this.running;if(epoch!==this.epoch||terminal.has(this.active.status))return this.active;this.active.status='paused';this.active.error=reason;await this.save('task.paused');this.emit('question',null);return this.active;
 }
 async resume(id:string){
  if(this.active&&this.active.id!==id&&!terminal.has(this.active.status))await this.pause(this.active.id,'Saved while another task resumes.');
  if(this.reservation)throw new Error('A task transition is still in progress');this.reservation=true;const epoch=this.epoch;let finish!:()=>void;this.creation=new Promise<void>(resolve=>finish=resolve);
  try{
  if(this.running)throw new Error('Pause the executing task before resuming another');if(this.active&&this.active.id!==id&&!terminal.has(this.active.status)&&!['paused','evaluating'].includes(this.active.status))throw new Error('Pause the selected task before resuming another');
  const t=await this.get(id);if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');if(!t||!['paused','blocked','waiting'].includes(t.status))throw new Error('Task cannot be resumed');this.active=t;
  this.invalidate();if(knownPreDispatchBrowserFailure(t)){t.context.browserDeferredConnection={nodeId:t.pendingAction!.nodeId};t.pendingAction=null;}t.error=null;if(t.question){t.status='waiting';await this.save();this.emit('question',t.question);return t;}
  t.status='running';await this.save('task.resumed');if(epoch!==this.epoch)throw new Error('Task cancelled before continuing');this.launch(async signal=>{
   const previousResources=this.resourceKey();if(!await this.prepareResources(signal))return;
   // A newly created editor may already have satisfied the outcome before a
   // restart. Reconcile its earlier click from fresh tab evidence, without
   // asking a model to repeat the creation action.
   if(!t.pendingAction&&t.context.training?.canvaCreation&&(t.context.unverified||[]).some((e:any)=>e.tool==='browser.act'&&e.args?.name==='Whiteboard Create new (opens in a new tab or window)')){
    try{const observation=await this.tools.run('browser.observe',{},this.context(signal),true),tabs=await this.tools.run('browser.tabs',{},this.context(signal),true),created=observedCanvaCreationEffects(t,t.steps+1,observation,tabs);if(created.length){t.context.unverified=(t.context.unverified||[]).filter((e:any)=>!created.includes(e.id));t.context.effectEvidence=[...(t.context.effectEvidence||[]),{kind:'new-editor',step:t.steps+1,url:observation.url,effectIds:created}];await this.save('training.canva-creation.verified',{tabId:observation.tabId,effectIds:created,restarted:true});}}catch(e){if(signal.aborted)throw e;}
   }
   if(t.pendingAction&&!await this.reconcilePending(signal)){await this.requestHelp('An interrupted action has an uncertain result. Inspect the affected resource and tell me what changed before I continue.','manual_action');return;}
    if(t.context.training?.replanAfterMoveInspection){const inspection=t.context.indeterminateSelectionMoves?.at(-1);await this.replanRemaining('The trainer inspected the selected Canva object after a timed-out move. Its dispatch remains indeterminate; measured screen displacement was '+JSON.stringify(inspection?.observedDelta)+'. Do not replay the interrupted move or claim it succeeded. Inspect the current geometry and continue the original goal from fresh evidence.',signal);delete t.context.training.replanAfterMoveInspection;delete t.context.training.rebindPending;await this.save('training.move-replanned');}
    else if(t.context.training?.replanAfterSelectionInspection){await this.replanRemaining('The trainer inspected the current Canva canvas and found no object selected. The interrupted selection click has an indeterminate dispatch result; it was abandoned, not confirmed as applied or not applied. Reinspect the current page and choose the next action from fresh evidence without blindly replaying that click.',signal);delete t.context.training.replanAfterSelectionInspection;delete t.context.training.rebindPending;await this.save('training.selection-replanned');}
   else if(t.context.training?.rebindPending){const binding=t.context.training.rebindPending;await this.replanRemaining(`The original training editor is now tab ${binding.tabId} in the same paired profile and has the same exact design URL. Select that observed tab and continue from the existing artwork without replaying completed effects.`,signal);delete t.context.training.rebindPending;await this.save('training.canva-rebind-planned',{tabId:binding.tabId,profileId:binding.profileId});}
   else if(t.context.training?.failedAssessment){const feedback=t.context.training.failedAssessment;await this.replanRemaining('Independent training assessment failed: '+feedback+'. Inspect the current result and correct it without replaying completed effects.',signal);delete t.context.training.failedAssessment;}
   else if(!t.pendingAction&&t.frames.length&&previousResources!==this.resourceKey())await this.replanRemaining('An observed resource binding changed. Rebuild all dependent remaining paths and identities without replaying completed work.',signal);
   if(t.context.browserDeferredConnection){
    const f=t.frames.at(-1),node=f?.procedure.nodes.find(x=>x.id===f.nodeId),deferred=t.context.browserDeferredConnection;
    if(!f||!node||node.id!==deferred.nodeId||node.kind!=='action'||node.tool!=='browser.connect')throw new Error('The interrupted browser connection changed; inspect the task before continuing.');
    f.locals[node.output]={connected:false,deferred:true,verified:true};f.evidence||={};f.evidence[node.output]={nodeId:node.id,kind:'action'};f.nodeId=node.next!;delete t.context.browserDeferredConnection;await this.save('browser.connection.deferred',{nodeId:node.id});
   }
   if(!t.frames.length){const candidates=await this.candidates(t.request),p=await this.planner.plan(t,candidates,this.tools.catalog(),signal);this.check(signal);await this.register(p.procedure,t.id);validateBindings(p.procedure.inputs,p.inputs);t.context.initial={procedureId:p.procedure.id,version:p.procedure.version,inputs:p.inputs};t.frames=[this.frame(p.procedure,p.inputs)];}
   // Refresh only the observations needed by the continuation; never replay effects.
   for(const f of t.frames)f.visits[f.nodeId]=0;
   await this.execute(signal);
  });return t;
  }finally{this.reservation=false;finish();this.creation=null;}
 }
 async cancel(id?:string){if(id&&this.active?.id!==id){const old=await this.get(id);if(!old||terminal.has(old.status))throw new Error('No task to cancel');old.status='cancelled';old.question=null;old.updatedAt=new Date().toISOString();await this.store.call('saveTask',{task:old});return old;}this.epoch++;this.routing?.abort();this.controller?.abort();await this.creation;await Promise.allSettled([this.tools.cancel(),this.retriever.close()]);if(this.running)await this.running;if(this.active&&!terminal.has(this.active.status)){this.active.status='cancelled';this.active.question=null;await this.save('task.cancelled');}this.emit('question',null);return this.active;}
 async wait(){await this.running;}
 async close(){if(this.active&&!terminal.has(this.active.status))await this.pause(this.active.id,'Application closed.');await this.tools.close();await this.retriever.close();await this.store.close();}
}
