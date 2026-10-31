import path from 'node:path';
type Rectangle={x:number;y:number;width:number;height:number};
type GridSpec={rows:number;columns:number;originX:number;originY:number;width:number;height:number;gapX:number;gapY:number;tolerance:number};

/** Compare observed objects with the frozen grid spec, including counts and gaps. */
export function evaluateGrid(items:Rectangle[],spec:GridSpec){
 const {rows,columns,originX,originY,width,height,gapX,gapY,tolerance}=spec;
 if(!Number.isInteger(rows)||!Number.isInteger(columns)||rows<1||columns<1||rows*columns>10000||![originX,originY,width,height,gapX,gapY,tolerance].every(Number.isFinite)||width<=0||height<=0||gapX<0||gapY<0||tolerance<0)throw new Error('Invalid grid specification');
 if(!Array.isArray(items))throw new Error('Grid observations must be an array');
 const positions=new Set<string>(),issues:string[]=[];
 for(const [index,item] of items.entries()){
  if(!item||![item.x,item.y,item.width,item.height].every(Number.isFinite)){issues.push(`object ${index+1}: invalid bounds`);continue;}
  const column=Math.round((item.x-originX)/(width+gapX)),row=Math.round((item.y-originY)/(height+gapY));
  if(row<0||row>=rows||column<0||column>=columns||Math.abs(item.x-(originX+column*(width+gapX)))>tolerance||Math.abs(item.y-(originY+row*(height+gapY)))>tolerance){issues.push(`object ${index+1}: wrong position`);continue;}
  if(Math.abs(item.width-width)>tolerance||Math.abs(item.height-height)>tolerance)issues.push(`object ${index+1}: wrong size`);
  const key=`${row},${column}`;if(positions.has(key))issues.push(`object ${index+1}: duplicate position`);positions.add(key);
 }
 const expected=rows*columns;if(items.length!==expected)issues.push(`expected ${expected} objects, observed ${items.length}`);if(positions.size!==expected)issues.push(`${expected-positions.size} grid positions missing`);
 return {passed:issues.length===0,expected,observed:items.length,uniquePositions:positions.size,issues};
}

/** Selected live lessons have objective checks in addition to review. */
export function validateLessonEvidence(task:any,criterion:string,evidence:any){
 const lesson=task.context?.training?.lessonId,result=evidence.content||{},outcomes=task.intent?.goal?.outcomes||[];
 if(lesson==='lesson-01'&&criterion==='correct-url'){
  const raw=String(task.request).match(/https?:\/\/[^\s<>"'`]+/i)?.[0]||'',urls=[raw,raw.replace(/[.,;!?]+$/,'')].flatMap(value=>{try{return [new URL(value).href];}catch{return [];}});try{return evidence.tool==='browser.observe'&&urls.includes(new URL(result.url).href);}catch{return false;}
 }
 if(lesson==='lesson-01'&&criterion==='visible-heading')return evidence.tool==='browser.observe'&&outcomes.some((o:any)=>o.check?.tool==='browser.observe'&&o.check.field==='text'&&o.check.op==='contains'&&typeof o.check.value==='string'&&typeof result.text==='string'&&result.text.includes(o.check.value))&&result.securityChallenge!==true;
 if(lesson==='lesson-02'&&criterion==='video-identity'){
  if(evidence.tool!=='browser.media')return false;const raw=String(task.request).match(/https?:\/\/[^\s<>"'`]+/i)?.[0]||'',expectedIds=[raw,raw.replace(/[.,;!?]+$/,'')].flatMap(value=>{try{return [new URL(value).searchParams.get('v')||''];}catch{return [];}});if(!result.videoId||!expectedIds.includes(result.videoId))return false;
  return ['videoId','title','channel'].every(field=>outcomes.some((o:any)=>{const c=o.check;if(c?.tool!=='browser.media'||c.field!==field||typeof result[field]!=='string'||typeof c.value!=='string')return false;return c.op==='equals'?result[field]===c.value:c.op==='contains'?result[field].includes(c.value):false;}));
 }
 if(lesson==='lesson-02'&&criterion==='muted-playback')return evidence.tool==='browser.media'&&result.muted===true&&result.playing===true&&result.paused===false&&result.advancedBy>=1&&result.adPlaying===false&&result.error===null;
 if(lesson==='lesson-03'&&criterion==='isolated-notepad-document'){
  const document=task.context?.training?.trainingDocument;if(typeof document!=='string')return false;
  const expected=(path.win32.basename(document)+' - Notepad').toLowerCase();
  return evidence.tool==='windows.inspect'&&typeof result.title==='string'&&result.title.replace(/^\*+/,'').toLowerCase()===expected&&Number.isSafeInteger(result.handle)&&result.handle>0&&Number.isSafeInteger(result.pid)&&result.pid>0;
 }
 if(lesson==='lesson-03'&&criterion==='exact-text')return evidence.tool==='windows.readControl'&&result.enabled===true&&['Document','Edit'].includes(result.controlType)&&typeof result.value==='string'&&outcomes.some((o:any)=>o.check?.tool==='windows.readControl'&&o.check.field==='value'&&o.check.op==='equals'&&typeof o.check.value==='string'&&result.value===o.check.value);
 if(lesson==='lesson-04'&&['renamed-file','source-removed'].includes(criterion)){
  const training=task.context?.training,spec=training?.fileCriteria,folder=training?.trainingFolder;
  if(evidence.tool!=='files.inspect'||!spec||typeof folder!=='string'||typeof result.path!=='string')return false;
  const target=path.win32.join(folder,criterion==='renamed-file'?spec.destination:spec.source);
  if(path.win32.resolve(result.path).toLowerCase()!==path.win32.resolve(target).toLowerCase())return false;
  return criterion==='renamed-file'?result.exists===true&&result.isFile===true&&result.text===spec.text:result.exists===false;
 }
 if(lesson==='lesson-05'&&/^window-[1-4]$/.test(criterion)){
  const expected=task.context?.training?.layoutWindows?.find((w:any)=>w.id===criterion);
  return !!expected&&evidence.tool==='windows.inspect'&&result.handle===expected.handle&&result.pid===expected.pid&&result.title===expected.title&&JSON.stringify(result.bounds)===JSON.stringify(expected.bounds);
 }
 if(['lesson-06','lesson-07'].includes(lesson)&&criterion==='window-screenshot'){
  const fixture=task.context?.training?.visualFixture;return !!fixture&&evidence.tool==='screen.capture'&&result.handle===fixture.handle&&Number.isFinite(result.width)&&result.width>0&&Number.isFinite(result.height)&&result.height>0&&Array.isArray(result.bounds)&&result.bounds.length===4;
 }
 if(lesson==='lesson-06'&&criterion==='visual-click'){
  const fixture=task.context?.training?.visualFixture;return !!fixture&&evidence.tool==='files.inspect'&&typeof result.path==='string'&&path.win32.resolve(result.path).toLowerCase()===path.win32.resolve(fixture.receiptPath).toLowerCase()&&result.exists===true&&result.isFile===true&&result.text==='clicked';
 }
 if(lesson==='lesson-07'&&criterion==='drag-receipt'){
  const fixture=task.context?.training?.visualFixture;return !!fixture&&evidence.tool==='files.inspect'&&typeof result.path==='string'&&path.win32.resolve(result.path).toLowerCase()===path.win32.resolve(fixture.receiptPath).toLowerCase()&&result.exists===true&&result.isFile===true&&result.text==='dropped';
 }
 if(lesson==='lesson-10'&&task.context?.training?.environment==='fixture'&&criterion==='fixture-send'){
  const training=task.context.training;return evidence.tool==='browser.observe'&&result.url===training.fixtureUrl&&typeof training.fixtureMessage==='string'&&typeof result.text==='string'&&result.text.includes('Message yourself')&&result.text.split('\n').some((line:string)=>line.trim()==='Sent locally: '+training.fixtureMessage);
 }
 if(lesson==='lesson-10'&&task.context?.training?.environment==='fixture'&&criterion==='fixture-receipt'){
  const training=task.context.training;return evidence.tool==='files.inspect'&&typeof result.path==='string'&&path.win32.resolve(result.path).toLowerCase()===path.win32.resolve(training.fixtureReceipt).toLowerCase()&&result.exists===true&&result.isFile===true&&result.text===training.fixtureMessage;
 }
 return true;
}

/** Both Notepad observations must concern the same live window and process. */
export function validateLessonEvidenceSet(task:any,evidence:Record<string,any>){
 if(task.context?.training?.lessonId!=='lesson-03')return true;
 const criteria=task.context.training.criteria||[];
 if(!criteria.includes('isolated-notepad-document')||!criteria.includes('exact-text'))return true;
 const window=evidence['isolated-notepad-document']?.content,control=evidence['exact-text']?.content;
 return !!window&&!!control&&window.handle===control.handle&&window.pid===control.pid;
}
