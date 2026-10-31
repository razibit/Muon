const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.join(__dirname,'..','dist');
function inspect(dir){for(const item of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,item.name);if(item.isDirectory())inspect(file);else if(/\.(cjs|js|jsonl)$/.test(item.name)){const text=fs.readFileSync(file,'utf8');assert.ok(!text.includes('MUON_BROWSER_TRACE_V1'),`Development trace code or data found in ${file}`);}}}
inspect(root);
console.log('Release bundle excludes development browser trace code and data.');
