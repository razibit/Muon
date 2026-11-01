const {test}=require('node:test');
const assert=require('node:assert/strict');
const {groundExplicitUrl,loadTrainingReferenceImage,tightenPlanSchema,validateMediaOutcome,validateGoalVerifications,validateReconciliationEvidence,validateDirectGoalCoverage,validateEffectReferences,validateReturnTypes,validateResourceTypes,validateRoutedIntent,plannerTools,validateAskNode,validateRequiredToolArgs}=require('../dist/worker/brain/model.cjs');
const {guardMessagingTraining,guardDocumentTraining,guardFileTraining,guardLayoutTraining,guardVisualTraining,guardCanvaTraining,boundBrowserProfile,ensureBoundBrowserProfile,selectBoundBrowserTab,openBoundCanvaTraining,restoreBrowserCheckpoint}=require('../dist/worker/brain/tools.cjs');
const {deriveLocalContract,prepareReusableFrame,localContractCompatible,localBindingsAuthorized}=require('../dist/worker/brain/local-contract.cjs');
const {validateGraph,validateDataflow}=require('../dist/worker/brain/graph.cjs');
const {appIdentityTerms,exactAppMatch,resolveResources,folderIdentityTerms,explicitBrowserProfile}=require('../dist/worker/brain/resources.cjs');
const {evaluateGrid,validateLessonEvidence,validateLessonEvidenceSet,canvaSelectionGeometry}=require('../dist/worker/brain/training-evaluate.cjs');
const {sameObservedUrl,observedNavigationEffects,observedTabSelectionEffects,observedCanvaCreationEffects}=require('../dist/worker/brain/verification.cjs');

test('a named browser profile is resolved before opening and cannot be replaced by a fresh profile',async()=>{
 const profiles=[{id:'old',name:'hi',channel:'chrome',connected:false},{id:'hey',name:'hey',channel:'chrome',connected:true},{id:'hi',name:'hi',channel:'chrome',connected:true}];
 const task={id:'t',request:'In Chrome profile hey, open https://example.com/',context:{},intent:{goal:{resources:[{id:'browser',kind:'browser',query:'Chrome profile hey',include:[],exclude:[]}],outcomes:[]}}};
 const tools={run:async(name)=>{assert.equal(name,'browser.profiles');return {profiles};}},store={call:async()=>{throw new Error('unexpected memory lookup');}};
 await resolveResources(task,tools,store,new AbortController().signal);
 assert.equal(task.context.resolvedBrowserProfileId,'hey');assert.equal(task.context.resources.browser.value.id,'hey');
 const ctx={facts:{context:task.context},request:task.request};assert.equal(boundBrowserProfile({requireExisting:false},ctx),'hey');
 assert.throws(()=>boundBrowserProfile({profileId:'hi'},ctx),e=>e.notDispatched);
 assert.throws(()=>boundBrowserProfile({}, {facts:{context:{}},request:task.request}),e=>e.notDispatched);
 assert.equal(boundBrowserProfile({requireExisting:false},{facts:{context:{}},request:'Open a public page'}),undefined);
 assert.equal(explicitBrowserProfile('Chrome profile hey','Open in Chrome profile hi'),undefined);
 assert.deepEqual(explicitBrowserProfile('Chrome','Open in Chrome profile hey',['hey']),{name:'hey',channel:'chrome'});
 assert.deepEqual(explicitBrowserProfile('Chrome profile hey already-open whiteboard','In Chrome profile hey use the board'),{name:'hey',channel:'chrome'});
 assert.deepEqual(explicitBrowserProfile('hey','In Chrome profile hey reload the board'),{name:'hey',channel:undefined});
 assert.equal(explicitBrowserProfile('Chrome profile hey already-open whiteboard','In Chrome profile hello use the board'),undefined);
 const unavailable=structuredClone(task);unavailable.context={};unavailable.request='Open in Chrome profile missing';unavailable.intent.goal.resources[0].query='Chrome profile missing';
 await assert.rejects(resolveResources(unavailable,tools,store,new AbortController().signal),e=>e.code==='RESOURCE_REQUIRED'&&e.notDispatched);
 const duplicate=structuredClone(task);duplicate.context={};duplicate.request='Open in Chrome profile hi';duplicate.intent.goal.resources[0].query='Chrome profile hi';await resolveResources(duplicate,tools,store,new AbortController().signal);assert.equal(duplicate.context.resolvedBrowserProfileId,'hi');
 const included=structuredClone(task);included.context={};included.intent.goal.resources[0].query='Chrome';included.intent.goal.resources[0].include=['hey'];await resolveResources(included,tools,store,new AbortController().signal);assert.equal(included.context.resolvedBrowserProfileId,'hey');
});
test('Canva creation can only click the new-whiteboard control in the designated profile',async()=>{
 const c={profileId:'hey',homeTabId:11,baselineTabIds:[10,11]},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{lessonId:'lesson-08',environment:'live',canvaCreation:c}}}},browser={sessionInfo:{mode:'muon',profileId:'hey',tabId:11},observe:async()=>({url:'https://www.canva.com/'}),tabs:async()=>({tabs:[{id:10},{id:12}]})};
 const create={role:'link',name:'Whiteboard Create new (opens in a new tab or window)',action:'click'};
 await guardCanvaTraining('browser.open',{url:'https://www.canva.com/'},ctx,browser,'write');await guardCanvaTraining('browser.act',create,ctx,browser,'write');await guardCanvaTraining('browser.select',{tabId:12,profileId:'hey'},ctx,browser,'write');
 const byIndex={index:1};await guardCanvaTraining('browser.select',byIndex,ctx,browser,'write');assert.deepEqual(byIndex,{tabId:12});
 for(const [tool,args,view] of [['browser.select',{tabId:10},browser],['browser.select',{index:0},browser],['browser.act',{...create,name:'Meta'},browser],['browser.run',{},browser],['screen.input',{},browser],['browser.act',create,{...browser,sessionInfo:{...browser.sessionInfo,tabId:10}}],['browser.act',create,{...browser,sessionInfo:{...browser.sessionInfo,profileId:'hi'}}],['browser.act',create,{...browser,observe:async()=>({url:'https://www.canva.com/design/existing/edit'})}]])await assert.rejects(guardCanvaTraining(tool,args,ctx,view,'write'),e=>e.notDispatched);
 const task={context:{training:{lessonId:'lesson-08',canvaCreation:c}}},result={url:'https://www.canva.com/design/new-id/edit-key/edit',profileId:'hey',tabId:12};
 assert.equal(validateLessonEvidence(task,'new-design',{tool:'browser.observe',content:result}),true);
 for(const patch of [{tabId:10},{profileId:'hi'},{url:'https://www.canva.com/'},{securityChallenge:true}])assert.equal(validateLessonEvidence(task,'new-design',{tool:'browser.observe',content:{...result,...patch}}),false);
 task.context.unverified=[{id:'click',step:3,tool:'browser.act',args:create}];const tabs={tabs:[{id:12,profileId:'hey',url:result.url}]};assert.deepEqual(observedCanvaCreationEffects(task,4,result,tabs),['click']);
 assert.deepEqual(observedCanvaCreationEffects(task,3,result,tabs),[]);assert.deepEqual(observedCanvaCreationEffects(task,4,{...result,tabId:10},tabs),[]);assert.deepEqual(observedCanvaCreationEffects(task,4,result,{tabs:[...tabs.tabs,{id:13,profileId:'hey',url:result.url}]}),[]);
});
test('Canva drawing stays in the new editor and pointer input stays inside its canvas',async()=>{
 const designUrl='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:12,designUrl},capture={captureId:'capture',tabId:12,url:designUrl,width:1000,height:1000},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{lessonId:'lesson-08',environment:'live',canvaEditing:editing,canvaCapture:capture}}}},browser={sessionInfo:{mode:'muon',profileId:'hey',tabId:12},observe:async()=>({url:designUrl}),element:async({role})=>({bounds:role==='main'?{x:100,y:100,width:800,height:800}:{x:0,y:100,width:99,height:800}})};
 await guardCanvaTraining('browser.select',{tabId:12},ctx,browser,'write');await guardCanvaTraining('browser.act',{action:'click',role:'tab',name:'Elements'},ctx,browser,'write');await guardCanvaTraining('browser.pointer',{captureId:'capture',action:'click',points:[{x:500,y:500}]},ctx,browser,'write');
 await guardCanvaTraining('browser.pointer',{captureId:'capture',action:'click',points:[{x:50,y:500}]},ctx,browser,'write');await assert.rejects(guardCanvaTraining('browser.pointer',{captureId:'capture',action:'drag',points:[{x:50,y:500},{x:500,y:500}]},ctx,browser,'write'),e=>e.notDispatched);
 editing.resizeMoveBaseline={width:200,height:200};await assert.rejects(guardCanvaTraining('browser.act',{action:'click',role:'button',name:'Add Heart graphic to the canvas'},ctx,browser,'write'),e=>e.notDispatched);await assert.rejects(guardCanvaTraining('browser.pointer',{captureId:'capture',action:'stroke',points:[{x:500,y:500},{x:600,y:600}]},ctx,browser,'write'),e=>e.notDispatched);delete editing.resizeMoveBaseline;
 for(const [tool,args,view] of [['browser.select',{tabId:10},browser],['browser.act',{action:'click',role:'button',name:'Share'},browser],['browser.run',{},browser],['browser.pointer',{captureId:'capture',action:'click',points:[{x:20,y:20}]},browser],['browser.pointer',{captureId:'stale',action:'click',points:[{x:500,y:500}]},browser],['browser.act',{action:'click',role:'button',name:'Draw'},{...browser,observe:async()=>({url:'https://www.canva.com/design/old/key/edit'})}]])await assert.rejects(guardCanvaTraining(tool,args,ctx,view,'write'),e=>e.notDispatched);
 const task={context:{training:{lessonId:'lesson-08',canvaEditing:editing}}},evidence={tool:'browser.capture',content:{...capture}};assert.equal(validateLessonEvidence(task,'heart-visible',evidence),true);assert.equal(validateLessonEvidence(task,'heart-visible',{...evidence,content:{...capture,tabId:10}}),false);
});
test('Canva resize assessment requires smaller geometry, rightward movement, color and the same viewport',()=>{
 const url='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:12,designUrl:url,resizeMoveBaseline:{x:100,y:100,width:200,height:200,centerX:200,centerY:200,viewportWidth:1000,viewportHeight:700}},task={context:{training:{lessonId:'lesson-08',canvaEditing:editing}}};
 const corner=(name,x,y)=>({tool:'browser.element',content:{role:'button',name,disabled:false,url,bounds:{x:x-5,y:y-5,width:10,height:10},observedAt:1000}});
 const top=corner('Resize selection from top left corner',175,110),bottom=corner('Resize selection from bottom right corner',325,260),shot={tool:'browser.capture',content:{tabId:12,url,width:1000,height:700,observedAt:1001}},color={tool:'browser.observe',content:{profileId:'hey',tabId:12,url,securityChallenge:false,observedAt:1002,snapshot:'- button "Current color Bright red"\n- image "Vivid red, Heart"'}};
 const evidence={'selection-top-left':top,'selection-bottom-right':bottom,'heart-visible':shot,'heart-color':color};
 for(const [criterion,item] of Object.entries(evidence))assert.equal(validateLessonEvidence(task,criterion,item),true,criterion);
 assert.deepEqual(canvaSelectionGeometry(top.content,bottom.content),{x:175,y:110,width:150,height:150,centerX:250,centerY:185});assert.equal(validateLessonEvidenceSet(task,evidence),true);
 assert.equal(validateLessonEvidenceSet(task,{...evidence,'selection-bottom-right':corner('Resize selection from bottom right corner',375,310)}),false);
 assert.equal(validateLessonEvidenceSet(task,{...evidence,'selection-top-left':corner('Resize selection from top left corner',100,110),'selection-bottom-right':corner('Resize selection from bottom right corner',250,260)}),false);
 assert.equal(validateLessonEvidenceSet(task,{...evidence,'heart-visible':{...shot,content:{...shot.content,width:900}}}),false);
 const zoomTask=structuredClone(task);zoomTask.context.training.canvaEditing.resizeMoveBaseline.zoom='100%';const newHeight={...shot,content:{...shot.content,height:650}},zoomColor={...color,content:{...color.content,text:'Canvas\n100%\n'}};
 assert.equal(validateLessonEvidenceSet(zoomTask,{...evidence,'heart-visible':newHeight,'heart-color':zoomColor}),true);assert.equal(validateLessonEvidenceSet(zoomTask,{...evidence,'heart-visible':newHeight,'heart-color':{...zoomColor,content:{...zoomColor.content,text:'Canvas\n75%\n'}}}),false);
 assert.equal(validateLessonEvidence(task,'heart-color',{...color,content:{...color.content,snapshot:'- image "Blue, Heart"'}}),false);
 assert.equal(validateLessonEvidence(task,'selection-top-left',{...top,content:{...top.content,url:'https://www.canva.com/design/old/key/edit'}}),false);
});
test('Canva persistence training reloads only its saved training editor',async()=>{
 const url='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:12,designUrl:url,exercise:'persistence'},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{lessonId:'lesson-08',environment:'live',canvaEditing:editing}}}},page={url,profileId:'hey',tabId:12,securityChallenge:false,snapshot:'- menuitem "All changes saved"\n- image "Vivid red, Heart"'},browser={sessionInfo:{mode:'muon',profileId:'hey',tabId:12},observe:async()=>page};
 await guardCanvaTraining('browser.navigate',{url},ctx,browser,'write');await assert.rejects(guardCanvaTraining('browser.navigate',{url:'https://www.canva.com/design/old/key/edit'},ctx,browser,'write'),e=>e.notDispatched);await assert.rejects(guardCanvaTraining('browser.act',{action:'click',role:'button',name:'Add Heart graphic to the canvas'},ctx,browser,'write'),e=>e.notDispatched);await assert.rejects(guardCanvaTraining('browser.navigate',{url},ctx,{...browser,observe:async()=>({...page,snapshot:'- menuitem "Saving"'})},'write'),e=>e.notDispatched);
 const task={context:{training:{lessonId:'lesson-08',canvaEditing:editing}}};assert.equal(validateLessonEvidence(task,'persisted-heart',{tool:'browser.observe',content:page}),true);assert.equal(validateLessonEvidence(task,'persisted-heart',{tool:'browser.observe',content:{...page,snapshot:'- menuitem "All changes saved"'}}),false);
});
test('logo training confines native drawing and requires a recorded stroke for assessment',async()=>{
 const url='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:12,designUrl:url,exercise:'logo',reference:{sha256:'pinned'}},capture={captureId:'capture',tabId:12,url,width:1000,height:1000},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{lessonId:'lesson-09',environment:'live',canvaEditing:editing,canvaCapture:capture}}}},browser={sessionInfo:{mode:'muon',profileId:'hey',tabId:12},observe:async()=>({url}),element:async()=>({bounds:{x:100,y:100,width:800,height:800}})};
 await guardCanvaTraining('browser.pointer',{captureId:'capture',action:'stroke',points:[{x:500,y:500},{x:600,y:600}]},ctx,browser,'write');
 for(const [tool,args] of [['browser.act',{action:'click',role:'tab',name:'Uploads'}],['browser.act',{action:'upload',role:'button',name:'Add image'}],['browser.act',{action:'click',role:'button',name:'Meta logo graphic'}],['browser.run',{}]])await assert.rejects(guardCanvaTraining(tool,args,ctx,browser,'write'),e=>e.notDispatched);
 const task={context:{training:{lessonId:'lesson-09',canvaEditing:editing},completedEffects:[]}},page={tool:'browser.observe',content:{url,profileId:'hey',tabId:12,snapshot:'- menuitem "All changes saved"'}},shot={tool:'browser.capture',content:capture};assert.equal(validateLessonEvidence(task,'logo-native',page),false);task.context.completedEffects.push({tool:'browser.pointer',args:{action:'stroke'}});assert.equal(validateLessonEvidence(task,'logo-native',page),true);assert.equal(validateLessonEvidence(task,'logo-native',{...page,content:{...page.content,snapshot:'- menuitem "Saving"'}}),false);assert.equal(validateLessonEvidence(task,'logo-reference',shot),true);assert.equal(validateLessonEvidence(task,'logo-visible',{...shot,content:{...capture,tabId:10}}),false);
});
test('stroke selection practice permits only selecting the isolated canvas object',async()=>{
 const url='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:12,designUrl:url,exercise:'select-stroke'},capture={captureId:'capture',tabId:12,url,width:1000,height:1000},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{lessonId:'lesson-09',environment:'live',canvaEditing:editing,canvaCapture:capture}}}},browser={sessionInfo:{mode:'muon',profileId:'hey',tabId:12},observe:async()=>({url}),element:async()=>({bounds:{x:100,y:100,width:800,height:800}})};
 await guardCanvaTraining('browser.act',{action:'click',role:'button',name:'Select'},ctx,browser,'write');await guardCanvaTraining('browser.pointer',{captureId:'capture',action:'click',points:[{x:500,y:500}]},ctx,browser,'write');
 for(const [tool,args] of [['browser.act',{action:'click',role:'button',name:'Draw'}],['browser.act',{action:'fill',role:'textbox',name:'Text',value:'changed'}],['browser.pointer',{captureId:'capture',action:'stroke',points:[{x:500,y:500},{x:600,y:600}]}]])await assert.rejects(guardCanvaTraining(tool,args,ctx,browser,'write'),e=>e.notDispatched);
 const task={context:{training:{lessonId:'lesson-09',canvaEditing:editing}}},selection={tool:'browser.selection',content:{profileId:'hey',tabId:12,url,x:100,y:120,width:200,height:150,observedAt:1000}},shot={tool:'browser.capture',content:capture};assert.equal(validateLessonEvidence(task,'selection-bounds',selection),true);assert.equal(validateLessonEvidence(task,'selection-visible',shot),true);assert.equal(validateLessonEvidence(task,'selection-bounds',{...selection,content:{...selection.content,tabId:99}}),false);assert.equal(validateLessonEvidence(task,'selection-bounds',{...selection,content:{...selection.content,width:0}}),false);
});
test('the official reference supplied to the model must remain the pinned local JPEG',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),root=fs.mkdtempSync(path.join(os.tmpdir(),'muon-reference-')),folder=path.join(root,'user-data','training-references');fs.mkdirSync(folder,{recursive:true});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(folder,'reference.jpg'),data=Buffer.from([0xff,0xd8,0xff,1,2,3]),url='https://www.meta.com/brand/resources/meta/company-brand/',sha256=crypto.createHash('sha256').update(data).digest('hex');fs.writeFileSync(file,data);const reference={file,url,sha256,rubric:['shape']};
 assert.match(loadTrainingReferenceImage(reference,root).imageDataUrl,/^data:image\/jpeg;base64,/);assert.equal(loadTrainingReferenceImage(undefined,root),undefined);assert.throws(()=>loadTrainingReferenceImage({...reference,sha256:'wrong'},root),/changed/);const outside=path.join(root,'outside.jpg');fs.writeFileSync(outside,data);assert.throws(()=>loadTrainingReferenceImage({...reference,file:outside},root),/unavailable/);
});
test('selecting a named profile tab connects that paired profile without opening or focusing a tab',async()=>{
 const calls=[],browser={sessionInfo:{mode:'',profileId:''},listProfiles:async()=>[{id:'hey',paired:true,connected:true,channel:'chrome'}],connect:async(...args)=>{calls.push(['connect',args[3].profileId]);browser.sessionInfo={mode:'muon',profileId:'hey'};},tabs:async()=>({tabs:[{id:11}]}),select:async(_i,_s,id,profile)=>{calls.push(['select',id,profile]);return {tabId:id};}},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey'}}};
 assert.equal((await selectBoundBrowserTab(browser,{tabId:11},ctx)).tabId,11);assert.deepEqual(calls,[['connect','hey'],['select',11,'hey']]);
 await assert.rejects(selectBoundBrowserTab(browser,{tabId:12},ctx),e=>e.notDispatched);await assert.rejects(selectBoundBrowserTab(browser,{tabId:11,profileId:'hi'},ctx),e=>e.notDispatched);
});
test('a bound browser session reconnects only the requested paired and connected profile',async()=>{
 const calls=[],browser={sessionInfo:{mode:'',profileId:''},listProfiles:async()=>[{id:'hey',paired:true,connected:true,channel:'chrome'},{id:'hi',paired:true,connected:true,channel:'chrome'}],connect:async(_profile,channel,_signal,options)=>{calls.push({channel,options});browser.sessionInfo={mode:'muon',profileId:options.profileId};}};
 await ensureBoundBrowserProfile(browser,'hey',new AbortController().signal);assert.equal(calls.length,1);assert.equal(calls[0].options.profileId,'hey');assert.equal(calls[0].options.scopeProfile,true);await ensureBoundBrowserProfile(browser,'hey',new AbortController().signal);assert.equal(calls.length,1);
 await assert.rejects(ensureBoundBrowserProfile(browser,'missing',new AbortController().signal),e=>e.notDispatched);assert.equal(calls.length,1);
});
test('opening a training editor reuses its exact observed tab without navigating or creating a tab',async()=>{
 const url='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:12,designUrl:url,exercise:'logo'},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{lessonId:'lesson-09',environment:'live',canvaEditing:editing}}}},calls=[],browser={sessionInfo:{mode:'muon',profileId:'hey',tabId:12},listProfiles:async()=>[],connect:async()=>{throw Error('unexpected connection');},tabs:async()=>({tabs:[{id:12,profileId:'hey',url}]}),select:async(_index,_signal,id,profile)=>calls.push({id,profile}),observe:async()=>({url}),element:async()=>({})};
 await guardCanvaTraining('browser.open',{url,profileId:'hey'},ctx,browser,'write');assert.deepEqual(await openBoundCanvaTraining(browser,{url,profileId:'hey'},ctx),{profileId:'hey',tabId:12,url,reused:true,verified:false});assert.deepEqual(calls,[{id:12,profile:'hey'}]);
 for(const args of [{url:'https://www.canva.com/design/other/key/edit'},{url,profileId:'hi'},{url,requireExisting:false}])await assert.rejects(openBoundCanvaTraining(browser,args,ctx),e=>e.notDispatched);
 await assert.rejects(openBoundCanvaTraining({...browser,tabs:async()=>({tabs:[{id:12,profileId:'hey',url:'https://www.canva.com/'}]})},{url},ctx),e=>e.notDispatched);editing.exercise='persistence';await assert.rejects(openBoundCanvaTraining(browser,{url},ctx),e=>e.notDispatched);
});
test('a browser checkpoint restores only its last unambiguous tab after a restart',async()=>{
 const browser={sessionInfo:{connected:false,mode:'',profileId:''},listProfiles:async()=>[{id:'hey',paired:true,connected:true,channel:'chrome'}],connect:async()=>{browser.sessionInfo={connected:true,mode:'muon',profileId:'hey'};},tabs:async()=>({tabs:[{id:11}]}),select:async(_i,_s,id,profile)=>({tabId:id,profileId:profile})};
 const ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',completedEffects:[{tool:'browser.select',args:{profileId:'hey',tabId:11}}]}}};
 assert.deepEqual(await restoreBrowserCheckpoint(browser,ctx),{profileId:'hey',tabId:11});assert.equal(await restoreBrowserCheckpoint(browser,ctx),null);
 browser.sessionInfo={connected:false,mode:'',profileId:''};ctx.facts.pendingAction={tool:'browser.open'};assert.equal(await restoreBrowserCheckpoint(browser,ctx),null);
 delete ctx.facts.pendingAction;ctx.facts.context.completedEffects.push({tool:'browser.navigate',args:{url:'https://example.com/'}});assert.equal(await restoreBrowserCheckpoint(browser,ctx),null);
});
test('a rebound Canva checkpoint checks the new URL and profile again before selecting it',async()=>{
 const url='https://www.canva.com/design/new/key/edit',editing={profileId:'hey',tabId:23,designUrl:url,rebind:{previousTabId:12,tabId:23,profileId:'hey',designUrl:url}},ctx={signal:new AbortController().signal,facts:{context:{resolvedBrowserProfileId:'hey',training:{canvaEditing:editing},completedEffects:[{tool:'browser.select',args:{profileId:'hey',tabId:12}}]}}},calls=[],browser={sessionInfo:{connected:false,mode:'',profileId:''},listProfiles:async()=>[{id:'hey',paired:true,connected:true,channel:'chrome'}],connect:async()=>{browser.sessionInfo={connected:true,mode:'muon',profileId:'hey',tabId:null};},tabs:async()=>({tabs:[{id:23,profileId:'hey',url}]}),select:async(_i,_s,id,profile)=>{calls.push({id,profile});browser.sessionInfo.tabId=id;}};
 assert.deepEqual(await restoreBrowserCheckpoint(browser,ctx),{profileId:'hey',tabId:23});assert.deepEqual(calls,[{id:23,profile:'hey'}]);assert.equal(await restoreBrowserCheckpoint(browser,ctx),null);
 browser.sessionInfo.tabId=null;browser.tabs=async()=>({tabs:[{id:23,profileId:'hey',url:'https://www.canva.com/design/other/key/edit'}]});await assert.rejects(restoreBrowserCheckpoint(browser,ctx),e=>e.notDispatched);
});

test('a passing playback assessment cannot override paused, ad, wrong ID or missing mute evidence',()=>{
 const task={request:'Open https://www.youtube.com/watch?v=abc',context:{training:{lessonId:'lesson-02'}},intent:{goal:{outcomes:['videoId','title','channel'].map((field,i)=>({check:{tool:'browser.media',field,op:'equals',value:['abc','Title','Channel'][i]}}))}}};
 const evidence={tool:'browser.media',content:{videoId:'abc',title:'Title',channel:'Channel',muted:true,playing:true,paused:false,advancedBy:1.5,adPlaying:false,error:null}};
 assert.equal(validateLessonEvidence(task,'video-identity',evidence),true);assert.equal(validateLessonEvidence(task,'muted-playback',evidence),true);
 assert.equal(validateLessonEvidence({...task,request:'Open https://www.youtube.com/watch?v=abc.'},'video-identity',evidence),true);
 for(const patch of [{playing:false},{paused:true},{muted:false},{adPlaying:true},{error:4},{advancedBy:0.5}])assert.equal(validateLessonEvidence(task,'muted-playback',{...evidence,content:{...evidence.content,...patch}}),false);
 assert.equal(validateLessonEvidence(task,'video-identity',{...evidence,content:{...evidence.content,videoId:'wrong'}}),false);
});
test('Notepad evidence requires exact text in the same isolated window',()=>{
 const task={context:{training:{lessonId:'lesson-03',trainingDocument:'C:\\Training\\Muon-Training-0123456789abcdef0123456789abcdef.txt',criteria:['isolated-notepad-document','exact-text']}},intent:{goal:{outcomes:[{check:{tool:'windows.readControl',field:'value',op:'equals',value:'expected'}}]}}};
 const window={tool:'windows.inspect',content:{title:'Muon-Training-0123456789abcdef0123456789abcdef.txt - Notepad',handle:12,pid:34}},control={tool:'windows.readControl',content:{handle:12,pid:34,controlType:'Document',enabled:true,value:'expected'}};
 assert.equal(validateLessonEvidence(task,'isolated-notepad-document',window),true);assert.equal(validateLessonEvidence(task,'exact-text',control),true);
 assert.equal(validateLessonEvidence(task,'exact-text',{...control,content:{...control.content,value:'wrong'}}),false);
 assert.equal(validateLessonEvidenceSet(task,{'isolated-notepad-document':window,'exact-text':control}),true);
 assert.equal(validateLessonEvidenceSet(task,{'isolated-notepad-document':window,'exact-text':{...control,content:{...control.content,handle:99}}}),false);
});
test('file exercise evidence checks the requested paths, contents and removed source',()=>{
 const task={context:{training:{lessonId:'lesson-04',trainingFolder:'C:\\Training',fileCriteria:{source:'draft.txt',destination:'archive.txt',text:'hello'}}}};
 const destination={tool:'files.inspect',content:{path:'C:\\Training\\archive.txt',exists:true,isFile:true,text:'hello'}},source={tool:'files.inspect',content:{path:'C:\\Training\\draft.txt',exists:false,isFile:false}};
 assert.equal(validateLessonEvidence(task,'renamed-file',destination),true);assert.equal(validateLessonEvidence(task,'source-removed',source),true);
 assert.equal(validateLessonEvidence(task,'renamed-file',{...destination,content:{...destination.content,text:'wrong'}}),false);
 assert.equal(validateLessonEvidence(task,'source-removed',{...source,content:{...source.content,exists:true}}),false);
 assert.equal(validateLessonEvidence(task,'renamed-file',{...destination,content:{...destination.content,path:'C:\\Other\\archive.txt'}}),false);
});
test('layout evidence requires each intended window at its frozen bounds',()=>{
 const window={id:'window-1',handle:12,pid:34,title:'Muon Layout',bounds:[0,0,960,510]},task={context:{training:{lessonId:'lesson-05',layoutWindows:[window]}}};
 const evidence={tool:'windows.inspect',content:{handle:12,pid:34,title:'Muon Layout',bounds:[0,0,960,510]}};
 assert.equal(validateLessonEvidence(task,'window-1',evidence),true);assert.equal(validateLessonEvidence(task,'window-1',{...evidence,content:{...evidence.content,bounds:[0,0,959,510]}}),false);assert.equal(validateLessonEvidence(task,'window-1',{...evidence,content:{...evidence.content,pid:35}}),false);
});
test('visual lesson evidence binds the screenshot and receipt to its fixture',()=>{
 const visualFixture={handle:11,pid:22,title:'Muon Visual Fixture abc',receiptPath:'C:\\training\\receipt.txt'},task={context:{training:{lessonId:'lesson-06',visualFixture}}};
 const capture={tool:'screen.capture',content:{handle:11,width:640,height:400,bounds:[0,0,640,400]}},receipt={tool:'files.inspect',content:{path:visualFixture.receiptPath,exists:true,isFile:true,text:'clicked'}};
 assert.equal(validateLessonEvidence(task,'window-screenshot',capture),true);assert.equal(validateLessonEvidence(task,'visual-click',receipt),true);
 assert.equal(validateLessonEvidence(task,'window-screenshot',{...capture,content:{...capture.content,handle:99}}),false);assert.equal(validateLessonEvidence(task,'visual-click',{...receipt,content:{...receipt.content,text:'other'}}),false);
});
test('drag lesson requires a drop receipt and a screenshot of its own fixture',()=>{
 const visualFixture={handle:11,pid:22,title:'Muon Drag Fixture abc',receiptPath:'C:\\training\\receipt.txt'},task={context:{training:{lessonId:'lesson-07',visualFixture}}};
 const capture={tool:'screen.capture',content:{handle:11,width:640,height:400,bounds:[0,0,640,400]}},receipt={tool:'files.inspect',content:{path:visualFixture.receiptPath,exists:true,isFile:true,text:'dropped'}};
 assert.equal(validateLessonEvidence(task,'window-screenshot',capture),true);assert.equal(validateLessonEvidence(task,'drag-receipt',receipt),true);
 assert.equal(validateLessonEvidence(task,'drag-receipt',{...receipt,content:{...receipt.content,text:'clicked'}}),false);assert.equal(validateLessonEvidence(task,'window-screenshot',{...capture,content:{...capture.content,handle:99}}),false);
});
const {toolSchemas}=require('../dist/worker/brain/tool-contracts.cjs');
const {rankCandidateKeys,inheritRevisionScores,Retriever}=require('../dist/worker/brain/retrieval.cjs');

test('retrieval keeps verified candidates visible despite many failed graph revisions',()=>{
 const procedures=Array.from({length:8},(_,i)=>({id:'failed',version:i+1,status:'candidate'}));
 procedures.push({id:'learned',version:2,status:'verified'},{id:'other',version:1,status:'candidate'},{id:'obsolete',version:1,status:'stale'});
 const scores=new Map(procedures.map((p,i)=>[`${p.id}@${p.version}`,1-i/20]));
 const keys=rankCandidateKeys(procedures,scores);
 assert.ok(keys.includes('learned@2'));assert.equal(keys.filter(k=>k.startsWith('failed@')).length,2);assert.ok(keys.includes('other@1'));assert.ok(!keys.includes('obsolete@1'));
});
test('new revisions with the same retrieval text inherit relevance immediately',()=>{
 const procedures=[{id:'one',version:1,title:'File',description:'Rename'},{id:'one',version:2,title:'File',description:'Rename'},{id:'one',version:3,title:'Other',description:'Rename'},{id:'two',version:1,title:'File',description:'Rename'}],scores=new Map([['one@1',0.7]]);
 inheritRevisionScores(procedures,scores);assert.equal(scores.get('one@2'),0.7);assert.equal(scores.has('one@3'),false);assert.equal(scores.has('two@1'),false);
});
test('fixture candidates cannot crowd live procedures out of retrieval',async()=>{
 const fixture=Array.from({length:12},(_,i)=>({id:'fixture'+i,version:1,title:'same',description:'same',status:'candidate',trainingEnvironment:'fixture'})),live={id:'live',version:1,title:'same',description:'same',status:'verified'},all=[...fixture,live],store={call:async(op,args)=>op==='catalog'?all:op==='search'?all.map(p=>p.id+'@1'):op==='candidates'?args.keys.map(key=>all.find(p=>p.id+'@1'===key)):[]};
 const retriever=new Retriever(store,'',true);assert.deepEqual((await retriever.search('same')).map(p=>p.id),['live']);assert.ok((await retriever.search('same',true)).some(p=>p.id.startsWith('fixture')));await retriever.close();
});

test('a newly planned continuation cannot reference observations from another frame',()=>{
 const base={id:'dataflow',version:1,title:'Check',description:'Check',inputs:[],outputs:[],entry:'check',nodes:[{id:'check',kind:'verify',label:'Check',condition:{ref:'locals.mediaInitial.title',op:'contains',value:'Title'},message:'Wrong',next:'done'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]};
 assert.throws(()=>validateDataflow(validateGraph(base)),/unbound local mediaInitial/);
 const valid={...base,entry:'observe',nodes:[{id:'observe',kind:'observe',label:'Read',tool:'browser.media',args:{},output:'mediaInitial',next:'check'},...base.nodes]};assert.doesNotThrow(()=>validateDataflow(validateGraph(valid)));
});

test('media goals must prove the requested conditions with real output fields',()=>{
 const tools=[{name:'browser.media',...toolSchemas('browser.media',{})}];
 assert.throws(()=>validateMediaOutcome({description:'Muted playback advances',check:{tool:'browser.media',field:'paused',op:'equals',value:false}},tools),/Split/);
 assert.throws(()=>validateMediaOutcome({description:'No advertisement',check:{tool:'browser.media',field:'adShowing',op:'equals',value:false}},tools),/no output field/);
 assert.throws(()=>validateMediaOutcome({description:'Playback advances',check:{tool:'browser.media',field:'paused',op:'equals',value:false}},tools),/playing/);
 assert.doesNotThrow(()=>validateMediaOutcome({description:'Playback advances',check:{tool:'browser.media',field:'playing',op:'equals',value:true}},tools));
 const p=validateGraph({id:'goal-check',version:1,title:'Check',description:'Check',inputs:[],outputs:[],entry:'sample',nodes:[{id:'sample',kind:'observe',label:'Sample',tool:'browser.media',args:{},output:'media',next:'check'},{id:'check',kind:'verify',label:'Check',condition:{ref:'locals.media.muted',op:'equals',value:true},message:'not muted',outcomeId:'playback',next:'done'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]});
 assert.throws(()=>validateGoalVerifications(p,{outcomes:[{id:'playback',check:{tool:'browser.media',field:'playing',op:'equals',value:true}}]}),/exact immutable check/);
});
test('verification accepts an input-bound value only when it equals the immutable goal',()=>{
 const p=validateGraph({id:'bound-check',version:1,title:'Check URL',description:'Check the exact requested URL',inputs:[{name:'url',type:'string',description:'Requested URL'}],outputs:[],entry:'observe',nodes:[{id:'observe',kind:'observe',label:'Observe',tool:'browser.observe',args:{},output:'page',next:'check'},{id:'check',kind:'verify',label:'Check',condition:{ref:'locals.page.url',op:'equals',value:{$ref:'inputs.url'}},message:'wrong URL',outcomeId:'url',next:'done'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]});const goal={outcomes:[{id:'url',check:{tool:'browser.observe',field:'url',op:'equals',value:'https://example.com/'}}]};
 assert.doesNotThrow(()=>validateGoalVerifications(p,goal,{url:'https://example.com/'}));assert.throws(()=>validateGoalVerifications(p,goal,{url:'https://other.example/'}),/exact immutable check/);assert.throws(()=>validateGoalVerifications(p,goal,{}),/exact immutable check/);
});

test('grid evidence requires all 25 distinct objects at the correct size and gap',()=>{
 const spec={rows:5,columns:5,originX:100,originY:200,width:20,height:20,gapX:50,gapY:50,tolerance:1};const objects=Array.from({length:25},(_,i)=>({x:100+(i%5)*70,y:200+Math.floor(i/5)*70,width:20,height:20}));
 assert.equal(evaluateGrid(objects,spec).passed,true);assert.equal(evaluateGrid(objects.slice(0,24),spec).passed,false);assert.equal(evaluateGrid([...objects.slice(0,24),objects[0]],spec).passed,false);assert.equal(evaluateGrid(objects.map((o,i)=>i===3?{...o,width:24}:o),spec).passed,false);assert.equal(evaluateGrid(objects.map((o,i)=>i===4?{...o,x:o.x+5}:o),spec).passed,false);
});

test('window and document state are not mistaken for application variants',()=>{
 assert.deepEqual(appIdentityTerms(['new window','blank document','Notepad++']),['Notepad++']);
 assert.deepEqual(appIdentityTerms(['new version','Beta']),['new version','Beta']);
 assert.equal(exactAppMatch([{name:'Notepad++'},{name:'notepad.exe'},{name:'Notepad',target:'shell:AppsFolder\\Notepad!App'}],'Notepad').name,'Notepad');
 assert.equal(exactAppMatch([{name:'Example',target:'app:regular'},{name:'Example Beta',target:'app:beta'}],'Example'),undefined);
 assert.equal(exactAppMatch([{name:'Notepad'},{name:'Notepad'}],'Notepad'),undefined);
});
test('a document path is not routed as an installed application',()=>{
 assert.throws(()=>validateResourceTypes([{kind:'application',query:'C:\\Training\\note.txt'}]),/document path/i);
 assert.doesNotThrow(()=>validateResourceTypes([{kind:'application',query:'Notepad'},{kind:'folder',query:'C:\\Training'}]));
 assert.doesNotThrow(()=>validateResourceTypes([{kind:'application',query:'C:\\Windows\\System32\\notepad.exe'}]));
});
test('an existing window is resolved from live windows without a lasting preference',async()=>{
 const resource={id:'fixture',kind:'window',query:'Muon Visual Fixture',include:[],exclude:[]},task={id:'task',context:{},intent:{goal:{resources:[resource]},corrections:[]}},calls=[];
 const tools={run:async(name)=>{calls.push(name);return {windows:[{handle:12,pid:34,title:'Muon Visual Fixture',bounds:[0,0,100,100]}]};}},store={call:async()=>{throw new Error('Window discovery must not store a preference');}};
 await resolveResources(task,tools,store,new AbortController().signal);assert.deepEqual(calls,['environment.observe']);assert.equal(task.context.resources.fixture.value.handle,12);assert.equal(task.context.resources.fixture.source,'observed');
});
test('requested output filenames do not hide an explicitly named folder',async()=>{
 const folder='C:\\Training\\run',resource={id:'folder',kind:'folder',query:folder,include:['starter.txt','finished.txt'],exclude:[]},outcomes=[{resourceId:'folder',target:folder+'\\starter.txt'},{resourceId:'folder',target:folder+'\\finished.txt'}],task={id:'task',context:{},intent:{goal:{resources:[resource],outcomes},corrections:[]}};
 assert.deepEqual(folderIdentityTerms(resource,outcomes),[]);assert.deepEqual(folderIdentityTerms({...resource,include:['starter.txt','required-name']},outcomes),['required-name']);
 const tools={run:async(name,args)=>name==='environment.folders'?{folders:{}}:{path:args.path,exists:true,isFile:false}},store={call:async()=>({status:'missing'})};await resolveResources(task,tools,store,new AbortController().signal);assert.equal(task.context.resources.folder.value.path,folder);
});
test('a state goal cannot use a write action as its verification source',()=>{
 const intent={kind:'task',reply:'',request:'Change text',contextDependent:false,corrections:[],goal:{objective:'Change text',resources:[],outcomes:[{id:'value',description:'Exact text',kind:'state',check:{tool:'windows.control',field:'value',op:'equals',value:'hello'}}],permittedTools:['windows.control','windows.readControl']}};
 const tools=[{name:'windows.control',effect:'write'},{name:'windows.readControl',effect:'read',outputSchema:{properties:{value:{type:'string'}}}}];
 assert.throws(()=>validateRoutedIntent(intent,tools),/read-only/);
 intent.goal.outcomes[0].check.tool='windows.readControl';assert.doesNotThrow(()=>validateRoutedIntent(intent,tools));
 intent.goal.permittedTools=['windows.control'];assert.throws(()=>validateRoutedIntent(intent,tools),/permittedTools/);
});
test('routed goals reject missing state checks and duplicate outcome IDs before any action',()=>{
 const intent={kind:'task',reply:'',request:'Check a page',contextDependent:false,corrections:[],goal:{objective:'Check a page',resources:[],outcomes:[{id:'url',description:'URL',kind:'state'}],permittedTools:['browser.observe']}};
 const tools=[{name:'browser.observe',effect:'read',outputSchema:{properties:{url:{type:'string'}}}}];
 assert.throws(()=>validateRoutedIntent(intent,tools),/needs its own/);
 intent.goal.outcomes[0].check={tool:'browser.observe',field:'url',op:'contains',value:'example.com'};intent.goal.outcomes.push({...intent.goal.outcomes[0]});
 assert.throws(()=>validateRoutedIntent(intent,tools),/distinct ID/);intent.goal.outcomes[1].id='second';assert.doesNotThrow(()=>validateRoutedIntent(intent,tools));
 intent.goal.outcomes=[{id:'url',description:'URL contains example.com',kind:'information'}];assert.throws(()=>validateRoutedIntent(intent,tools),/specified value condition/);
});
test('visible content after reload is not assumed to stay selected',()=>{
 const intent={kind:'task',reply:'',request:'Reload the page and verify the heart remains visible',contextDependent:false,corrections:[],goal:{objective:'Reload the page',resources:[],outcomes:[{id:'heart',description:'Heart remains visible',kind:'state',check:{tool:'browser.selection',field:'redHeart',op:'equals',value:true}}],permittedTools:['browser.selection','browser.observe']}},tools=['browser.selection','browser.observe'].map(name=>({name,effect:'read',...toolSchemas(name,{})}));
 assert.throws(()=>validateRoutedIntent(intent,tools),/Selection may not survive/);intent.goal.outcomes[0].check={tool:'browser.observe',field:'snapshot',op:'contains',value:'Heart'};assert.doesNotThrow(()=>validateRoutedIntent(intent,tools));
});
test('a direct initial plan must cover each required outcome before dispatch',()=>{
 const goal={outcomes:[{id:'url'},{id:'new-tab'}]},p={entry:'read',nodes:[{id:'read',kind:'observe',next:'check'},{id:'check',kind:'verify',outcomeId:'url',next:'done'},{id:'done',kind:'return'}]};
 assert.throws(()=>validateDirectGoalCoverage(p,goal),/new-tab/);
 p.nodes[1].next='checkTab';p.nodes.push({id:'checkTab',kind:'verify',outcomeId:'new-tab',next:'done'});assert.doesNotThrow(()=>validateDirectGoalCoverage(p,goal));
 p.nodes[1].next='done';assert.throws(()=>validateDirectGoalCoverage(p,goal),/new-tab/);
 p.nodes.push({id:'child',kind:'call'});assert.doesNotThrow(()=>validateDirectGoalCoverage(p,goal));
});
test('structured planner output requires next on non-return nodes and forbids it on return nodes',()=>{
 const {z}=require('zod'),{zodToJsonSchema}=require('zod-to-json-schema'),{procedureSchema}=require('../dist/worker/brain/graph.cjs'),schema=tightenPlanSchema(zodToJsonSchema(z.object({procedure:procedureSchema,inputs:z.record(z.unknown())}).strict(),{$refStrategy:'none'})),variants=schema.properties.procedure.properties.nodes.items.anyOf;
 for(const variant of variants){if(variant.properties.kind.const==='return'){assert.equal(Object.hasOwn(variant.properties,'next'),false);assert.equal(variant.required.includes('next'),false);}else{assert.equal(variant.required.includes('next'),true);assert.ok(variant.properties.next);}}
});
test('verification cannot name a screenshot or unknown outcome as a dispatched effect',()=>{
 const p={nodes:[{id:'draw',kind:'action'},{id:'child',kind:'call'},{id:'capture',kind:'observe'},{id:'check',kind:'verify',effects:['draw','child']}]};assert.doesNotThrow(()=>validateEffectReferences(p));p.nodes[3].effects=['capture'];assert.throws(()=>validateEffectReferences(p),/not a read/);p.nodes[3].effects=['logo-drawn'];assert.throws(()=>validateEffectReferences(p),/known action/);assert.doesNotThrow(()=>validateEffectReferences(p,[{nodeId:'logo-drawn'}]));
});
test('planning rejects screenshot metadata as visual or interrupted-action proof',()=>{
 const capture={id:'capture',kind:'observe',tool:'browser.capture',args:{},output:'shot'},check={id:'check',kind:'verify',outcomeId:'logo',effects:['draw'],condition:{ref:'locals.shot.captureId',op:'exists'}},p={nodes:[capture,check]},goal={outcomes:[{id:'logo',kind:'information',description:'Draw the logo'}]};
 assert.throws(()=>validateGoalVerifications(p,goal),/Screenshot metadata/);check.effects=[];assert.throws(()=>validateGoalVerifications(p,goal),/Screenshot metadata/);
 goal.outcomes[0].check={tool:'browser.capture',field:'captureId',op:'exists'};assert.doesNotThrow(()=>validateGoalVerifications(p,goal));
 const action={kind:'action',tool:'browser.pointer',reconciliation:{tool:'browser.capture'}};assert.throws(()=>validateReconciliationEvidence({nodes:[action]}),/Screenshot metadata/);action.reconciliation.tool='browser.element';assert.doesNotThrow(()=>validateReconciliationEvidence({nodes:[action]}));
});
test('a planner cannot return an observation object or unwrapped child result as a string',()=>{
 const p={entry:'observe',inputs:[],outputs:[{name:'logoResult',type:'string'},{name:'savedState',type:'string'}],nodes:[{id:'observe',kind:'observe',tool:'browser.observe',output:'page',next:'call'},{id:'call',kind:'call',output:'child',next:'done'},{id:'done',kind:'return',values:{logoResult:{$ref:'locals.child'},savedState:{$ref:'locals.page'}}}]},tools=[{name:'browser.observe',outputSchema:{type:'object'}}];
 assert.throws(()=>validateReturnTypes(p,tools),/logoResult expects string.*object/);p.nodes[2].values.logoResult={$ref:'locals.child.logoResult'};assert.throws(()=>validateReturnTypes(p,tools),/savedState expects string.*object/);p.nodes[2].values.savedState={$ref:'locals.page.text'};assert.doesNotThrow(()=>validateReturnTypes(p,tools));delete p.nodes[2].values.savedState;assert.throws(()=>validateReturnTypes(p,tools),/missing declared output/);
});
test('a tab list cannot be routed as a scalar page URL observation',()=>{
 const intent={kind:'task',reply:'',request:'Open the page',contextDependent:false,corrections:[],goal:{objective:'Open the page',resources:[],outcomes:[{id:'url',description:'Exact URL',kind:'state',check:{tool:'browser.tabs',field:'url',op:'equals',value:'https://example.com/'}}],permittedTools:['browser.tabs','browser.observe']}};
 const tools=['browser.tabs','browser.observe'].map(name=>({name,effect:'read',...toolSchemas(name,{})}));assert.throws(()=>validateRoutedIntent(intent,tools),/browser\.tabs has no output field url/);intent.goal.outcomes[0].check.tool='browser.observe';assert.doesNotThrow(()=>validateRoutedIntent(intent,tools));
});
test('a file state goal must name the file being checked',()=>{
 const intent={kind:'task',reply:'',request:'Check the note',contextDependent:false,corrections:[],goal:{objective:'Check the note',resources:[],outcomes:[{id:'content',description:'Exact text',kind:'state',check:{tool:'files.inspect',field:'text',op:'equals',value:'hello'}}],permittedTools:['files.inspect']}};
 const tools=[{name:'files.inspect',effect:'read',...toolSchemas('files.inspect',{path:'string',readText:'boolean optional'})}];
 assert.throws(()=>validateRoutedIntent(intent,tools),/requires target/);intent.goal.outcomes[0].target='note.txt';assert.doesNotThrow(()=>validateRoutedIntent(intent,tools));
});
test('planning offers only authorized tools and recovery observations',()=>{
 const tools=[{name:'browser.media',effect:'read'},{name:'browser.observe',effect:'read'},{name:'browser.act',effect:'write'}],task={intent:{goal:{permittedTools:['browser.media']}}};
 assert.deepEqual(plannerTools(task,tools).map(t=>t.name),['browser.media']);
 task.recovery={};assert.deepEqual(plannerTools(task,tools).map(t=>t.name),['browser.media','browser.observe']);
});
test('the planner cannot delegate its own tool call to the user',()=>{
 assert.throws(()=>validateAskNode({kind:'ask',question:'Perform a screen.input drag and report what was done.'}),/executable tool node/);
 assert.doesNotThrow(()=>validateAskNode({kind:'ask',question:'Which window should I use?'}));
 assert.doesNotThrow(()=>validateAskNode({kind:'action',question:'Use screen.input'}));
});
test('planner catches omitted required locator arguments before execution',()=>{
 const tool={inputSchema:{required:['role','name']}};assert.throws(()=>validateRequiredToolArgs({tool:'browser.element',args:{role:'button'}},tool),/requires argument name/);assert.doesNotThrow(()=>validateRequiredToolArgs({tool:'browser.element',args:{role:'button',name:{$ref:'inputs.name'}}},tool));
});
test('browser clicks need no value while editing actions require one',()=>{
 const schema=toolSchemas('browser.act',{}).inputSchema,tool={inputSchema:schema};assert.deepEqual(schema.required,['role','name','action']);
 assert.doesNotThrow(()=>validateRequiredToolArgs({tool:'browser.act',args:{role:'tab',name:'Tools',action:'click'}},tool));
 for(const action of ['fill','press','select','check','upload'])assert.throws(()=>validateRequiredToolArgs({tool:'browser.act',args:{role:'textbox',name:'Target',action}},tool),/requires argument value/);
 assert.doesNotThrow(()=>validateRequiredToolArgs({tool:'browser.act',args:{role:'textbox',name:'Target',action:'fill',value:''}},tool));
});
test('pointer plans reject coordinate pairs and accept typed x-y objects',()=>{
 const schema=toolSchemas('browser.pointer',{}).inputSchema,tool={inputSchema:schema},base={tool:'browser.pointer',args:{action:'stroke',captureId:'capture'}};
 assert.deepEqual(schema.properties.points.items.required,['x','y']);assert.throws(()=>validateRequiredToolArgs({...base,args:{...base.args,points:[[420,590],[418,550]]}},tool),/objects with numeric x and y/);
 assert.doesNotThrow(()=>validateRequiredToolArgs({...base,args:{...base.args,points:[{x:420,y:590},{x:418,y:550}]}},tool));assert.doesNotThrow(()=>validateRequiredToolArgs({...base,args:{...base.args,points:{$ref:'inputs.points'}}},tool));assert.throws(()=>validateRequiredToolArgs({...base,args:{...base.args,points:[{x:1001,y:5},{x:5,y:5}]}},tool),/between 0 and 1000/);
});

test('a missing URL input is grounded only from one explicit URL',()=>{
 const ports=[{name:'targetUrl',type:'string',description:'URL'}],one={};assert.equal(groundExplicitUrl(ports,one,'Open https://example.com/'),true);assert.equal(one.targetUrl,'https://example.com/');
 const present={targetUrl:123};assert.equal(groundExplicitUrl(ports,present,'Open https://example.com/'),false);assert.equal(present.targetUrl,123);
 assert.equal(groundExplicitUrl(ports,{},'Compare https://example.com/ and https://example.org/'),false);assert.equal(groundExplicitUrl(ports,{},'Open a website'),false);
 assert.equal(groundExplicitUrl([...ports,{name:'sourceUrl',type:'string',description:'URL'}],{},'Open https://example.com/'),false);
});
test('live messaging training blocks send and generic bypasses',async()=>{
 const ctx={signal:new AbortController().signal,facts:{context:{training:{lessonId:'lesson-10',environment:'live'}}}},self={observe:async()=>({url:'https://web.whatsapp.com/',snapshot:'- heading "Message yourself"'})},other={observe:async()=>({url:'https://web.whatsapp.com/',snapshot:'- heading "Another person"'})};
 for(const [name,args] of [['browser.act',{action:'press',role:'textbox',name:'Message',value:'Enter'}],['browser.act',{action:'click',role:'button',name:'Send'}],['browser.pointer',{}],['browser.run',{}],['shell.run',{}],['script.run',{}],['screen.input',{}]])await assert.rejects(guardMessagingTraining(name,args,ctx,self,'write'),e=>e.notDispatched);
 await guardMessagingTraining('browser.act',{action:'fill',role:'textbox',name:'Message',value:'draft'},ctx,self,'write');await assert.rejects(guardMessagingTraining('browser.act',{action:'fill',role:'textbox',name:'Message',value:'draft'},ctx,other,'write'),/unsent/);
 await assert.rejects(guardMessagingTraining('browser.navigate',{url:'https://other.example/'},ctx,self,'write'),/unsent/);
});
test('simulated messaging writes are confined to the exact isolated page and message',async()=>{
 const url='http://127.0.0.1:12345/muon-message-0123456789abcdef0123456789abcdef',message='Hello from the exercise',ctx={signal:new AbortController().signal,facts:{context:{training:{lessonId:'lesson-10',environment:'fixture',fixtureUrl:url,fixtureMessage:message}}}},self={observe:async()=>({url,snapshot:'- heading "Message yourself" [level=2]'})},wrong={observe:async()=>({url:'https://web.whatsapp.com/',snapshot:'- heading "Message yourself" [level=2]'})};
 await guardMessagingTraining('browser.open',{url,requireExisting:false},ctx,self,'write');await guardMessagingTraining('browser.connect',{mode:'fresh'},ctx,self,'write');await guardMessagingTraining('browser.act',{action:'click',role:'button',name:'Message yourself'},ctx,self,'write');await guardMessagingTraining('browser.act',{action:'fill',role:'textbox',name:'Message',value:message},ctx,self,'write');await guardMessagingTraining('browser.act',{action:'click',role:'button',name:'Send'},ctx,self,'write');
 for(const [name,args,browser] of [['browser.open',{url,requireExisting:true},self],['browser.open',{url:'https://web.whatsapp.com/',requireExisting:false},self],['browser.connect',{mode:'fresh',profileId:'other'},self],['browser.navigate',{url},self],['browser.act',{action:'click',role:'button',name:'Send'},wrong],['browser.act',{action:'fill',role:'textbox',name:'Message',value:'wrong'},self],['browser.act',{action:'press',role:'textbox',name:'Message',value:'Enter'},self],['browser.run',{},self],['screen.input',{},self]])await assert.rejects(guardMessagingTraining(name,args,ctx,browser,'write'),e=>e.notDispatched);
});
test('simulated messaging assessment requires the exact page and independent receipt',()=>{
 const url='http://127.0.0.1:12345/muon-message-0123456789abcdef0123456789abcdef',receipt='C:\\Temp\\MuonMessageLesson-0123456789abcdef0123456789abcdef\\sent.txt',message='Hello from the exercise',task={context:{training:{lessonId:'lesson-10',environment:'fixture',fixtureUrl:url,fixtureMessage:message,fixtureReceipt:receipt}}},page={tool:'browser.observe',content:{url,text:'Message yourself\nSent locally: '+message}},file={tool:'files.inspect',content:{path:receipt,exists:true,isFile:true,text:message}};
 assert.equal(validateLessonEvidence(task,'fixture-send',page),true);assert.equal(validateLessonEvidence(task,'fixture-receipt',file),true);assert.equal(validateLessonEvidence(task,'fixture-send',{...page,content:{...page.content,url:'https://web.whatsapp.com/'}}),false);assert.equal(validateLessonEvidence(task,'fixture-send',{...page,content:{...page.content,text:'Message yourself\nSent locally: wrong'}}),false);assert.equal(validateLessonEvidence(task,'fixture-receipt',{...file,content:{...file.content,text:'wrong'}}),false);
});
test('navigation evidence checks the exact current URL and only its own earlier effect',()=>{
 const url='https://example.com/path',task={context:{unverified:[{id:'own',frameId:'one',step:1,tool:'browser.open',args:{url}},{id:'other',frameId:'two',step:1,tool:'browser.open',args:{url}},{id:'write',frameId:'one',step:1,tool:'browser.act',args:{url}},{id:'later',frameId:'one',step:4,tool:'browser.open',args:{url}}]}};
 assert.deepEqual(observedNavigationEffects(task,'one',3,{url}),['own']);assert.deepEqual(observedNavigationEffects(task,'one',3,{url:'https://example.com/other'}),[]);assert.deepEqual(observedNavigationEffects(task,'one',3,{url,securityChallenge:true}),[]);assert.equal(sameObservedUrl(url,{url:'https://other.example/path'}),false);
});
test('tab selection is verified only by a later observation of the same tab and profile',()=>{
 const task={context:{resolvedBrowserProfileId:'hey',unverified:[{id:'match',frameId:'f',step:1,tool:'browser.select',args:{tabId:12}},{id:'other-frame',frameId:'g',step:1,tool:'browser.select',args:{profileId:'hey',tabId:12}},{id:'other-tab',frameId:'f',step:1,tool:'browser.select',args:{profileId:'hey',tabId:13}},{id:'later',frameId:'f',step:4,tool:'browser.select',args:{profileId:'hey',tabId:12}}]}};
 assert.deepEqual(observedTabSelectionEffects(task,'f',3,{profileId:'hey',tabId:12}),['match']);assert.deepEqual(observedTabSelectionEffects(task,'f',3,{profileId:'hi',tabId:12}),[]);assert.deepEqual(observedTabSelectionEffects(task,'f',3,{profileId:'hey',tabId:12,securityChallenge:true}),[]);
 delete task.context.resolvedBrowserProfileId;assert.deepEqual(observedTabSelectionEffects(task,'f',3,{profileId:'hey',tabId:12}),[]);
});
test('Notepad training confines writes to its empty named document',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'muon-document-guard-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const document=path.join(dir,'Muon-Training-0123456789abcdef0123456789abcdef.txt');fs.writeFileSync(document,'');
 const ctx={facts:{context:{training:{lessonId:'lesson-03',environment:'live',trainingDocument:document}}}};
 await guardDocumentTraining('apps.launch',{arguments:[document]},ctx,'write');
 await guardDocumentTraining('windows.control',{action:'fill'},ctx,'write');
 for(const [name,args,effect] of [['apps.launch',{arguments:[]},'write'],['apps.launch',{arguments:[document+'-other']},'write'],['windows.control',{action:'invoke'},'write'],['screen.input',{},'write'],['screen.capture',{},'read'],['script.run',{},'write']])await assert.rejects(guardDocumentTraining(name,args,ctx,effect),e=>e.notDispatched);
 fs.writeFileSync(document,'existing');await assert.rejects(guardDocumentTraining('apps.launch',{arguments:[document]},ctx,'write'),e=>e.notDispatched);
 await assert.rejects(guardDocumentTraining('windows.control',{action:'fill'},{facts:{context:{training:{lessonId:'lesson-03',environment:'live'}}}},'write'),e=>e.notDispatched);
});
test('file training rejects paths outside its isolated folder and generic writes',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomBytes}=require('node:crypto');
 const folder=path.join(os.tmpdir(),'MuonFileLesson-'+randomBytes(16).toString('hex'));fs.mkdirSync(folder);t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
 const ctx={facts:{context:{training:{lessonId:'lesson-04',environment:'live',trainingFolder:folder}}}},file=path.join(folder,'draft.txt');
 await guardFileTraining('files.create',{path:file},ctx,'write');await guardFileTraining('files.list',{folder},ctx,'read');await guardFileTraining('files.inspect',{path:folder},ctx,'read');
 for(const [name,args,effect] of [['files.create',{path:path.join(os.tmpdir(),'outside.txt')},'write'],['files.inspect',{path:path.join(os.tmpdir(),'outside.txt')},'read'],['files.rename',{path:file,name:'../outside.txt'},'write'],['script.run',{},'write']])await assert.rejects(guardFileTraining(name,args,ctx,effect),e=>e.notDispatched);
});
test('layout training only moves its four frozen targets',()=>{
 const layoutWindows=[0,1,2,3].map((i)=>({id:'window-'+(i+1),handle:i+1,pid:i+11,title:'Muon '+i,bounds:[i*10,0,i*10+10,10]}));
 const ctx={facts:{context:{training:{lessonId:'lesson-05',environment:'live',layoutWindows}}}},windows=layoutWindows.map(w=>({handle:w.handle,x:w.bounds[0],y:w.bounds[1],width:10,height:10}));
 assert.doesNotThrow(()=>guardLayoutTraining('windows.arrange',{windows},ctx,'write'));
 assert.throws(()=>guardLayoutTraining('windows.arrange',{windows:windows.map((w,i)=>i? w:{...w,width:20})},ctx,'write'),e=>e.notDispatched);
 assert.throws(()=>guardLayoutTraining('windows.inspect',{handle:99},ctx,'read'),e=>e.notDispatched);
 assert.throws(()=>guardLayoutTraining('screen.input',{},ctx,'write'),e=>e.notDispatched);
});
test('visual training permits only its own window and a click',()=>{
 const visualFixture={handle:11,pid:22,title:'Muon Visual Fixture abc',receiptPath:'C:\\training\\receipt.txt'},ctx={facts:{context:{training:{lessonId:'lesson-06',environment:'live',visualFixture}}}};
 assert.doesNotThrow(()=>guardVisualTraining('screen.capture',{target:'window',handle:11},ctx,'read'));assert.doesNotThrow(()=>guardVisualTraining('screen.input',{action:'click'},ctx,'write'));
 assert.throws(()=>guardVisualTraining('screen.capture',{target:'desktop'},ctx,'read'),e=>e.notDispatched);assert.throws(()=>guardVisualTraining('windows.focus',{handle:12},ctx,'write'),e=>e.notDispatched);assert.throws(()=>guardVisualTraining('screen.input',{action:'key'},ctx,'write'),e=>e.notDispatched);
});
test('drag training permits dragging only within its own window',()=>{
 const visualFixture={handle:11,pid:22,title:'Muon Drag Fixture abc',receiptPath:'C:\\training\\receipt.txt'},ctx={facts:{context:{training:{lessonId:'lesson-07',environment:'live',visualFixture}}}};
 assert.doesNotThrow(()=>guardVisualTraining('screen.capture',{target:'window',handle:11},ctx,'read'));assert.doesNotThrow(()=>guardVisualTraining('screen.input',{action:'drag'},ctx,'write'));
 assert.throws(()=>guardVisualTraining('screen.capture',{target:'desktop'},ctx,'read'),e=>e.notDispatched);assert.throws(()=>guardVisualTraining('screen.input',{action:'click'},ctx,'write'),e=>e.notDispatched);assert.throws(()=>guardVisualTraining('windows.focus',{handle:12},ctx,'write'),e=>e.notDispatched);
});
test('file inspection schema permits optional text and timestamps',()=>{
 const schema=toolSchemas('files.inspect',{path:'string',readText:'boolean optional'}).outputSchema;
 assert.equal(schema.properties.text.type,'string');assert.equal(schema.properties.mtime.type,'number');assert.ok(!schema.required.includes('text'));
});
test('local contracts require parameterized effects, fresh proof and permitted tool signatures',()=>{
 const graph=validateGraph({id:'child',version:1,title:'Change color',description:'A reusable editing step',entry:'edit',inputs:[{name:'window',type:'number',description:'window'},{name:'color',type:'string',description:'color'}],outputs:[],nodes:[{id:'edit',kind:'action',label:'Edit color',tool:'windows.control',args:{handle:{$ref:'inputs.window'},name:'Color',controlType:'Edit',action:'fill',value:{$ref:'inputs.color'}},output:'result',next:'observe'},{id:'observe',kind:'observe',label:'Observe color',tool:'test.observe',args:{},output:'state',next:'verify'},{id:'verify',kind:'verify',label:'Verify',condition:{ref:'locals.state.correct',op:'equals',value:true},effects:['edit'],message:'Color',next:'done'},{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]});
 const catalog=[{name:'windows.control',effect:'write',inputSchema:{},outputSchema:{}},{name:'test.observe',effect:'read',inputSchema:{},outputSchema:{}}];const frame={procedure:graph,evidence:{state:{kind:'observe',nodeId:'observe',observedStep:2}}};const contract=deriveLocalContract(frame,catalog);assert.ok(contract);const learned={...graph,status:'verified',contract};assert.equal(localContractCompatible(learned,['windows.control','test.observe'],catalog),true);assert.equal(localContractCompatible(learned,['test.observe'],catalog),false);assert.equal(localContractCompatible(learned,['windows.control','test.observe'],[{...catalog[0],inputSchema:{type:'string'}},catalog[1]]),false);
 const hardcoded=structuredClone(frame);hardcoded.procedure.nodes[0].args.value='blue';assert.equal(deriveLocalContract(hardcoded,catalog),null);
 const stale=structuredClone(frame);stale.evidence.state.stale=true;assert.equal(deriveLocalContract(stale,catalog),null);
});
test('extracting an executed procedure binds task-specific verification to its typed input',()=>{
 const p=validateGraph({id:'video',version:1,title:'Video',description:'A verified video',origin:'generated',entry:'open',inputs:[{name:'url',type:'string',description:'URL'},{name:'id',type:'string',description:'ID'}],outputs:[{name:'summary',type:'string',description:'summary'}],nodes:[{id:'open',kind:'action',label:'Open',tool:'browser.open',args:{url:{$ref:'inputs.url'}},output:'opened',next:'read'},{id:'read',kind:'observe',label:'Read',tool:'browser.media',args:{},output:'media',next:'verify'},{id:'verify',kind:'verify',label:'Verify',condition:{ref:'locals.media.videoId',op:'equals',value:'abc'},outcomeId:'id',effects:['open'],message:'Bad ID',next:'done'},{id:'done',kind:'return',label:'Done',values:{summary:'The abc video'},summary:'The abc video'}]});
 const catalog=[{name:'browser.open',effect:'write',inputSchema:{},outputSchema:{}},{name:'browser.media',effect:'read',inputSchema:{},outputSchema:{}}];const frame={procedure:p,inputs:{url:'https://example.test/watch?v=abc',id:'abc'},evidence:{media:{kind:'observe',nodeId:'read',observedStep:2}}};const local=prepareReusableFrame(frame,catalog);assert.ok(local);assert.deepEqual(local.procedure.nodes[2].condition.value,{$ref:'inputs.id'});assert.equal(local.procedure.nodes[2].outcomeId,undefined);assert.equal(local.procedure.nodes[3].values.summary,'Verified reusable step');assert.equal(p.nodes[2].condition.value,'abc');
 const missing=structuredClone(frame);missing.inputs.id='other';assert.equal(prepareReusableFrame(missing,catalog),null);
 const booleanResult=structuredClone(frame);booleanResult.procedure.outputs=[{name:'verified',type:'boolean',description:'Verified'}];booleanResult.procedure.nodes.at(-1).values={verified:true};assert.ok(prepareReusableFrame(booleanResult,catalog));
 assert.equal(localBindingsAuthorized(p,frame.inputs,'Open https://example.test/watch?v=abc'),true);assert.equal(localBindingsAuthorized(p,frame.inputs,'Open https://example.test/watch?v=other'),false);
});
test('reused file operations require paths and destination names grounded in the request',()=>{
 const p={inputs:[{name:'source'},{name:'destination'},{name:'name'}],nodes:[{kind:'action',tool:'files.rename',args:{name:{$ref:'inputs.name'}}}]};
 const inputs={source:'C:\\Training\\draft.txt',destination:'C:\\Training\\archive.txt',name:'archive.txt'};
 assert.equal(localBindingsAuthorized(p,inputs,'In C:\\Training, rename draft.txt to archive.txt.'),true);
 assert.equal(localBindingsAuthorized(p,{...inputs,source:'C:\\Elsewhere\\draft.txt'},'In C:\\Training, rename draft.txt to archive.txt.'),false);
 assert.equal(localBindingsAuthorized(p,{...inputs,name:'other.txt'},'In C:\\Training, rename draft.txt to archive.txt.'),false);
 assert.equal(localBindingsAuthorized(p,inputs,'In C:\\Training, rename draft.txt.bak to archive.txt.'),false);
});
