const HOST='com.muon.browser';
let port=null,profileId='',label='',paired=false,connected=false,pairWaiter=null,lastError='';
const channel=navigator.userAgent.includes('Edg/')?'msedge':'chrome';
const attached=new Set(),ownedTabs=new Set(),intentionalDetach=new Set(),inflight=new Map(),cancelled=new Set();
function send(message){try{port?.postMessage(message);}catch{}}
async function identity(){const stored=await chrome.storage.local.get(['profileId','label']);profileId=stored.profileId||crypto.randomUUID();label=stored.label||'';await chrome.storage.local.set({profileId});send({type:'hello',id:profileId,label,channel});}
function connect(){
 if(port)return;try{const p=chrome.runtime.connectNative(HOST);port=p;p.onMessage.addListener(onMessage);p.onDisconnect.addListener(()=>{lastError=chrome.runtime.lastError?.message||'';if(port===p)port=null;connected=false;paired=false;void stopAll(false,true);if(pairWaiter){pairWaiter({ok:false,error:'The browser bridge disconnected.'});pairWaiter=null;}setTimeout(connect,5000);});identity();}catch(e){connected=false;lastError=String(e?.message||e);}
}
async function onMessage(m){
 if(m.type==='identify'){connected=true;lastError='';await identity();return;}
 if(m.type==='host-status'){connected=!!m.connected;if(!connected){paired=false;void stopAll(false,true);}return;}
 if(m.type==='status'){paired=!!m.paired;if(m.label){label=m.label;await chrome.storage.local.set({label});}return;}
 if(m.type==='pair-result'){if(m.ok){paired=true;label=m.label;await chrome.storage.local.set({label});}if(pairWaiter){pairWaiter(m);pairWaiter=null;}return;}
 if(m.type==='cancel'){if(inflight.has(m.id)){cancelled.add(m.id);const tabId=inflight.get(m.id);if(tabId!=null)try{await chrome.debugger.sendCommand({tabId},'Runtime.terminateExecution');}catch{}}return;}
 if(m.type!=='request'||!paired)return;
 const tabId=Number.isInteger(m.params?.tabId)?m.params.tabId:null;inflight.set(m.id,tabId);
 try{const result=await dispatch(m.method,m.params||{},()=>{if(cancelled.has(m.id))throw before('Browser operation was cancelled.');});if(!cancelled.has(m.id))send({type:'response',id:m.id,result});}
 catch(error){if(!cancelled.has(m.id))send({type:'response',id:m.id,error:String(error?.message||error),notDispatched:!!error?.notDispatched});}
 finally{inflight.delete(m.id);cancelled.delete(m.id);}
}
chrome.alarms.create('muon-reconnect',{periodInMinutes:0.5});chrome.alarms.onAlarm.addListener(a=>{if(a.name==='muon-reconnect')connect();});
chrome.runtime.onStartup.addListener(connect);chrome.runtime.onInstalled.addListener(connect);connect();
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
 if(sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('popup.html')))return;
 if(m.type==='popup-status'){connect();reply({connected,paired,label,error:lastError});return;}
 if(m.type==='popup-stop'){stopAll(true).then(()=>reply({ok:true}));return true;}
 if(m.type==='popup-pair'){
  if(!connected){reply({ok:false,error:'Open Muon and set up the browser bridge first.'});return;}
  if(pairWaiter){reply({ok:false,error:'Pairing is already in progress.'});return;}
  const timer=setTimeout(()=>{if(pairWaiter){pairWaiter({ok:false,error:'Pairing timed out. Open Muon and try again.'});pairWaiter=null;}},5000);
  pairWaiter=result=>{clearTimeout(timer);reply(result);};send({type:'pair',label:String(m.label||''),channel});return true;
 }
});
chrome.debugger.onDetach.addListener((source,reason)=>{if(source.tabId==null)return;attached.delete(source.tabId);if(intentionalDetach.delete(source.tabId))return;send({type:'event',event:'detached',tabId:source.tabId,reason});});
chrome.tabs.onRemoved.addListener(tabId=>{attached.delete(tabId);ownedTabs.delete(tabId);});
function before(message){return Object.assign(new Error(message),{notDispatched:true});}
function requireTab(value){if(!Number.isInteger(value))throw before('Select a browser tab first.');return value;}
function httpUrl(value){let u;try{u=new URL(String(value));}catch{throw before('Use a valid HTTP(S) URL.');}if(!['http:','https:'].includes(u.protocol))throw before('Only HTTP(S) pages can be controlled.');return u.href;}
async function tabInfo(tabId){try{return await chrome.tabs.get(tabId);}catch{throw before('The selected browser tab no longer exists.');}}
async function attach(tabId){const t=await tabInfo(tabId);httpUrl(t.url);if(!attached.has(tabId)){try{await chrome.debugger.attach({tabId},'1.3');attached.add(tabId);}catch(e){throw before('Could not attach to this tab: '+String(e?.message||e));}}return t;}
async function command(tabId,method,params={}){return chrome.debugger.sendCommand({tabId},method,params);}
async function evaluate(tabId,expression){const r=await command(tabId,'Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text||'Page script failed.');return r.result?.value;}
async function waitReady(tabId){const until=Date.now()+30000;while(Date.now()<until){const t=await tabInfo(tabId);if(t.status==='complete')return t;await new Promise(r=>setTimeout(r,150));}throw new Error('The page did not finish loading in time.');}
async function overlay(tabId,x,y){
 try{await chrome.scripting.executeScript({target:{tabId},func:(left,top)=>{let el=document.getElementById('__muon_cursor');if(!el){el=document.createElement('div');el.id='__muon_cursor';el.textContent='✦ Muon';Object.assign(el.style,{position:'fixed',zIndex:'2147483647',pointerEvents:'none',font:'bold 12px system-ui',color:'white',background:'#7258f4',padding:'5px 8px',borderRadius:'12px 12px 12px 2px',boxShadow:'0 2px 12px #4932af88',transition:'left .16s ease, top .16s ease'});document.documentElement.appendChild(el);}el.style.left=Math.max(0,left)+'px';el.style.top=Math.max(0,top)+'px';el.style.display='block';clearTimeout(window.__muonCursorTimer);window.__muonCursorTimer=setTimeout(()=>{el.style.display='none';},1800);},args:[x,y]});}catch{}
}
async function clearOverlay(tabId){try{await chrome.scripting.executeScript({target:{tabId},func:()=>document.getElementById('__muon_cursor')?.remove()});}catch{}}
async function stopAll(user,cancelWork=user){if(cancelWork){for(const id of inflight.keys())cancelled.add(id);if(user)send({type:'event',event:'stopped'});await Promise.allSettled([...inflight.values()].filter(id=>id!=null).map(tabId=>command(tabId,'Runtime.terminateExecution')));}for(const tabId of [...attached]){intentionalDetach.add(tabId);try{await chrome.debugger.detach({tabId});}catch{}attached.delete(tabId);intentionalDetach.delete(tabId);await clearOverlay(tabId);}}
async function targetFor(tabId,role,name){
 const ax=await command(tabId,'Accessibility.getFullAXTree');const matches=(ax.nodes||[]).filter(n=>!n.ignored&&n.role?.value===role&&n.name?.value===name&&n.backendDOMNodeId);
 if(matches.length!==1)throw before('MUON_TARGET_MISSING: Target missing or ambiguous.');const node=matches[0];
 const resolved=await command(tabId,'DOM.resolveNode',{backendNodeId:node.backendDOMNodeId});const objectId=resolved.object?.objectId;if(!objectId)throw before('MUON_TARGET_MISSING: Target is no longer available.');
 const info=await command(tabId,'Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return {type:this.type||"",tag:this.tagName,disabled:!!this.disabled}}',returnByValue:true});
 if(info.result?.value?.type==='password')throw before('MUON_PASSWORD_FIELD: Enter passwords yourself.');if(info.result?.value?.disabled)throw before('The target is disabled.');return {node,objectId};
}
async function callOn(tabId,objectId,fn,args=[]){const r=await command(tabId,'Runtime.callFunctionOn',{objectId,functionDeclaration:fn,arguments:args.map(value=>({value})),returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
async function action(tabId,a,check){
 const role=String(a.role||''),name=String(a.name||'');if(!role||!name)throw before('Use an observed accessible role and name.');const {node,objectId}=await targetFor(tabId,role,name);
 check();
 if(a.action==='click'){
  await command(tabId,'DOM.scrollIntoViewIfNeeded',{backendNodeId:node.backendDOMNodeId});const box=await command(tabId,'DOM.getBoxModel',{backendNodeId:node.backendDOMNodeId});const q=box.model?.content;if(!q||q.length<8)throw before('The target has no visible position.');const x=(q[0]+q[2]+q[4]+q[6])/4,y=(q[1]+q[3]+q[5]+q[7])/4;await overlay(tabId,x,y);
  // Chrome may discard mouse input dispatched to an inactive tab or window. A
  // DOM click keeps the user's active tab and physical pointer untouched; it
  // is synthetic, so sites requiring a trusted gesture may need the user.
  check();await callOn(tabId,objectId,'function(){if(typeof this.click!=="function")throw new Error("This control cannot be clicked in the background.");this.click()}');return {dispatched:true,verified:false,method:'synthetic'};
 }
 if(a.action==='fill')return callOn(tabId,objectId,'function(v){this.focus();let p=this;while(p&&!Object.getOwnPropertyDescriptor(p,"value")?.set)p=Object.getPrototypeOf(p);const s=p&&Object.getOwnPropertyDescriptor(p,"value").set;if(s)s.call(this,v);else this.value=v;this.dispatchEvent(new Event("input",{bubbles:true}));this.dispatchEvent(new Event("change",{bubbles:true}));return {value:this.value,verified:this.value===v}}',[String(a.value??'')]);
 if(a.action==='select')return callOn(tabId,objectId,'function(v){this.value=v;this.dispatchEvent(new Event("input",{bubbles:true}));this.dispatchEvent(new Event("change",{bubbles:true}));return {dispatched:true,verified:false}}',[String(a.value??'')]);
 if(a.action==='check')return callOn(tabId,objectId,'function(v){if(this.checked!==v)this.click();return {checked:!!this.checked,verified:!!this.checked===v}}',[a.value===true]);
 if(a.action==='upload'){const files=Array.isArray(a.value)?a.value:[a.value];if(files.some(x=>typeof x!=='string'))throw before('Use file paths for upload.');await command(tabId,'DOM.setFileInputFiles',{files,backendNodeId:node.backendDOMNodeId});return {dispatched:true,verified:false};}
 if(a.action==='press'){await callOn(tabId,objectId,'function(){this.focus()}');const key=String(a.value||'');if(!key)throw before('Specify a key to press.');check();await command(tabId,'Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:key==='Enter'?13:key==='Tab'?9:0});await command(tabId,'Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:key==='Enter'?13:key==='Tab'?9:0});return {dispatched:true,verified:false};}
 throw before('Unsupported browser action.');
}
async function dispatch(method,a,check){
 check();
 if(method==='tabs'){const tabs=await chrome.tabs.query({});return tabs.map(t=>({id:t.id,windowId:t.windowId,index:t.index,title:t.title||'',url:t.url||'',active:!!t.active}));}
 if(method==='open'){const t=await chrome.tabs.create({url:httpUrl(a.url),active:false});ownedTabs.add(t.id);check();await waitReady(t.id);return {tabId:t.id,verified:!!t.id};}
 if(method==='closeOwned'){const id=requireTab(a.tabId);if(!ownedTabs.has(id))throw before('Muon did not create this tab.');await chrome.tabs.remove(id);ownedTabs.delete(id);return {closed:true};}
 if(method==='release'){await stopAll(false);return {released:true};}
 const tabId=requireTab(a.tabId);
 if(method==='navigate'){const url=httpUrl(a.url);await tabInfo(tabId);check();await chrome.tabs.update(tabId,{url});const t=await waitReady(tabId);return {url:t.url,verified:t.url===url};}
 const tab=await attach(tabId);
 try{check();}catch(e){intentionalDetach.add(tabId);try{await chrome.debugger.detach({tabId});}catch{}attached.delete(tabId);intentionalDetach.delete(tabId);throw e;}
 if(method==='observe'){const text=await evaluate(tabId,'document.body ? document.body.innerText.slice(0,30000) : ""');const ax=await command(tabId,'Accessibility.getFullAXTree');const snapshot=(ax.nodes||[]).filter(n=>!n.ignored&&n.role?.value).map(n=>'- '+n.role.value+(n.name?.value?' '+JSON.stringify(n.name.value):'')).join('\n').slice(0,30000);return {url:tab.url,title:tab.title||'',text:text||'',snapshot,observedAt:Date.now()};}
 if(method==='act')return action(tabId,a,check);
 if(method==='run'){if(typeof a.source!=='string'||a.source.length>50000)throw before('Provide a page script of at most 50,000 characters.');const result=await evaluate(tabId,`(async()=>{${a.source}\n})()`);return {value:result??null,verified:false};}
 throw before('Unknown browser operation.');
}
