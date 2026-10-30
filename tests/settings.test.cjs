const test=require('node:test'),assert=require('node:assert/strict');const {sanitizeSettings,restorePosition,mascotSize,fitMascotSize,clampPosition,resizeScaleFromDrag}=require('../dist/desktop/settings.cjs');
test('audio settings validate bounds and preserve mode',()=>{const x=sanitizeSettings({activation:'click',volume:5,pauseMs:1,wakeSensitivity:'bogus',endPhrases:['go ahead','']});assert.equal(x.activation,'click');assert.equal(x.volume,1);assert.equal(x.pauseMs,300);assert.equal(x.wakeSensitivity,'normal');assert.deepEqual(x.endPhrases,['go ahead'])});
test('mascot stays on an existing display after configuration changes',()=>{const displays=[{x:0,y:0,width:1920,height:1080},{x:-1280,y:0,width:1280,height:1024}];assert.deepEqual(restorePosition({x:-900,y:30},displays,{width:180,height:190}),{x:-900,y:30});const p=restorePosition({x:9999,y:9999},displays,{width:180,height:190});assert.ok(p.x>=0&&p.y>=0&&p.x+180<=1920&&p.y+190<=1080)});
test('mascot scale is compatible with old settings and is bounded to five percent steps',()=>{
 assert.equal(sanitizeSettings({}).mascotScale,100);
 assert.equal(sanitizeSettings({}).mascotVisible,true);
 assert.equal(sanitizeSettings({mascotVisible:false}).mascotVisible,false);
 for(const value of [null,undefined,NaN,Infinity,'150'])assert.equal(sanitizeSettings({mascotScale:value}).mascotScale,100);
 assert.equal(sanitizeSettings({mascotScale:1}).mascotScale,50);
 assert.equal(sanitizeSettings({mascotScale:999}).mascotScale,200);
 assert.equal(sanitizeSettings({mascotScale:127}).mascotScale,125);
 assert.equal(sanitizeSettings({mascotScale:128}).mascotScale,130);
});
test('mascot size preserves proportions and fits a small display without changing the preference',()=>{
 assert.deepEqual(mascotSize(50),{width:90,height:94});
 assert.deepEqual(mascotSize(100),{width:180,height:188});
 assert.deepEqual(mascotSize(200),{width:360,height:376});
 const preferred=sanitizeSettings({mascotScale:200});
 const small=fitMascotSize(preferred.mascotScale,{width:300,height:200});
 assert.deepEqual(small,{width:191,height:200,effectiveScale:106,limited:true});
 assert.equal(preferred.mascotScale,200);
 assert.equal(fitMascotSize(preferred.mascotScale,{width:1000,height:1000}).limited,false);
});
test('resize dragging and positioning respect proportions, bounds and negative displays',()=>{
 assert.equal(resizeScaleFromDrag(100,{x:500,y:500},{x:410,y:406}),150);
 assert.equal(resizeScaleFromDrag(100,{x:500,y:500},{x:590,y:594}),50);
 assert.equal(resizeScaleFromDrag(100,{x:500,y:500},{x:-500,y:-500}),200);
 const area={x:-1280,y:-200,width:1280,height:900},size=mascotSize(200);
 assert.deepEqual(clampPosition({x:-2000,y:-500},area,size),{x:-1280,y:-200});
 assert.deepEqual(clampPosition({x:500,y:900},area,size),{x:-360,y:324});
 assert.deepEqual(restorePosition(null,[area],size),{x:-380,y:304});
});
