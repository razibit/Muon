const test=require('node:test');
const assert=require('node:assert/strict');
const {renderFilename}=require('../dist/worker/core.cjs');
test('parameterized filenames use new values and reject invalid paths',()=>{assert.equal(renderFilename('{id}_{project}.pdf',{id:'21',project:'Report'}),'21_Report.pdf');assert.throws(()=>renderFilename('{id}.pdf',{id:'../bad'}));assert.throws(()=>renderFilename('{missing}.pdf',{}));});
