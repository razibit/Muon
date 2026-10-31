import React,{useState} from 'react';

export function BrowserSettings(p:any){

 const [repair,setRepair]=useState(false),[identity,setIdentity]=useState<any>(null);

 return <div className="settings-group"><h2>Diagnostics</h2><p className="muted">Muon checks available access when a task needs it. Closed browsers can be opened normally.</p><button className="soft" onClick={()=>void p.refresh()}>Check again</button>{p.notice&&<p role="status">{p.notice}</p>}

 {(p.profiles||[]).map((x:any,i:number)=><div className="memory-entity" key={x.id||i}><h3>{x.name} · {x.channel==='msedge'?'Edge':'Chrome'}</h3><p>{x.connected?'Background access ready':x.paired&&x.mapped?'Paired; Muon can open this profile when needed':x.paired?'Profile identity needs verification before automatic opening':'Muon can request browser debugging access or use visible controls. Browser approval may be required.'}</p>{x.paired&&!x.connected&&!x.mapped&&<button className="soft" onClick={()=>setIdentity(x)}>Identify profile</button>}{x.paired&&!x.connected&&x.mapped&&<button className="soft" onClick={async()=>{const r=await p.action('setupBrowserBridge');if(r){setRepair(true);p.setNotice('Connection helper repaired. Complete browser permission steps if requested.');await p.refresh();}}}>Repair connection</button>}</div>)}

 {identity&&<div role="dialog" aria-label="Identify browser profile"><p>Which installed profile contains the paired extension named {identity.name}?</p>{p.profiles.filter((x:any)=>x.channel===identity.channel&&x.profile&&!x.paired).map((x:any)=><button className="soft" key={x.profile} onClick={async()=>{const r=await p.action('mapBrowserProfile',{id:identity.id,label:identity.name,legacyProfile:x.profile});if(r){setIdentity(null);await p.refresh();}}}>{x.installedName||x.name}</button>)}<button className="text-button" onClick={()=>setIdentity(null)}>Later</button></div>}
 {repair&&<div role="status"><p>To enable background access, load Muon Browser Bridge from your browser’s extension page and choose Pair this profile.</p><code>{p.extensionPath}</code><p>Browser permission dialogs must be completed in the browser.</p></div>}

 </div>;

}

