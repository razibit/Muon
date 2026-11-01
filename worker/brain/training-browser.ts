import {canvaSelectionGeometry,canvaZoom} from './training-evaluate';

/** A newly attached browser debugger can change the viewport asynchronously. */
export async function stableBrowserCapture(browser:any,signal:AbortSignal,wait=(ms:number)=>new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,ms);function done(){signal.removeEventListener('abort',abort);resolve();}function abort(){clearTimeout(timer);reject(signal.reason||new Error('Cancelled'));}signal.addEventListener('abort',abort,{once:true});})){
 let previous=await browser.capture(signal),changed=false;
 for(let attempt=2;attempt<=4;attempt++){
  signal.throwIfAborted();await wait(250);signal.throwIfAborted();const current=await browser.capture(signal);
  if(current.tabId!==previous.tabId||current.url!==previous.url)throw Object.assign(new Error('The captured browser target changed; inspect it again.'),{notDispatched:true});
  if(current.width===previous.width&&current.height===previous.height)return {capture:current,attempts:attempt,changed};
  changed=true;previous=current;
 }
 throw Object.assign(new Error('The browser viewport is still changing; capture again after it settles.'),{notDispatched:true});
}

/** Observe the selected Canva object using its accessible resize handles. */
export async function observeCanvaSelection(browser:any,signal:AbortSignal,baseline?:any){
 const page=await browser.observe({},signal),top=await browser.element({role:'button',name:'Resize selection from top left corner'},signal),bottom=await browser.element({role:'button',name:'Resize selection from bottom right corner'},signal),shot=await browser.capture(signal),bounds=canvaSelectionGeometry(top,bottom);
 if(!bounds||!page.url||page.url!==top.url||page.url!==shot.url||!Number.isSafeInteger(page.tabId)||shot.tabId!==page.tabId)throw Object.assign(new Error('The selected object or its editor changed; observe it again.'),{notDispatched:true});
 const redHeart=/^- image "(?:Bright red|Vivid red), Heart"$/m.test(String(page.snapshot||''))&&/^- button "Current color (?:Bright red|Vivid red)"$/m.test(String(page.snapshot||'')),zoom=canvaZoom(page);
 const sameView=!!baseline&&shot.width===baseline.viewportWidth&&(shot.height===baseline.viewportHeight||!!baseline.zoom&&zoom===baseline.zoom);
 return {...bounds,url:page.url,tabId:page.tabId,profileId:page.profileId,viewportWidth:shot.width,viewportHeight:shot.height,zoom,redHeart,observedAt:Date.now(),...(baseline?{widthRatio:bounds.width/baseline.width,heightRatio:bounds.height/baseline.height,shiftX:bounds.centerX-baseline.centerX,meetsTrainingTransform:!!(sameView&&redHeart&&bounds.width<=baseline.width*.9&&bounds.height<=baseline.height*.9&&bounds.centerX>=baseline.centerX+40)}:{})};
}

/** Resolve a move into fresh capture-relative points inside the selected object. */
export async function prepareCanvaSelectionMove(browser:any,args:any,signal:AbortSignal,baseline?:any){
 const before=(message:string)=>Object.assign(new Error(message),{notDispatched:true});
 if(!Number.isFinite(args.dx)||!Number.isFinite(args.dy)||Math.abs(args.dx)>300||Math.abs(args.dy)>300||Math.abs(args.dx)+Math.abs(args.dy)<1)throw before('Provide a nonzero selected-object move of at most 300 pixels per axis.');
 const selected=await observeCanvaSelection(browser,signal,baseline);if(baseline&&!selected.redHeart)throw before('Select the training heart before moving it.');
 const shot=await browser.capture(signal);if(shot.url!==selected.url||shot.tabId!==selected.tabId||shot.width!==selected.viewportWidth||shot.height!==selected.viewportHeight)throw before('The selected editor viewport changed; inspect it again.');
 // A point inside the left lobe avoids resize handles and the heart's notch.
 const start={x:selected.x+selected.width*.25,y:selected.y+selected.height*.35};
 const points=Array.from({length:13},(_,i)=>({x:(start.x+args.dx*i/12)/(shot.width-1)*1000,y:(start.y+args.dy*i/12)/(shot.height-1)*1000}));
 if(points.some(p=>p.x<0||p.x>1000||p.y<0||p.y>1000))throw before('The selected-object move leaves the captured viewport.');
 return {args:{action:'drag',captureId:shot.captureId,points},capture:{captureId:shot.captureId,tabId:shot.tabId,url:shot.url,width:shot.width,height:shot.height},selected};
}

/** Read only tabs for the explicitly requested origin from paired profiles. */
export async function trainingBrowserTabs(browser:any,rawOrigin:string,includeSubdomains=false){
 let requested:URL;try{requested=new URL(rawOrigin);}catch{throw new Error('Provide a valid website origin.');}
 if(!['http:','https:'].includes(requested.protocol)||requested.username||requested.password||requested.pathname!=='/'||requested.search||requested.hash)throw new Error('Provide only an HTTP(S) website origin.');
 const bridge=browser.bridge;if(!bridge)throw new Error('The browser bridge is unavailable.');
 const profiles=(await browser.listProfiles()).filter((profile:any)=>profile.paired&&profile.connected);
 const inspected=await Promise.all(profiles.map(async(profile:any)=>{
  try{
   const tabs=await bridge.request(profile.id,'tabs',{},AbortSignal.timeout(10000));
   const matched=(Array.isArray(tabs)?tabs:[]).filter((tab:any)=>{try{const url=new URL(tab.url),host=url.hostname.toLowerCase(),target=requested.hostname.toLowerCase();return url.protocol===requested.protocol&&url.port===requested.port&&(host===target||includeSubdomains&&host.endsWith('.'+target));}catch{return false;}}).map((tab:any)=>({id:tab.id,url:tab.url,title:tab.title||'',active:!!tab.active}));
   return {profileId:profile.id,name:profile.name,channel:profile.channel,tabs:matched,complete:true};
  }catch{return {profileId:profile.id,name:profile.name,channel:profile.channel,tabs:[],complete:false};}
 }));
 return {origin:requested.origin,profiles:inspected,complete:inspected.every((p:any)=>p.complete)};
}

/** Re-identify a training design after the browser assigns new tab IDs. */
export async function resolveTrainingCanvaTab(browser:any,editing:any,signal:AbortSignal){
 if(!editing||typeof editing.profileId!=='string'||typeof editing.designUrl!=='string'||!Number.isSafeInteger(editing.tabId))throw new Error('The saved Canva training target is incomplete.');
 const profile=(await browser.listProfiles()).find((p:any)=>p.id===editing.profileId&&p.paired&&p.connected);if(!profile||!browser.bridge)throw new Error('The original paired training profile is not connected.');
 const tabs=await browser.bridge.request(editing.profileId,'tabs',{},signal),matches=Array.isArray(tabs)?tabs.filter((t:any)=>Number.isSafeInteger(t.id)&&t.url===editing.designUrl):[];
 if(matches.length!==1)throw new Error('The saved Canva design is missing or open in multiple tabs in its original profile.');
 return {profileId:editing.profileId,tabId:matches[0].id,designUrl:editing.designUrl};
}

/** Wait only for the editor opened by the guarded creation exercise. */
export async function waitForCreatedCanvaTab(browser:any,training:any,signal:AbortSignal,timeoutMs=8000){
 const started=Date.now(),baseline=new Set<number>(training.baselineTabIds);
 for(;;){
  signal.throwIfAborted();const result=await browser.tabs(signal,false);if(!Array.isArray(result.tabs)||result.complete===false)throw new Error('The selected browser profile is unavailable.');
  const candidates=result.tabs.filter((t:any)=>{try{const u=new URL(t.url);return !baseline.has(t.id)&&t.profileId===training.profileId&&u.origin==='https://www.canva.com'&&/^\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/edit\/?$/.test(u.pathname);}catch{return false;}});
  if(candidates.length===1)return result;if(candidates.length>1)throw new Error('More than one new Canva editor appeared; inspect the tabs before choosing.');
  if(Date.now()-started>=timeoutMs)throw new Error('The new Canva editor did not finish loading; inspect the existing tabs before retrying.');
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(done,150);function done(){signal.removeEventListener('abort',abort);resolve();}function abort(){clearTimeout(timer);reject(signal.reason||new Error('Cancelled'));}signal.addEventListener('abort',abort,{once:true});});
 }
}
