/** A click needs no value; editing, selecting and key actions do. */
export function validateBrowserActionArgs(args:any){
 if(['fill','press','select','check','upload'].includes(args?.action)&&!Object.hasOwn(args,'value'))throw new Error('browser.act requires argument value for '+args.action+'.');
}
/** Parse only unambiguous numeric measurements; retain the reported unit. */
export function parseMeasurement(text:unknown){
 if(typeof text!=='string'||text.length>100)throw new Error('Provide a short observed measurement.');
 const match=text.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(px|%|°|deg|em|rem|pt|in|cm|mm)?$/i);if(!match)throw new Error('The observed measurement is not an unambiguous number and unit.');
 const value=Number(match[1]);if(!Number.isFinite(value))throw new Error('The observed measurement is not finite.');return {raw:text,value,unit:match[2]?(match[2]==='°'?'°':match[2].toLowerCase()):null};
}
/** Validate literal pointer points while allowing values bound later by a graph. */
export function validatePointerPoints(args:any){
 if(!['click','drag','stroke'].includes(args?.action)||!Array.isArray(args.points))return;
 if(args.points.length>500||args.action==='click'&&args.points.length!==1||args.action!=='click'&&args.points.length<2)throw new Error('browser.pointer needs one click point or 2 to 500 stroke or drag points.');
 const ref=(v:any)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===1&&typeof v.$ref==='string';
 for(const p of args.points){if(ref(p))continue;if(!p||typeof p!=='object'||Array.isArray(p)||!Object.hasOwn(p,'x')||!Object.hasOwn(p,'y')||Object.keys(p).some(k=>!['x','y'].includes(k))||![p.x,p.y].every(v=>ref(v)||typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1000))throw new Error('browser.pointer points must be objects with numeric x and y between 0 and 1000.');}
}
export function toolSchemas(name:string,parameters:Record<string,string>){
 const properties:Record<string,any>={};
 for(const [key,description] of Object.entries(parameters)){
  let type:any={};
  if(/^(object|\{)/i.test(description))type={type:'object'};
  else if(/^array|^[a-z]+\[\]/i.test(description))type={type:'array'};
  else if(/^boolean/i.test(description))type={type:'boolean'};
  else if(/^number/i.test(description))type={type:'number'};
  else if(!/^(any|value|string,)/i.test(description))type={type:'string'};
  properties[key]={...type,description};
 }
 let inputSchema:any={type:'object',properties,required:Object.entries(parameters).filter(([,v])=>!v.includes('optional')).map(([k])=>k),additionalProperties:false};
 if(name==='data.transform')inputSchema={type:'object',properties:{operation:{type:'string',enum:['pathJoin','get','select','equals','includes','length','concat']},values:{},field:{type:'string'},equals:{}},required:['operation','values'],additionalProperties:false};
 if(name==='browser.pointer')inputSchema={type:'object',properties:{action:{type:'string',enum:['click','drag','stroke','moveSelection']},captureId:{type:'string'},points:{type:'array',items:{type:'object',properties:{x:{type:'number',minimum:0,maximum:1000},y:{type:'number',minimum:0,maximum:1000}},required:['x','y'],additionalProperties:false}},dx:{type:'number'},dy:{type:'number'}},required:['action'],additionalProperties:false};
 if(name==='browser.act')inputSchema={type:'object',properties:{role:{type:'string'},name:{type:'string'},action:{type:'string',enum:['click','fill','press','select','check','upload']},value:{}},required:['role','name','action'],additionalProperties:false};
 if(name==='files.create')inputSchema={type:'object',properties:{path:{type:'string'},text:{type:'string'}},required:['path'],additionalProperties:false};
 const outputs:Record<string,Record<string,any>>={
  'environment.folders':{folders:{type:'object'}},'apps.find':{apps:{type:'array'}},
  'apps.inspect':{target:{type:'string'},matched:{type:'boolean'},windows:{type:'array'}},
  'windows.inspect':{handle:{type:'number'},pid:{type:'number'},title:{type:'string'},bounds:{type:'array'},controls:{type:'array'},observedAt:{type:'number'}},
  'windows.monitors':{monitors:{type:'array'},observedAt:{type:'number'}},
  'windows.readControl':{handle:{type:'number'},pid:{type:'number'},name:{type:'string'},controlType:{type:'string'},value:{type:'string'},enabled:{type:'boolean'},observedAt:{type:'number'}},
  'files.list':{files:{type:'array'},entries:{type:'array'}},'files.inspect':{path:{type:'string'},exists:{type:'boolean'},isFile:{type:'boolean'}},
  'files.create':{path:{type:'string'},created:{type:'boolean'}},'data.transform':{value:{}},'data.measure':{raw:{type:'string'},value:{type:'number'},unit:{anyOf:[{type:'string'},{type:'null'}]}},
 'browser.observe':{url:{type:'string'},title:{type:'string'},text:{type:'string'},snapshot:{},observedAt:{type:'number'},securityChallenge:{type:'boolean'},handle:{type:'number'},profileId:{type:'string'},tabId:{type:'number'},route:{type:'string'}},
  'browser.tabs':{tabs:{type:'array'},selectedTabId:{anyOf:[{type:'number'},{type:'null'}]},selectedProfileId:{type:'string'},connected:{type:'boolean'},complete:{type:'boolean'},reason:{type:'string'},route:{type:'string'},content:{type:'array'}},
  'browser.element':{role:{type:'string'},name:{type:'string'},value:{anyOf:[{type:'string'},{type:'null'}]},disabled:{type:'boolean'},selected:{anyOf:[{type:'boolean'},{type:'null'}]},focused:{anyOf:[{type:'boolean'},{type:'null'}]},bounds:{type:'object'},url:{type:'string'},observedAt:{type:'number'}},
  'browser.inputDetail':{role:{type:'string'},name:{type:'string'},targetBounds:{type:'object'},candidates:{type:'array'},truncated:{type:'boolean'},url:{type:'string'},observedAt:{type:'number'}},
  'browser.controlState':{role:{type:'string'},name:{type:'string'},disabled:{type:'boolean'},expanded:{anyOf:[{type:'boolean'},{type:'null'}]},pressed:{anyOf:[{type:'boolean'},{type:'null'}]},selected:{anyOf:[{type:'boolean'},{type:'null'}]},url:{type:'string'},profileId:{type:'string'},tabId:{type:'number'},observedAt:{type:'number'}},
  'browser.selection':{url:{type:'string'},tabId:{type:'number'},profileId:{type:'string'},x:{type:'number'},y:{type:'number'},width:{type:'number'},height:{type:'number'},centerX:{type:'number'},centerY:{type:'number'},viewportWidth:{type:'number'},viewportHeight:{type:'number'},zoom:{type:'string'},redHeart:{type:'boolean'},observedAt:{type:'number'},widthRatio:{type:'number'},heightRatio:{type:'number'},shiftX:{type:'number'},meetsTrainingTransform:{type:'boolean'}},
  'browser.selectionDelta':{deltaX:{type:'number'},deltaY:{type:'number'},widthChange:{type:'number'},heightChange:{type:'number'},matches:{type:'boolean'},url:{type:'string'},tabId:{type:'number'},profileId:{type:'string'},observedAt:{type:'number'}},
  'browser.media':{url:{type:'string'},title:{type:'string'},channel:{type:'string'},videoId:{type:'string'},present:{type:'boolean'},muted:{anyOf:[{type:'boolean'},{type:'null'}]},paused:{type:'boolean'},currentTime:{type:'number'},readyState:{type:'number'},error:{anyOf:[{type:'number'},{type:'null'}]},adPlaying:{anyOf:[{type:'boolean'},{type:'null'}]},advancedBy:{type:'number'},playing:{type:'boolean'},observedAt:{type:'number'}},
 };
 const fields=outputs[name];
 const outputSchema=name==='files.inspect'?{type:'object',properties:{...fields,size:{type:'number'},mtime:{type:'number'},text:{type:'string'}},required:['path','exists','isFile']}:['browser.observe','browser.tabs','browser.selection'].includes(name)?{type:'object',properties:fields}:name==='browser.element'?{type:'object',properties:fields,required:Object.keys(fields).filter(key=>!['selected','focused'].includes(key))}:fields?{type:'object',properties:fields,required:Object.keys(fields)}:{};
 return {inputSchema,outputSchema,operations:[name],observation:name,dispatchStatus:['not_dispatched','applied','unknown']};
}
