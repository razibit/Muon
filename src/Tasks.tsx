import React,{useEffect,useRef,useState} from 'react';
import type {Task,GraphNode,Frame} from '../worker/brain/graph';

const PAGE_SIZE=24;
function GraphFrame({frame,depth,status,onNode}:{frame:Frame;depth:number;status:string;onNode:(node:GraphNode)=>void}){
 const [shown,setShown]=useState(PAGE_SIZE);
 const nodes=frame.procedure.nodes;
 const active=nodes.findIndex(n=>n.id===frame.nodeId);
 const count=Math.min(nodes.length,Math.max(shown,active+1));
 const positions=new Map(nodes.map((n,i)=>[n.id,i]));
 return <div className="procedure">
  <div className="procedure-title">{frame.procedure.title}<small>v{frame.procedure.version} · {frame.procedure.origin}</small></div>
  <svg role="group" aria-label={`Execution graph: ${frame.procedure.title}`} width="460" height={count*84+32} viewBox={`0 0 460 ${count*84+32}`}>
   <defs><marker id={'arrow'+depth} markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L6,3 z" fill="#b1b6ae"/></marker></defs>
   {nodes.slice(0,count).flatMap((n,i)=>[n.next,...(n.kind==='branch'?[n.otherwise]:[])].filter((x):x is string=>!!x).map((target,j)=>{const dest=positions.get(target);if(dest===undefined||dest>=count)return null;return <path key={n.id+':'+j} className="graph-edge" markerEnd={`url(#arrow${depth})`} d={dest===i+1?`M218 ${i*84+76} L218 ${dest*84+24}`:`M380 ${i*84+50} C${415+j*20} ${i*84+50},${415+j*20} ${dest*84+50},380 ${dest*84+50}`}/>;}))}
   {nodes.slice(0,count).map((n,i)=><g key={n.id} tabIndex={0} role="button" aria-label={n.label} className={'graph-node '+(!['completed','cancelled'].includes(status)&&frame.nodeId===n.id?'current':frame.visits[n.id]?'visited':'')} onClick={()=>onNode(n)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onNode(n);}}}><rect x="56" y={i*84+24} width="324" height="52" rx="8"/><circle cx="76" cy={i*84+50} r="4"/><text x="92" y={i*84+45} className="node-kind">{n.kind==='learn'?'LEARN · DETAILS PENDING':n.kind.toUpperCase()}</text><text x="92" y={i*84+63}>{n.label.length>37?n.label.slice(0,35)+'…':n.label}</text></g>)}
  </svg>
  {count<nodes.length&&<div className="graph-more"><span>Showing {count} of {nodes.length} steps. More connections appear when expanded.</span><button className="text-button" onClick={()=>setShown(count+PAGE_SIZE)}>Show more steps</button></div>}
 </div>;
}
export function Tasks({tasks,selected,onSelect,onAction}:{tasks:Task[];selected:Task|null;onSelect:(id:string)=>void;onAction:(op:string,a:any)=>Promise<any>}){
 const [events,setEvents]=useState<any[]>([]),[node,setNode]=useState<GraphNode|null>(null),[mode,setMode]=useState<'graph'|'events'>('graph');
 const measured=useRef(new Set<string>());
 useEffect(()=>{let disposed=false;if(selected)window.agent.call('getTask',{taskId:selected.id}).then(r=>{if(!disposed)setEvents(r.events);}).catch(()=>{});return()=>{disposed=true;};},[selected?.id,selected?.updatedAt]);
 const frames:Frame[]=selected?.frames.length?selected.frames:selected?.context.completedGraphs||[];
 const preview:string[]=selected?.status==='planning'&&Array.isArray(selected.context.planPreview)?selected.context.planPreview.filter((x:unknown):x is string=>typeof x==='string'&&x.length>0).slice(0,8):[];
 useEffect(()=>{
  if(!selected||mode!=='graph')return;
  const metric=frames.length?'graphPaintMs':preview.length?'previewPaintMs':null;
  if(!metric)return;
  const key=selected.id+':'+metric;
  if(measured.current.has(key))return;
  const created=Date.parse(selected.createdAt);
  if(!Number.isFinite(created)||created<performance.timeOrigin)return;
  let second=0;
  const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
   if(measured.current.has(key))return;
   measured.current.add(key);
   const latencyMs=Math.max(0,Math.round(Date.now()-created));
   void window.agent.call('recordUiTiming',{taskId:selected.id,metric,latencyMs}).catch(()=>{});
  });});
  return()=>{cancelAnimationFrame(first);if(second)cancelAnimationFrame(second);};
 },[selected?.id,selected?.createdAt,frames.length,preview.length,mode]);
 return <section className="tasks-workspace"><aside className="task-history"><div className="overline">TASK HISTORY</div>{tasks.length===0?<p className="muted">Your tasks will appear here.</p>:tasks.map(t=><button className={'task-entry '+(t.id===selected?.id?'selected':'')} key={t.id} onClick={()=>{setNode(null);onSelect(t.id);}}><span>{t.request}</span><small><i className={'task-dot '+t.status}/>{t.status} · {new Date(t.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small></button>)}</aside>
 <div className="task-detail">{!selected?<div className="empty-list">Start a task in Conversation to see its execution path.</div>:<><div className="task-heading"><span className="overline">{selected.status.toUpperCase()} · PLAN {selected.planRevision}</span><h2>{selected.request}</h2><div className="button-row">{['running','planning','investigating'].includes(selected.status)&&<button className="soft" onClick={()=>onAction('pauseTask',{taskId:selected.id})}>Pause</button>}{['paused','blocked','waiting'].includes(selected.status)&&<button className="primary" onClick={()=>onAction('resumeTask',{taskId:selected.id})}>Resume</button>}{!['completed','cancelled'].includes(selected.status)&&<button className="text-button" onClick={()=>onAction('cancelTask',{taskId:selected.id})}>Cancel task</button>}<button className="text-button" onClick={()=>setMode(mode==='graph'?'events':'graph')}>{mode==='graph'?'Show activity':'Show graph'}</button></div></div>
 {selected.error&&<p className="task-error">{selected.error}</p>}{selected.pendingAction&&<p className="task-error">An action was dispatched. Its outcome must be checked before continuing.</p>}
 {selected.recovery&&<p className="muted">{selected.status==='investigating'?'Investigating: ':selected.status==='waiting'?'Help needed: ':'Recovery: '}{selected.recovery.strategy||selected.recovery.failure}</p>}
 {selected.timings&&<details className="muted"><summary>Task timing</summary><p>Understanding: {Math.round(selected.timings.routingMs||0)} ms · Lookup: {Math.round(selected.timings.lookupMs||0)} ms · Execution: {Math.round(selected.timings.executionMs||0)} ms · Recovery: {Math.round(selected.timings.recoveryMs||0)} ms</p></details>}
 {selected.result&&<div className="task-result"><strong>{selected.result.summary}</strong><pre>{JSON.stringify(selected.result.values,null,2)}</pre></div>}
 {mode==='events'?<ol className="event-timeline">{events.map(e=><li key={e.seq}><time>{new Date(e.created).toLocaleTimeString()}</time><strong>{e.kind.replaceAll('.',' ')}</strong><span>{e.content.label||e.content.message||e.content.error||e.content.tool||''}</span></li>)}</ol>:<div className="graph-inspector"><div className="graph-scroll">{frames.map((frame,depth)=><GraphFrame key={frame.id||depth} frame={frame} depth={depth} status={selected.status} onNode={setNode}/>)}
 {frames.length===0&&(preview.length?<div className="plan-preview" role="status"><strong>Possible starting points</strong><p>These are previously verified procedures that may help. They are not yet a plan for this task.</p><ul>{preview.map((title,i)=><li key={i}>{title}</li>)}</ul><p>Muon is working out which steps and details are needed.</p></div>:<p className="muted" role="status">{selected.status==='planning'?'Finding procedures and resolving inputs…':selected.status==='investigating'?'Investigating the next useful step…':selected.status==='waiting'?'Waiting for your help. Reply in Conversation or the question panel.':selected.status==='paused'?'Saved for later. Resume when you are ready.':'Execution finished. Open activity to inspect the recorded steps.'}</p>)}
 </div>{node&&<aside className="node-inspector"><button className="text-button" onClick={()=>setNode(null)}>Close details</button><h3>{node.label}</h3><span className="overline">{node.kind}</span><pre>{JSON.stringify(node,null,2)}</pre></aside>}</div>}
 </>}</div></section>;
}

export function Memory({onAction}:{onAction:(op:string,a:any)=>Promise<any>}){
 const [memory,setMemory]=useState<any>({entities:[],facts:[]}),[editing,setEditing]=useState<any>(null),[value,setValue]=useState(''),[editError,setEditError]=useState('');
 const refresh=()=>window.agent.call('getMemory').then(setMemory);useEffect(()=>{refresh();},[]);
 const saveCorrection=async()=>{setEditError('');try{const old=editing.fact.value,next=typeof old==='string'?value:JSON.parse(value);if(typeof old!==typeof next||Array.isArray(old)!==Array.isArray(next)||(old===null)!==(next===null))throw new Error('Keep the same value type as the original fact.');const result=await onAction('correctMemory',{entity:editing.entity,predicate:editing.fact.predicate,value:next,supersedes:editing.fact.id});if(result){setEditing(null);await refresh();}}catch(e:any){setEditError(e.message);}};
 return <section className="content-scroll"><div className="section-title"><h2>Remembered facts</h2><button className="text-button" onClick={refresh}>Refresh</button></div><p className="muted">Facts learned during your tasks. Inferred facts remain marked until confirmed.</p>{memory.entities.map((entity:any)=><div className="memory-entity" key={entity.id}><h3>{entity.name}<small>{entity.type}</small></h3>{memory.facts.filter((f:any)=>f.entity_id===entity.id).map((fact:any)=><div className="memory-fact" key={fact.id}><div><strong>{fact.predicate}</strong><span>{typeof fact.value==='string'?fact.value:JSON.stringify(fact.value)}</span><small>{fact.source} · {new Date(fact.verified).toLocaleDateString()}</small></div><button className="text-button" onClick={async()=>{await onAction('forgetMemory',{id:fact.id});await refresh();}}>Forget</button><button className="text-button" onClick={()=>{setEditError('');setEditing({fact,entity});setValue(typeof fact.value==='string'?fact.value:JSON.stringify(fact.value));}}>Correct</button></div>)}</div>)}{!memory.entities.length&&<div className="empty-list">No facts learned yet.</div>}{editing&&<div className="question-box"><h3>Correct {editing.fact.predicate}</h3>{editError&&<p role="alert">{editError}</p>}<input aria-label="Corrected fact" value={value} onChange={e=>setValue(e.target.value)}/><div className="button-row"><button className="primary" onClick={saveCorrection}>Save correction</button><button className="text-button" onClick={()=>setEditing(null)}>Cancel</button></div></div>}</section>;
}

