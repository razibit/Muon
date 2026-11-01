const {test}=require('node:test');
const assert=require('node:assert/strict');
const {trainingBrowserTabs,waitForCreatedCanvaTab}=require('../dist/worker/brain/training-browser.cjs');

test('trainer tab inspection is read-only and filters to the requested site',async()=>{
 const calls=[],browser={listProfiles:async()=>[{id:'one',name:'hi',channel:'chrome',paired:true,connected:true},{id:'two',name:'hey',channel:'chrome',paired:true,connected:true},{id:'offline',name:'offline',paired:true,connected:false}],bridge:{request:async(id,method)=>{calls.push([id,method]);return id==='one'?[{id:1,url:'https://www.canva.com/design/one',title:'Canvas',active:false},{id:2,url:'https://private.example/',title:'Private',active:true}]:[{id:3,url:'https://www.canva.com.evil.example/',title:'Wrong',active:false}];}}};
 const result=await trainingBrowserTabs(browser,'https://www.canva.com');assert.deepEqual(calls,[['one','tabs'],['two','tabs']]);assert.equal(result.profiles[0].tabs.length,1);assert.equal(result.profiles[0].tabs[0].id,1);assert.deepEqual(result.profiles[1].tabs,[]);assert.equal(JSON.stringify(result).includes('Private'),false);await assert.rejects(trainingBrowserTabs(browser,'https://www.canva.com/design/one'),/only an HTTP/);
});
test('Canva creation waits for a unique new editor URL instead of choosing an older tab',async()=>{
 let attempts=0;const browser={tabs:async()=>({tabs:[{id:1,profileId:'hey',url:'https://www.canva.com/design/old/key/edit'},{id:2,profileId:'hey',url:++attempts===1?'':'https://www.canva.com/design/new/key/edit'}]})};
 const result=await waitForCreatedCanvaTab(browser,{profileId:'hey',baselineTabIds:[1]},AbortSignal.timeout(2000),1000);assert.equal(attempts,2);assert.equal(result.tabs[1].id,2);
 const ambiguous={tabs:async()=>({tabs:[{id:2,profileId:'hey',url:'https://www.canva.com/design/new/key/edit'},{id:3,profileId:'hey',url:'https://www.canva.com/design/other/key/edit'}]})};await assert.rejects(waitForCreatedCanvaTab(ambiguous,{profileId:'hey',baselineTabIds:[1]},AbortSignal.timeout(2000),1000),/More than one/);
});
