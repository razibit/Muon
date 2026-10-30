import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './mascot.css';
function Mic(){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"/></svg>}
function Mascot(){
 const [phase,setPhase]=useState('idle'),[question,setQuestion]=useState(false);
 const resizePointer=useRef<number|null>(null);
 useEffect(()=>{window.muon.state().then(s=>{setPhase(s.phase);setQuestion(s.hasQuestion)}).catch(()=>{});return window.muon.onState(s=>{setPhase(s.phase);setQuestion(s.hasQuestion)});},[]);
 const finishResize=(e:React.PointerEvent<HTMLDivElement>)=>{if(resizePointer.current!==e.pointerId)return;resizePointer.current=null;window.muon.resizeMascot('end');if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);};
 const status=phase==='wake'?'Wake word on':phase==='listening'?'Listening':phase==='connecting'?'Connecting':phase==='processing'?'Thinking':phase==='speaking'?'Speaking':phase==='muted'?'Paused':phase==='error'?'Attention needed':'Voice ready';
 return <div className={'mascot '+phase} onContextMenu={e=>{e.preventDefault();window.muon.menu();}}>
  <div className="mascot-drag" onDoubleClick={()=>window.muon.open()} title="Drag Muon"><div className="halo"/><img src="./muon-mascot.png" alt="" draggable={false}/>
   <div className="resize-grip" title="Drag to resize Muon" aria-hidden="true" onDoubleClick={e=>e.stopPropagation()} onPointerDown={e=>{if(e.button!==0||!e.isPrimary)return;e.preventDefault();resizePointer.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);window.muon.resizeMascot('start');}} onPointerMove={e=>{if(resizePointer.current===e.pointerId)window.muon.resizeMascot('move');}} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 10V4h6M4 4l12 12M10 16h6v-6"/></svg></div>
  </div>
  <span className={'status-dot '+phase} title={status} aria-label={status}/>
  {question&&<button className="question-dot" aria-label="Open question" title="Open question" onClick={()=>window.muon.open('chat')}>!</button>}
  <button className="talk" aria-label="Talk to Muon" title="Talk to Muon" onClick={()=>window.muon.talk().catch(()=>{})}><Mic/></button>
 </div>;
}
createRoot(document.getElementById('root')!).render(<Mascot/>);
