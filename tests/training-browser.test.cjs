const {test}=require('node:test');
const assert=require('node:assert/strict');
const {stableBrowserCapture,trainingBrowserTabs,resolveTrainingCanvaTab,waitForCreatedCanvaTab,observeCanvaSelection,prepareCanvaSelectionMove,compareCanvaSelectionMove}=require('../dist/worker/brain/training-browser.cjs');

test('selection movement requires the requested delta and unchanged geometry on the same viewport',()=>{
 const before={x:1060,y:247,width:212,height:69,viewportWidth:1536,viewportHeight:639,url:'https://example.test/design',tabId:12,profileId:'hey',zoom:'77%',observedAt:100},move={before,dx:-135,dy:0},after={...before,x:925,observedAt:101};
 assert.equal(compareCanvaSelectionMove(move,after).matches,true);assert.equal(compareCanvaSelectionMove(move,{...after,x:1060}).matches,false);assert.equal(compareCanvaSelectionMove(move,{...after,y:257}).matches,false);assert.equal(compareCanvaSelectionMove(move,{...after,width:220}).matches,false);
 for(const changed of [{...after,tabId:13},{...after,profileId:'hi'},{...after,url:'https://other.test/'},{...after,viewportHeight:695},{...after,zoom:'100%'},{...after,observedAt:99}])assert.throws(()=>compareCanvaSelectionMove(move,changed),/not comparable/);
});

test('a fresh browser capture waits for the debugger viewport to settle',async()=>{
 const heights=[695,639,639],browser={capture:async()=>({tabId:12,url:'https://example.test/',width:1536,height:heights.shift()})},result=await stableBrowserCapture(browser,AbortSignal.timeout(1000),async()=>{});assert.equal(result.capture.height,639);assert.equal(result.attempts,3);assert.equal(result.changed,true);
 let count=0;await assert.rejects(stableBrowserCapture({capture:async()=>({tabId:++count,url:'https://example.test/',width:1536,height:639})},AbortSignal.timeout(1000),async()=>{}),/target changed/);
 let height=0;await assert.rejects(stableBrowserCapture({capture:async()=>({tabId:12,url:'https://example.test/',width:1536,height:++height})},AbortSignal.timeout(1000),async()=>{}),/still changing/);
});

test('trainer tab inspection is read-only and filters to the requested site',async()=>{
 const calls=[],browser={listProfiles:async()=>[{id:'one',name:'hi',channel:'chrome',paired:true,connected:true},{id:'two',name:'hey',channel:'chrome',paired:true,connected:true},{id:'offline',name:'offline',paired:true,connected:false}],bridge:{request:async(id,method)=>{calls.push([id,method]);return id==='one'?[{id:1,url:'https://www.canva.com/design/one',title:'Canvas',active:false},{id:2,url:'https://private.example/',title:'Private',active:true}]:[{id:3,url:'https://www.canva.com.evil.example/',title:'Wrong',active:false}];}}};
 const result=await trainingBrowserTabs(browser,'https://www.canva.com');assert.deepEqual(calls,[['one','tabs'],['two','tabs']]);assert.equal(result.profiles[0].tabs.length,1);assert.equal(result.profiles[0].tabs[0].id,1);assert.deepEqual(result.profiles[1].tabs,[]);assert.equal(JSON.stringify(result).includes('Private'),false);await assert.rejects(trainingBrowserTabs(browser,'https://www.canva.com/design/one'),/only an HTTP/);
});
test('a restarted Canva tab is rebound only by a unique exact URL in the original paired profile',async()=>{
 const editing={profileId:'hey',tabId:12,designUrl:'https://www.canva.com/design/new/key/edit'},profiles=[{id:'hey',paired:true,connected:true},{id:'hi',paired:true,connected:true}],calls=[],browser={listProfiles:async()=>profiles,bridge:{request:async(id,method)=>{calls.push([id,method]);return [{id:23,url:editing.designUrl},{id:24,url:'https://www.canva.com/design/other/key/edit'}];}}};
 assert.deepEqual(await resolveTrainingCanvaTab(browser,editing,AbortSignal.timeout(1000)),{profileId:'hey',tabId:23,designUrl:editing.designUrl});assert.deepEqual(calls,[['hey','tabs']]);
 await assert.rejects(resolveTrainingCanvaTab({...browser,bridge:{request:async()=>[{id:23,url:editing.designUrl},{id:25,url:editing.designUrl}]}},editing,AbortSignal.timeout(1000)),/multiple tabs/);await assert.rejects(resolveTrainingCanvaTab({...browser,listProfiles:async()=>[{id:'hey',paired:true,connected:false}]},editing,AbortSignal.timeout(1000)),/not connected/);await assert.rejects(resolveTrainingCanvaTab({...browser,bridge:{request:async()=>[]}},editing,AbortSignal.timeout(1000)),/missing/);
});
test('Canva creation waits for a unique new editor URL instead of choosing an older tab',async()=>{
 let attempts=0;const browser={tabs:async()=>({tabs:[{id:1,profileId:'hey',url:'https://www.canva.com/design/old/key/edit'},{id:2,profileId:'hey',url:++attempts===1?'':'https://www.canva.com/design/new/key/edit'}]})};
 const result=await waitForCreatedCanvaTab(browser,{profileId:'hey',baselineTabIds:[1]},AbortSignal.timeout(2000),1000);assert.equal(attempts,2);assert.equal(result.tabs[1].id,2);
 const ambiguous={tabs:async()=>({tabs:[{id:2,profileId:'hey',url:'https://www.canva.com/design/new/key/edit'},{id:3,profileId:'hey',url:'https://www.canva.com/design/other/key/edit'}]})};await assert.rejects(waitForCreatedCanvaTab(ambiguous,{profileId:'hey',baselineTabIds:[1]},AbortSignal.timeout(2000),1000),/More than one/);
});
test('selected Canva geometry is derived from fresh same-tab controls and the frozen baseline',async()=>{
 const url='https://www.canva.com/design/new/key/edit',page={url,tabId:12,profileId:'hey',text:'Canvas\n100%\n',snapshot:'- button "Current color Bright red"\n- image "Vivid red, Heart"'},rect=(name,x,y)=>({name,role:'button',disabled:false,url,bounds:{x:x-5,y:y-5,width:10,height:10},observedAt:1000}),browser={observe:async()=>page,element:async a=>a.name.includes('top left')?rect(a.name,175,110):rect(a.name,325,260),capture:async()=>({url,tabId:12,width:1000,height:700})},baseline={width:200,height:200,centerX:200,viewportWidth:1000,viewportHeight:650,zoom:'100%'};
 const result=await observeCanvaSelection(browser,AbortSignal.timeout(1000),baseline);assert.equal(result.width,150);assert.equal(result.height,150);assert.equal(result.shiftX,50);assert.equal(result.meetsTrainingTransform,true);
 assert.equal((await observeCanvaSelection(browser,AbortSignal.timeout(1000),{...baseline,zoom:'75%'})).meetsTrainingTransform,false);
 await assert.rejects(observeCanvaSelection({...browser,capture:async()=>({url,tabId:99,width:1000,height:700})},AbortSignal.timeout(1000),baseline),/selected object or its editor changed/);
});
test('selection measurement rejects mixed viewport geometry and retries before using it',async()=>{
 const url='https://www.canva.com/design/new/key/edit',page={url,tabId:12,profileId:'hey',text:'100%',snapshot:''},rect=(name,x,y)=>({name,role:'button',disabled:false,url,observedAt:1000,bounds:{x:x-5,y:y-5,width:10,height:10}});let reads=0,shots=0;
 const browser={observe:async()=>page,capture:async()=>({url,tabId:12,width:1000,height:700,captureId:'shot-'+(++shots)}),element:async a=>{reads++;return a.name.includes('top left')?rect(a.name,175,reads===1?138:110):rect(a.name,325,260);}};
 const measured=await observeCanvaSelection(browser,AbortSignal.timeout(1000));assert.equal(measured.y,110);assert.equal(measured.height,150);assert.equal(shots,4);assert.equal(reads,8);
 let unstable=0;await assert.rejects(observeCanvaSelection({...browser,element:async a=>{unstable++;return a.name.includes('top left')?rect(a.name,175,unstable%4===1?138:110):rect(a.name,325,260);}},AbortSignal.timeout(1000)),/still changing/);
});
test('selection movement uses the current object bounds and a fresh capture',async()=>{
 const url='https://www.canva.com/design/new/key/edit',page={url,tabId:12,profileId:'hey',text:'100%',snapshot:'- button "Current color Bright red"\n- image "Vivid red, Heart"'},rect=(name,x,y)=>({name,role:'button',disabled:false,url,bounds:{x:x-5,y:y-5,width:10,height:10},observedAt:1000});let shots=0;
 const browser={observe:async()=>page,element:async a=>a.name.includes('top left')?rect(a.name,175,110):rect(a.name,325,260),capture:async()=>({captureId:'shot-'+(++shots),url,tabId:12,width:1000,height:700})};
 const prepared=await prepareCanvaSelectionMove(browser,{dx:60,dy:0},AbortSignal.timeout(1000),{width:200,height:200,centerX:200,viewportWidth:1000,viewportHeight:700});assert.equal(prepared.args.action,'drag');assert.equal(prepared.args.captureId,'shot-3');assert.equal(prepared.args.points.length,13);assert.ok(Math.abs(prepared.args.points[0].x-212.5/999*1000)<.001);assert.ok(Math.abs(prepared.args.points.at(-1).x-272.5/999*1000)<.001);assert.equal(prepared.capture.tabId,12);
 await assert.rejects(prepareCanvaSelectionMove(browser,{dx:0,dy:0},AbortSignal.timeout(1000)),e=>e.notDispatched);await assert.rejects(prepareCanvaSelectionMove({...browser,observe:async()=>({...page,snapshot:''})},{dx:60,dy:0},AbortSignal.timeout(1000),{}),/Select the training heart/);
});
