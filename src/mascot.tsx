import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QuestionForm} from './QuestionPrompt';
import type {Question} from '../worker/brain/graph';
import './mascot.css';
function Mic(){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"/></svg>}
function Mascot(){
 const [phase,setPhase]=useState('idle'),[indicator,setIndicator]=useState(false),[question,setQuestion]=useState<Question|null>(null),[questionError,setQuestionError]=useState<any>(null),[expanded,setExpanded]=useState(false),[layout,setLayout]=useState({spriteWidth:180,spriteHeight:188,cardTop:117});
 const resizePointer=useRef<number|null>(null);
 useEffect(()=>{let received=false;const update=(s:any)=>{setPhase(s.phase);if('questionIndicator' in s)setIndicator(s.questionIndicator);if('question' in s)setQuestion(s.question);if('questionError' in s)setQuestionError(s.questionError);if('questionExpanded' in s)setExpanded(s.questionExpanded);if(s.promptLayout)setLayout(s.promptLayout);};const off=window.muon.onState(s=>{received=true;update(s);});window.muon.state().then(s=>{if(!received)update(s);}).catch(()=>{});return off;},[]);
 const finishResize=(e:React.PointerEvent<HTMLDivElement>)=>{if(resizePointer.current!==e.pointerId)return;resizePointer.current=null;window.muon.resizeMascot('end');if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);};
 const status=phase==='wake'?'Wake word on':phase==='listening'?'Listening':phase==='connecting'?'Connecting':phase==='processing'?'Thinking':phase==='speaking'?'Speaking':phase==='muted'?'Paused':phase==='error'?'Attention needed':'Voice ready';
 return <div className={'mascot '+phase+(expanded?' prompting':'')} style={expanded?({'--sprite-width':`${layout.spriteWidth}px`,'--sprite-height':`${layout.spriteHeight}px`,'--card-top':`${layout.cardTop}px`} as React.CSSProperties):undefined} onContextMenu={e=>{e.preventDefault();window.muon.menu();}}>
  <div className="mascot-stage"><div className="mascot-drag" onDoubleClick={()=>window.muon.open()} title="Drag Muon"><div className="halo"/><img src="./muon-mascot.png" alt="" draggable={false}/>
   <div className="resize-grip" title="Drag to resize Muon" aria-hidden="true" onDoubleClick={e=>e.stopPropagation()} onPointerDown={e=>{if(e.button!==0||!e.isPrimary)return;e.preventDefault();resizePointer.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);window.muon.resizeMascot('start');}} onPointerMove={e=>{if(resizePointer.current===e.pointerId)window.muon.resizeMascot('move');}} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 10V4h6M4 4l12 12M10 16h6v-6"/></svg></div>
  </div>
  <span className={'status-dot '+phase} title={status} aria-label={status}/>
  {indicator&&!expanded&&<button className="question-dot" aria-label="Open question" title="Open question" onClick={()=>window.muon.questionOpen()}>!</button>}
  <button className="talk" aria-label="Talk to Muon" title="Talk to Muon" onClick={()=>window.muon.talk().catch(()=>{})}><Mic/></button>
  {expanded&&<><img className="floating-paw q-paw-left" src="./muon-mascot.png" alt="" draggable={false}/><img className="floating-paw q-paw-right" src="./muon-mascot.png" alt="" draggable={false}/></>}
  </div>
  {question&&<div className="floating-question" hidden={!expanded}><QuestionForm key={question.id} question={question} externalError={questionError} floating={expanded} onAnswer={async(q,value)=>{await window.agent.call('answerQuestion',{taskId:q.taskId,questionId:q.id,value});}} onLater={()=>window.muon.questionLater()}/></div>}
 </div>;
}
createRoot(document.getElementById('root')!).render(<Mascot/>);
