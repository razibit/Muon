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
  'files.list':{files:{type:'array'},entries:{type:'array'}},'files.inspect':{path:{type:'string'},exists:{type:'boolean'},isFile:{type:'boolean'}},
  'files.create':{path:{type:'string'},created:{type:'boolean'}},'data.transform':{value:{}},
 };
 const fields=outputs[name];return {inputSchema,outputSchema:fields?{type:'object',properties:fields,required:Object.keys(fields)}:{},operations:[name],observation:name,dispatchStatus:['not_dispatched','applied','unknown']};
}
