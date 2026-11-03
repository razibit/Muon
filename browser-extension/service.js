const HOST='com.muon.browser';
let port=null,profileId='',label='',paired=false,connected=false,identified=false,pairWaiter=null,lastError='';
const channel=navigator.userAgent.includes('Edg/')?'msedge':'chrome';
const attached=new Set(),ownedTabs=new Set(),intentionalDetach=new Set(),inflight=new Map(),cancelled=new Set();
const captures=new Map(),pressed=new Map();
function send(message){try{port?.postMessage(message);}catch{}}
async function identity(){const stored=await chrome.storage.local.get(['profileId','label']);profileId=stored.profileId||crypto.randomUUID();label=stored.label||'';await chrome.storage.local.set({profileId});send({type:'hello',id:profileId,label,channel});}
function connect(){
 if(port)return;try{const p=chrome.runtime.connectNative(HOST);port=p;p.onMessage.addListener(onMessage);p.onDisconnect.addListener(()=>{lastError=chrome.runtime.lastError?.message||'';if(port===p)port=null;connected=false;identified=false;paired=false;void stopAll(false,true);if(pairWaiter){pairWaiter({ok:false,error:'The browser bridge disconnected.'});pairWaiter=null;}setTimeout(connect,5000);});identity();}catch(e){connected=false;identified=false;lastError=String(e?.message||e);}
}
async function onMessage(m){
 if(m.type==='identify'){connected=true;identified=false;lastError='';await identity();return;}
 if(m.type==='host-status'){connected=!!m.connected;if(!connected){identified=false;paired=false;void stopAll(false,true);}return;}
 if(m.type==='status'){identified=true;paired=!!m.paired;if(m.label){label=m.label;await chrome.storage.local.set({label});}return;}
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
 if(m.type==='popup-status'){connect();reply({connected:connected&&identified,connecting:connected&&!identified,paired,label,error:lastError});return;}
 if(m.type==='popup-stop'){stopAll(true).then(()=>reply({ok:true}));return true;}
 if(m.type==='popup-pair'){
  if(!connected||!identified){reply({ok:false,error:connected?'Muon is connecting to this profile; try pairing again in a moment.':'Open Muon and set up the browser bridge first.'});return;}
  if(pairWaiter){reply({ok:false,error:'Pairing is already in progress.'});return;}
  const timer=setTimeout(()=>{if(pairWaiter){pairWaiter({ok:false,error:'Pairing timed out. Open Muon and try again.'});pairWaiter=null;}},5000);
  pairWaiter=result=>{clearTimeout(timer);reply(result);};send({type:'pair',label:String(m.label||''),channel});return true;
 }
});
chrome.debugger.onDetach.addListener((source,reason)=>{if(source.tabId==null)return;attached.delete(source.tabId);if(intentionalDetach.delete(source.tabId))return;send({type:'event',event:'detached',tabId:source.tabId,reason});});
chrome.tabs.onRemoved.addListener(tabId=>{attached.delete(tabId);ownedTabs.delete(tabId);clearCaptures(tabId);});
chrome.tabs.onUpdated.addListener((tabId,change)=>{if(change.url||change.status==='loading')clearCaptures(tabId);});
function before(message){return Object.assign(new Error(message),{notDispatched:true});}
function requireTab(value){if(!Number.isInteger(value))throw before('Select a browser tab first.');return value;}
function httpUrl(value){let u;try{u=new URL(String(value));}catch{throw before('Use a valid HTTP(S) URL.');}if(!['http:','https:'].includes(u.protocol))throw before('Only HTTP(S) pages can be controlled.');return u.href;}
async function tabInfo(tabId){try{return await chrome.tabs.get(tabId);}catch{throw before('The selected browser tab no longer exists.');}}
async function attach(tabId){const t=await tabInfo(tabId);httpUrl(t.url);if(!attached.has(tabId)){try{await chrome.debugger.attach({tabId},'1.3');attached.add(tabId);}catch(e){throw before('Could not attach to this tab: '+String(e?.message||e));}}return t;}
async function command(tabId,method,params={}){return chrome.debugger.sendCommand({tabId},method,params);}
async function evaluate(tabId,expression){const r=await command(tabId,'Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text||'Page script failed.');return r.result?.value;}
async function waitReady(tabId){const until=Date.now()+30000;while(Date.now()<until){const t=await tabInfo(tabId);if(t.status==='complete')return t;if(t.url?.startsWith('http'))try{const r=await chrome.scripting.executeScript({target:{tabId},func:()=>({url:location.href,ready:document.readyState})});if(r[0]?.result?.url===t.url&&['interactive','complete'].includes(r[0]?.result?.ready))return t;}catch{}await new Promise(r=>setTimeout(r,150));}throw new Error('The page did not become ready in time.');}
function clearCaptures(tabId){for(const [id,c] of captures)if(c.tabId===tabId)captures.delete(id);}
async function pageState(tabId){return evaluate(tabId,`(()=>{let h=2166136261;const s=(document.body?.innerText||'').slice(0,30000);for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return {url:location.href,width:innerWidth,height:innerHeight,scrollX,scrollY,textHash:h>>>0}})()`);}
async function capture(tabId){await clearOverlay(tabId);const state=await pageState(tabId);if(!state?.width||!state?.height)throw before('The browser viewport is unavailable.');const shot=await command(tabId,'Page.captureScreenshot',{format:'jpeg',quality:65,fromSurface:true});if(!shot.data||shot.data.length>3000000)throw before('The screenshot is too large for the browser bridge.');const id=crypto.randomUUID();captures.set(id,{tabId,state,at:Date.now(),image:shot.data});while(captures.size>8)captures.delete(captures.keys().next().value);return {captureId:id,tabId,url:state.url,width:state.width,height:state.height,observedAt:Date.now(),imageDataUrl:'data:image/jpeg;base64,'+shot.data};}
async function pixelsAt(data,state,points){const raw=atob(data),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));try{const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);return points.map(p=>{const x=Math.max(0,Math.min(bitmap.width-1,Math.round(p.x*bitmap.width/state.width))),y=Math.max(0,Math.min(bitmap.height-1,Math.round(p.y*bitmap.height/state.height)));const left=Math.max(0,x-8),top=Math.max(0,y-8),width=Math.min(17,bitmap.width-left),height=Math.min(17,bitmap.height-top);return ctx.getImageData(left,top,width,height).data;});}finally{bitmap.close();}}
async function ensurePixels(tabId,saved,points){const selected=points.filter((_p,i)=>i===0||i===points.length-1||i%Math.max(1,Math.floor(points.length/10))===0),shot=await command(tabId,'Page.captureScreenshot',{format:'jpeg',quality:65,fromSurface:true});const [beforePixels,afterPixels]=await Promise.all([pixelsAt(saved.image,saved.state,selected),pixelsAt(shot.data,saved.state,selected)]);for(let j=0;j<beforePixels.length;j++){const a=beforePixels[j],b=afterPixels[j];let different=0;for(let i=0;i<a.length;i+=4)if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>90)different++;if(different>Math.max(8,a.length/4*.08))throw before('Target pixels changed since capture; observe again.');}}
async function pointer(tabId,a,check){
 const started=performance.now();
 const saved=captures.get(String(a.captureId||''));if(!saved||saved.tabId!==tabId||Date.now()-saved.at>30000)throw before('Browser capture expired; observe the target again.');
 const state=await pageState(tabId);if(['url','width','height','scrollX','scrollY'].some(key=>state[key]!==saved.state[key]))throw before('Browser page or viewport changed; capture again.');
 const points=a.points;if(!Array.isArray(points)||points.length<(a.action==='click'?1:2)||points.length>500||!['click','drag','stroke'].includes(a.action))throw before('Use a click or a drag/stroke of 2-500 points.');
 const mapped=points.map(p=>{if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>1000||p.y<0||p.y>1000)throw before('Coordinates must be within the capture.');return {x:Math.min(state.width-1,p.x*(state.width-1)/1000),y:Math.min(state.height-1,p.y*(state.height-1)/1000)};});
 const stateEnd=performance.now();await ensurePixels(tabId,saved,mapped);const pixelsEnd=performance.now();check();
 const first=mapped[0];let last=first,down=false;
 try{check();await command(tabId,'Input.dispatchMouseEvent',{type:'mouseMoved',...first});check();await command(tabId,'Input.dispatchMouseEvent',{type:'mousePressed',...first,button:'left',buttons:1,clickCount:1});down=true;pressed.set(tabId,first);for(const p of mapped.slice(1)){check();last=p;pressed.set(tabId,p);await command(tabId,'Input.dispatchMouseEvent',{type:'mouseMoved',...p,button:'left',buttons:1});}check();}
 finally{if(down)try{await command(tabId,'Input.dispatchMouseEvent',{type:'mouseReleased',...last,button:'left',buttons:0,clickCount:1});}catch{}pressed.delete(tabId);clearCaptures(tabId);}
 const done=performance.now();return {dispatched:true,verified:false,points:mapped.length,timing:{stateMs:Math.round(stateEnd-started),pixelCheckMs:Math.round(pixelsEnd-stateEnd),inputMs:Math.round(done-pixelsEnd),totalMs:Math.round(done-started)}};
}
async function media(tabId,sampleMs,check){
 const read=()=>evaluate(tabId,`(()=>{const video=[...document.querySelectorAll('video')].sort((a,b)=>b.getBoundingClientRect().width*b.getBoundingClientRect().height-a.getBoundingClientRect().width*a.getBoundingClientRect().height)[0];const youtube=/(^|\\.)youtube\\.com$/.test(location.hostname);const ad=youtube?!!document.querySelector('.ad-showing,.ad-interrupting,.ytp-ad-player-overlay'):null;const channel=document.querySelector('ytd-video-owner-renderer #channel-name a, ytd-watch-metadata #channel-name a')?.textContent?.trim()||'';return {url:location.href,title:document.querySelector('ytd-watch-metadata h1')?.innerText?.trim()||document.title,channel,videoId:new URL(location.href).searchParams.get('v')||'',present:!!video,muted:video?.muted??null,paused:video?.paused??true,currentTime:video?.currentTime??0,readyState:video?.readyState??0,error:video?.error?.code??null,adPlaying:ad}})()`);
 const first=await read(),ms=Math.max(0,Math.min(3000,Number(sampleMs)||0));if(ms){await new Promise(r=>setTimeout(r,ms));check();}const second=ms?await read():first;const advancedBy=Math.max(0,second.currentTime-first.currentTime);return {...second,advancedBy,playing:ms>=1000&&advancedBy>=1&&!first.paused&&!second.paused&&first.readyState>=2&&second.readyState>=2&&first.error===null&&second.error===null&&first.adPlaying===false&&second.adPlaying===false&&!!first.videoId&&first.videoId===second.videoId&&first.url===second.url,observedAt:Date.now()};
}
async function overlay(tabId,x,y){
 try{await chrome.scripting.executeScript({target:{tabId},func:(left,top)=>{let el=document.getElementById('__muon_cursor');if(!el){el=document.createElement('div');el.id='__muon_cursor';el.textContent='✦ Muon';Object.assign(el.style,{position:'fixed',zIndex:'2147483647',pointerEvents:'none',font:'bold 12px system-ui',color:'white',background:'#7258f4',padding:'5px 8px',borderRadius:'12px 12px 12px 2px',boxShadow:'0 2px 12px #4932af88',transition:'left .16s ease, top .16s ease'});document.documentElement.appendChild(el);}el.style.left=Math.max(0,left)+'px';el.style.top=Math.max(0,top)+'px';el.style.display='block';clearTimeout(window.__muonCursorTimer);window.__muonCursorTimer=setTimeout(()=>{el.style.display='none';},1800);},args:[x,y]});}catch{}
}
async function clearOverlay(tabId){try{await chrome.scripting.executeScript({target:{tabId},func:()=>document.getElementById('__muon_cursor')?.remove()});}catch{}}
async function stopAll(user,cancelWork=user){if(cancelWork){for(const id of inflight.keys())cancelled.add(id);if(user)send({type:'event',event:'stopped'});await Promise.allSettled([...inflight.values()].filter(id=>id!=null).map(tabId=>command(tabId,'Runtime.terminateExecution')));}for(const tabId of [...attached]){const p=pressed.get(tabId);if(p)try{await command(tabId,'Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1});}catch{}pressed.delete(tabId);clearCaptures(tabId);intentionalDetach.add(tabId);try{await chrome.debugger.detach({tabId});}catch{}attached.delete(tabId);intentionalDetach.delete(tabId);await clearOverlay(tabId);}}
async function targetFor(tabId,role,name,allowDisabled=false){
 const ax=await command(tabId,'Accessibility.getFullAXTree');const matches=(ax.nodes||[]).filter(n=>!n.ignored&&n.role?.value===role&&n.name?.value===name&&n.backendDOMNodeId);
 if(matches.length!==1)throw before('MUON_TARGET_MISSING: Target missing or ambiguous.');const node=matches[0];
 const resolved=await command(tabId,'DOM.resolveNode',{backendNodeId:node.backendDOMNodeId});const objectId=resolved.object?.objectId;if(!objectId)throw before('MUON_TARGET_MISSING: Target is no longer available.');
 const info=await command(tabId,'Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){return {type:this.type||"",tag:this.tagName,disabled:!!this.disabled||this.getAttribute("aria-disabled")==="true"}}',returnByValue:true});
 if(info.result?.value?.type==='password')throw before('MUON_PASSWORD_FIELD: Enter passwords yourself.');if(info.result?.value?.disabled&&!allowDisabled)throw before('The target is disabled.');return {node,objectId};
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
 if(a.action==='fill'){
  const rich=await callOn(tabId,objectId,'function(){return !!this.isContentEditable}');
  if(rich){await callOn(tabId,objectId,'function(){this.focus();const range=document.createRange();range.selectNodeContents(this);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range)}');check();await command(tabId,'Input.insertText',{text:String(a.value??'')});return {dispatched:true,verified:false,method:'contenteditable'};}
  const setValue=()=>callOn(tabId,objectId,'function(v){this.focus();let p=this;while(p&&!Object.getOwnPropertyDescriptor(p,"value")?.set)p=Object.getPrototypeOf(p);const setter=p&&Object.getOwnPropertyDescriptor(p,"value").set;if(!setter)throw new Error("The observed target is not an editable value control.");setter.call(this,v);this.dispatchEvent(new Event("input",{bubbles:true}));this.dispatchEvent(new Event("change",{bubbles:true}));return {dispatched:true,verified:false}}',[String(a.value??'')]);
  if(!['textbox','searchbox','combobox','spinbutton'].includes(role))return setValue();
  const editable=await callOn(tabId,objectId,'function(){return typeof this.select==="function"&&typeof this.value==="string"&&!this.readOnly}');if(!editable){if(role==='spinbutton')return setValue();throw before('The observed target is not an editable value control.');}await callOn(tabId,objectId,'function(){this.focus();this.select()}');check();await command(tabId,'Input.insertText',{text:String(a.value??'')});return {dispatched:true,verified:false,method:'text-input'};
 }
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
 if(method==='navigate'){const url=httpUrl(a.url);await tabInfo(tabId);clearCaptures(tabId);check();await chrome.tabs.update(tabId,{url});const t=await waitReady(tabId);return {url:t.url,verified:t.url===url};}
 const tab=await attach(tabId);
 try{check();}catch(e){intentionalDetach.add(tabId);try{await chrome.debugger.detach({tabId});}catch{}attached.delete(tabId);intentionalDetach.delete(tabId);throw e;}
 if(method==='observe'){const text=await evaluate(tabId,'document.body ? document.body.innerText.slice(0,30000) : ""');const ax=await command(tabId,'Accessibility.getFullAXTree');const snapshot=(ax.nodes||[]).filter(n=>!n.ignored&&n.role?.value).map(n=>'- '+n.role.value+(n.name?.value?' '+JSON.stringify(n.name.value):'')).join('\n').slice(0,30000);return {url:tab.url,title:tab.title||'',text:text||'',snapshot,observedAt:Date.now()};}
 if(method==='capture')return capture(tabId);
 if(method==='pointer')return pointer(tabId,a,check);
 if(method==='media')return media(tabId,a.sampleMs,check);
 if(method==='mediaControl'){if(!['playMuted','pause'].includes(a.action))throw before('Unsupported media control.');clearCaptures(tabId);check();const result=await evaluate(tabId,`(async()=>{const v=[...document.querySelectorAll('video')].sort((a,b)=>b.getBoundingClientRect().width*b.getBoundingClientRect().height-a.getBoundingClientRect().width*a.getBoundingClientRect().height)[0];if(!v)throw new Error('No video element found');if(${JSON.stringify(a.action)}==='pause')v.pause();else{v.muted=true;await v.play();}return {dispatched:true,verified:false}})()`);return result;}
 if(method==='element'){const {node,objectId}=await targetFor(tabId,String(a.role||''),String(a.name||''),true);const box=await command(tabId,'DOM.getBoxModel',{backendNodeId:node.backendDOMNodeId});const q=box.model?.content;if(!q||q.length<8)throw before('The target has no visible position.');const info=await callOn(tabId,objectId,'function(){return {value:this.isContentEditable?this.innerText:typeof this.value==="string"?this.value:null,disabled:!!this.disabled||this.getAttribute("aria-disabled")==="true"}}'),selected=(node.properties||[]).find(p=>p.name==='selected')?.value?.value;return {...info,...(typeof selected==='boolean'?{selected}:{}),role:a.role,name:a.name,bounds:{x:Math.min(q[0],q[2],q[4],q[6]),y:Math.min(q[1],q[3],q[5],q[7]),width:Math.max(q[0],q[2],q[4],q[6])-Math.min(q[0],q[2],q[4],q[6]),height:Math.max(q[1],q[3],q[5],q[7])-Math.min(q[1],q[3],q[5],q[7])},url:tab.url,observedAt:Date.now()};}
 if(method==='act'){clearCaptures(tabId);return action(tabId,a,check);}
 if(method==='run'){if(typeof a.source!=='string'||a.source.length>50000)throw before('Provide a page script of at most 50,000 characters.');clearCaptures(tabId);const result=await evaluate(tabId,`(async()=>{${a.source}\n})()`);return {value:result??null,verified:false};}
 throw before('Unknown browser operation.');
}
