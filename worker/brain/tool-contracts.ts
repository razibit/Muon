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
 if(name==='files.create')inputSchema={type:'object',properties:{path:{type:'string'},text:{type:'string'}},required:['path'],additionalProperties:false};
 const outputs:Record<string,Record<string,any>>={
  'environment.folders':{folders:{type:'object'}},'apps.find':{apps:{type:'array'}},
  'apps.inspect':{target:{type:'string'},matched:{type:'boolean'},windows:{type:'array'}},
  'windows.inspect':{handle:{type:'number'},pid:{type:'number'},title:{type:'string'},bounds:{type:'array'},controls:{type:'array'},observedAt:{type:'number'}},
  'windows.monitors':{monitors:{type:'array'},observedAt:{type:'number'}},
  'windows.readControl':{handle:{type:'number'},pid:{type:'number'},name:{type:'string'},controlType:{type:'string'},value:{type:'string'},enabled:{type:'boolean'},observedAt:{type:'number'}},
  'files.list':{files:{type:'array'},entries:{type:'array'}},'files.inspect':{path:{type:'string'},exists:{type:'boolean'},isFile:{type:'boolean'}},
  'files.create':{path:{type:'string'},created:{type:'boolean'}},'data.transform':{value:{}},
 'browser.observe':{url:{type:'string'},title:{type:'string'},text:{type:'string'},snapshot:{},observedAt:{type:'number'},securityChallenge:{type:'boolean'},handle:{type:'number'},profileId:{type:'string'},tabId:{type:'number'},route:{type:'string'}},
  'browser.tabs':{tabs:{type:'array'},selectedTabId:{anyOf:[{type:'number'},{type:'null'}]},selectedProfileId:{type:'string'},connected:{type:'boolean'},complete:{type:'boolean'},reason:{type:'string'},route:{type:'string'},content:{type:'array'}},
  'browser.element':{role:{type:'string'},name:{type:'string'},value:{anyOf:[{type:'string'},{type:'null'}]},disabled:{type:'boolean'},bounds:{type:'object'},url:{type:'string'},observedAt:{type:'number'}},
  'browser.media':{url:{type:'string'},title:{type:'string'},channel:{type:'string'},videoId:{type:'string'},present:{type:'boolean'},muted:{anyOf:[{type:'boolean'},{type:'null'}]},paused:{type:'boolean'},currentTime:{type:'number'},readyState:{type:'number'},error:{anyOf:[{type:'number'},{type:'null'}]},adPlaying:{anyOf:[{type:'boolean'},{type:'null'}]},advancedBy:{type:'number'},playing:{type:'boolean'},observedAt:{type:'number'}},
 };
 const fields=outputs[name];
 const outputSchema=name==='files.inspect'?{type:'object',properties:{...fields,size:{type:'number'},mtime:{type:'number'},text:{type:'string'}},required:['path','exists','isFile']}:['browser.observe','browser.tabs'].includes(name)?{type:'object',properties:fields}:fields?{type:'object',properties:fields,required:Object.keys(fields)}:{};
 return {inputSchema,outputSchema,operations:[name],observation:name,dispatchStatus:['not_dispatched','applied','unknown']};
}
