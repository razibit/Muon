const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseQuestionAnswer,validateQuestionAnswer,validateInputSchema,questionChoices,validateGraph}=require('../dist/worker/brain/graph.cjs');
const {MetaPlanner}=require('../dist/worker/brain/model.cjs');
const q=(extra={})=>({id:'question',taskId:'task',nodeId:'ask',question:'Choose',outputType:'string',options:[],kind:'input',...extra});

test('boolean, number, text, object, array and any answers retain their types',()=>{
 assert.equal(parseQuestionAnswer(q({outputType:'boolean'}),'yes'),true);
 assert.equal(parseQuestionAnswer(q({outputType:'boolean'}),'no'),false);
 assert.throws(()=>parseQuestionAnswer(q({outputType:'boolean'}),'yes no'),/ambiguous/);
 assert.equal(parseQuestionAnswer(q({outputType:'number'}),'2.5'),2.5);
 assert.equal(parseQuestionAnswer(q(),'Hello'),'Hello');
 assert.deepEqual(parseQuestionAnswer(q({outputType:'object'}),'{"x":1}'),{x:1});
 assert.deepEqual(parseQuestionAnswer(q({outputType:'array'}),'[1,2]'),[1,2]);
 assert.equal(parseQuestionAnswer(q({outputType:'any'}),'123'),'123');
 assert.equal(parseQuestionAnswer(q({outputType:'any',inputSchema:{type:'number'}}),'123'),123);
 validateQuestionAnswer(q({outputType:'any'}),null);
 assert.throws(()=>validateQuestionAnswer(q({outputType:'any'}),undefined),/Enter an answer/);
 const legacyBoolean=q({outputType:'boolean',options:['Approve','Decline']});assert.deepEqual(questionChoices(legacyBoolean).filter(c=>c.valid).map(c=>c.value),[true,false]);
 assert.throws(()=>validateQuestionAnswer(q({outputType:'number'}),Infinity),/number/);
});
test('typed choices and custom answers enforce their declared policy',()=>{
 const restricted=q({outputType:'number',choices:[{label:'Small',value:2},{label:'Large',value:10}],allowOther:false});
 assert.equal(parseQuestionAnswer(restricted,'A'),2);assert.equal(parseQuestionAnswer(restricted,'Large'),10);
 assert.throws(()=>parseQuestionAnswer(restricted,'3'),/available options/);
 assert.throws(()=>validateQuestionAnswer(restricted,'2'),/number/);
 assert.equal(parseQuestionAnswer({...restricted,allowOther:true},'3'),3);
 const legacy=q({options:['Apple','Banana']});assert.equal(parseQuestionAnswer(legacy,'Cherry'),'Cherry');
 assert.equal(parseQuestionAnswer(legacy,'B'),'Banana');
 const ambiguous=q({choices:[{label:'B',value:'first'},{label:'Second',value:'second'}],allowOther:false});assert.throws(()=>parseQuestionAnswer(ambiguous,'B'),/more than one/);
});
test('multi-select and nested structured schemas validate actual values',()=>{
 const multiple=q({outputType:'array',selection:'multiple',choices:[{label:'One',value:1},{label:'Two',value:2}],allowOther:false,inputSchema:{type:'array',items:{type:'number'}}});
 validateQuestionAnswer(multiple,[1,2]);assert.deepEqual(parseQuestionAnswer(multiple,'B'),[2]);
 assert.deepEqual(parseQuestionAnswer(multiple,'One and Two'),[1,2]);
 const ambiguous={...multiple,choices:[...multiple.choices,{label:'One and Two',value:3}]};assert.throws(()=>parseQuestionAnswer(ambiguous,'One and Two'),/ambiguous/);
 assert.throws(()=>validateQuestionAnswer(multiple,[1,3]),/available options/);
 assert.throws(()=>validateQuestionAnswer(multiple,['1']),/number/);
 const schema={type:'object',properties:{name:{type:'string'},enabled:{type:'boolean'},scores:{type:'array',items:{type:'number'}}},required:['name','enabled','scores']};
 const structured=q({outputType:'object',inputSchema:schema});
 validateQuestionAnswer(structured,{name:'Ada',enabled:false,scores:[1,2]});
 assert.throws(()=>validateQuestionAnswer(structured,{name:'Ada',scores:[1]}),/enabled is required/);
 assert.throws(()=>validateQuestionAnswer(structured,{name:'Ada',enabled:true,scores:['1']}),/number/);
 assert.throws(()=>validateInputSchema({type:'string',pattern:'.*'}),/Unsupported/);
});
test('graph question metadata rejects inconsistent choices and supports legacy nodes',()=>{
 const node={id:'ask',kind:'ask',label:'Ask',question:'Choose',output:'answer',outputType:'number',next:'done'};
 const graph=ask=>({id:'fixture',version:1,title:'Fixture',description:'Fixture',inputs:[],outputs:[],entry:'ask',nodes:[ask,{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]});
 assert.doesNotThrow(()=>validateGraph(graph({...node,options:['1','2']})));
 assert.throws(()=>validateGraph(graph({...node,choices:[{label:'Wrong',value:'two'}],allowOther:false})),/Choice value/);
 assert.throws(()=>validateGraph(graph({...node,choices:[{label:'Two',value:2},{label:'Two',value:3}],allowOther:false})),/labels must be distinct/);
 assert.throws(()=>validateGraph(graph({...node,selection:'multiple',choices:[{label:'One',value:1}]})),/array output/);
 assert.throws(()=>validateGraph(graph({...node,inputHint:'folder'})),/text output/);
 assert.deepEqual(questionChoices(q({outputType:'boolean'})).map(c=>c.value),[true,false]);
});
test('new model-generated choices must explicitly declare whether Other is allowed',async()=>{
 let calls=0;const node={id:'ask',kind:'ask',label:'Ask',question:'Choose',output:'answer',outputType:'number',choices:[{label:'Two',value:2}],next:'done'};
 const graph={id:'fixture',version:1,title:'Fixture',description:'Fixture',inputs:[],outputs:[],entry:'ask',nodes:[node,{id:'done',kind:'return',label:'Done',values:{},summary:'Done'}]};
 const planner=new MetaPlanner(async(system)=>{assert.match(system,/allowOther explicitly/);calls++;return {procedure:{...graph,nodes:[{...node,...(calls===1?{}:{allowOther:false})},graph.nodes[1]]},inputs:{}};},{call:async()=>[]});
 const result=await planner.plan({request:'Choose',context:{},frames:[],error:null,pendingAction:null},[],[],new AbortController().signal);
 assert.equal(calls,2);assert.equal(result.procedure.nodes[0].allowOther,false);
});
