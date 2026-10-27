import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './mascot.css';
function Mic(){return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"/></svg>}
function Mascot(){
 const [phase,setPhase]=useState('idle'),[question,setQuestion]=useState(false);
 useEffect(()=>{window.muon.state().then(s=>{setPhase(s.phase);setQuestion(s.hasQuestion)}).catch(()=>{});return window.muon.onState(s=>{setPhase(s.phase);setQuestion(s.hasQuestion)});},[]);
 const status=phase==='wake'?'Wake word on':phase==='listening'?'Listening':phase==='connecting'?'Connecting':phase==='processing'?'Thinking':phase==='speaking'?'Speaking':phase==='muted'?'Paused':phase==='error'?'Attention needed':'Voice ready';
 return <div className={'mascot '+phase} onContextMenu={e=>{e.preventDefault();window.muon.menu();}}>
  <div className="mascot-drag" onDoubleClick={()=>window.muon.open()} title="Drag Muon"><div className="halo"/><img src="./muon-mascot.png" alt="" draggable={false}/></div>
  <span className={'status-dot '+phase} title={status} aria-label={status}/>
  {question&&<button className="question-dot" aria-label="Open question" title="Open question" onClick={()=>window.muon.open('chat')}>!</button>}
  <button className="talk" aria-label="Talk to Muon" title="Talk to Muon" onClick={()=>window.muon.talk().catch(()=>{})}><Mic/></button>
 </div>;
}
createRoot(document.getElementById('root')!).render(<Mascot/>);
