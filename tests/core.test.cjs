const test=require('node:test');
const assert=require('node:assert/strict');
const {renderFilename,inferRename,checkSource,estimateMetaCost,backgroundBudgetAllows}=require('../dist/worker/core.cjs');
test('parameterized filenames use new values and reject invalid paths',()=>{assert.equal(renderFilename('{id}_{project}.pdf',{id:'21',project:'Report'}),'21_Report.pdf');assert.throws(()=>renderFilename('{id}.pdf',{id:'../bad'}));assert.throws(()=>renderFilename('{missing}.pdf',{}));});
test('rename detection uses unique before and after evidence',()=>{const a=[{name:'old.pdf',size:12,mtime:1}],b=[{name:'new.pdf',size:12,mtime:1}];assert.deepEqual(inferRename(a,b),{from:'old.pdf',to:'new.pdf'});assert.throws(()=>inferRename(a,[...b,{name:'other.pdf',size:12,mtime:1}]));});
test('source freshness requires the observed instruction to remain visible',()=>{assert.equal(checkSource('ID_Project.pdf','Read: ID_Project.pdf'),true);assert.equal(checkSource('old','new'),false);});

test('background cost limits are separate and fail closed on missing prices',()=>{const day='2026-10-28';assert.equal(backgroundBudgetAllows([{scope:'foreground',day,estimatedCost:999},{scope:'background',day,estimatedCost:9.9}],day,10,.05),true);assert.equal(backgroundBudgetAllows([{scope:'background',day,estimatedCost:9.99}],day,10,.05),false);assert.equal(backgroundBudgetAllows([{scope:'background',day,estimatedCost:null}],day,10,.05),false);assert.equal(estimateMetaCost({prompt_tokens:1000000,completion_tokens:1000000,prompt_tokens_details:{cached_tokens:0}},'muse-spark-1.3'),5.5);});
