import React,{useEffect,useId,useRef,useState} from 'react';
import {parseAnswer,questionChoices,validateQuestionAnswer,validateInputSchema} from '../worker/brain/graph';
import type {InputSchema,Question,ValueType} from '../worker/brain/graph';
import './question.css';

type Props={question:Question;onAnswer:(question:Question,value:unknown)=>Promise<void>;onLater?:()=>void;floating?:boolean;externalError?:{questionId:string;taskId:string;message:string;id:string}|null};
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function blank(schema:InputSchema):unknown{return schema.type==='object'?{}:schema.type==='array'?[]:undefined;}
type Draft={raw:string;other:boolean;selected:unknown[];error:string;anyType:ValueType|'null';otherType:ValueType;otherStructured:unknown;structured:unknown};
export function useQuestionDraft(question:Question){
 const initial=useRef<Draft>({raw:'',other:false,selected:[],error:'',anyType:'string',otherType:'string',otherStructured:undefined,structured:question.inputSchema?.type==='object'?{}:question.inputSchema?.type==='array'?[]:undefined});
 const [draft,setDraft]=useState(initial.current),current=useRef(initial.current),source=useRef(crypto.randomUUID()),sequence=useRef(0),revision=useRef(-1),pending=useRef<{sequence:number;patch:Partial<Draft>}[]>([]);
 useEffect(()=>{
  let live=true;
  const receive=(update:any)=>{if(!live||!update||update.taskId!==question.taskId||update.questionId!==question.id||update.revision<=revision.current)return;revision.current=update.revision;if(update.source===source.current)pending.current=pending.current.filter(p=>p.sequence>update.sequence);let next={...initial.current,...update.values};for(const item of pending.current)next={...next,...item.patch};current.current=next;setDraft(next);};
  const off=window.muon.onQuestionDraft(receive);window.muon.state().then(s=>receive(s.questionDraft)).catch(()=>{});return()=>{live=false;off();};
 },[question.taskId,question.id]);
 const update=(patch:Partial<Draft>)=>{const next={...current.current,...patch},n=++sequence.current;current.current=next;setDraft(next);pending.current.push({sequence:n,patch});window.muon.questionDraft({taskId:question.taskId,questionId:question.id,source:source.current,sequence:n,patch});};
 return {draft,update};
}

function SchemaField({schema,label,value,onChange,required=false}:{schema:InputSchema;label:string;value:unknown;onChange:(v:unknown)=>void;required?:boolean}){
 const id=useId(),name=schema.title||label;
 if(schema.enum){const index=schema.enum.findIndex(v=>same(v,value));return <label className="q-field" htmlFor={id}><span id={`${id}-label`}>{name}{required?' *':''}</span><select id={id} aria-labelledby={`${id}-label`} aria-required={required||undefined} value={index<0?'':String(index)} onChange={e=>onChange(e.target.value===''?undefined:schema.enum![Number(e.target.value)])}><option value="">Choose an option</option>{schema.enum.map((v,i)=><option value={i} key={i}>{typeof v==='string'?v:JSON.stringify(v)}</option>)}</select>{schema.description&&<small>{schema.description}</small>}</label>;}
 if(schema.type==='object'){
  const obj=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
  return <fieldset className="q-group"><legend>{name}{required?' *':''}</legend>{schema.description&&<small>{schema.description}</small>}{Object.entries(schema.properties||{}).map(([key,child])=><SchemaField key={key} schema={child} label={key} value={obj[key]} required={schema.required?.includes(key)} onChange={v=>{const next={...obj};if(v===undefined)delete next[key];else next[key]=v;onChange(next);}}/>)}</fieldset>;
 }
 if(schema.type==='array'){
  const values=Array.isArray(value)?value:[];
  return <fieldset className="q-group"><legend>{name}{required?' *':''}</legend>{schema.description&&<small>{schema.description}</small>}{values.map((item,i)=><div className="q-list-item" key={i}><SchemaField schema={schema.items!} label={`Item ${i+1}`} value={item} required onChange={v=>onChange(values.map((x,n)=>n===i?v:x))}/><button type="button" className="q-subtle" onClick={()=>onChange(values.filter((_,n)=>n!==i))}>Remove</button></div>)}<button type="button" className="q-subtle" onClick={()=>onChange([...values,blank(schema.items!)])}>Add item</button></fieldset>;
 }
 if(schema.type==='boolean')return <label className="q-field" htmlFor={id}><span id={`${id}-label`}>{name}{required?' *':''}</span><select id={id} aria-labelledby={`${id}-label`} aria-required={required||undefined} value={value===true?'yes':value===false?'no':''} onChange={e=>onChange(e.target.value===''?undefined:e.target.value==='yes')}><option value="">Choose Yes or No</option><option value="yes">Yes</option><option value="no">No</option></select>{schema.description&&<small>{schema.description}</small>}</label>;
 return <label className="q-field" htmlFor={id}><span id={`${id}-label`}>{name}{required?' *':''}</span><input id={id} aria-labelledby={`${id}-label`} aria-required={required||undefined} type={schema.type==='number'?'number':'text'} step={schema.type==='number'?'any':undefined} value={value===undefined?'':String(value)} onChange={e=>onChange(e.target.value===''?undefined:schema.type==='number'?Number(e.target.value):e.target.value)}/>{schema.description&&<small>{schema.description}</small>}</label>;
}

export function QuestionForm({question,onAnswer,onLater,floating=false,externalError}:Props){
 const id=useId(),title=useRef<HTMLHeadingElement>(null),content=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement|HTMLTextAreaElement>(null),busyRef=useRef(false);
 const {draft,update}=useQuestionDraft(question),{raw,other,selected,error,anyType,otherType,otherStructured,structured}=draft;
 const setRaw=(value:string)=>update({raw:value}),setOther=(value:boolean)=>update({other:value}),setSelected=(value:unknown[])=>update({selected:value}),setError=(value:string)=>update({error:value}),setAnyType=(value:ValueType|'null')=>update({anyType:value}),setOtherType=(value:ValueType)=>update({otherType:value}),setOtherStructured=(value:unknown)=>update({otherStructured:value}),setStructured=(value:unknown)=>update({structured:value});
 const [busy,setBusy]=useState(false);
 const showError=(message:string)=>{setError(message);void window.muon.questionErrorSpeech(question.taskId,question.id,message).catch(()=>{});};
 let schema:InputSchema|undefined;try{if(question.inputSchema){validateInputSchema(question.inputSchema);schema=question.inputSchema;}}catch{}
 const isMultiple=question.selection==='multiple',hasDeclaredChoices=!!(question.choices?.length||question.options?.length),showAnyType=question.outputType==='any'&&!schema&&!hasDeclaredChoices&&!question.inputHint;
 const effectiveType:ValueType=question.outputType==='any'?(schema?.type||(anyType==='null'?'any':anyType)):question.outputType;
 const choices=showAnyType&&anyType==='boolean'?[{label:'Yes',value:true,valid:true},{label:'No',value:false,valid:true}]:showAnyType&&anyType==='null'?[{label:'No value (null)',value:null,valid:true}]:questionChoices(question),allowOther=hasDeclaredChoices&&question.allowOther!==false;
 const structuredForm=!!schema&&(schema.type==='object'||schema.type==='array'||other&&!!schema.enum)&&!isMultiple&&(!choices.length||other);
 const otherSchema=isMultiple&&other?schema?.items:undefined,otherSchemaForm=!!otherSchema&&(otherSchema.type==='object'||otherSchema.type==='array'||!!otherSchema.enum);
 const customType:ValueType=isMultiple?(otherSchema?.type||otherType):effectiveType;
 const rawFieldVisible=!choices.length&&!structuredForm||other&&!structuredForm&&!otherSchemaForm;
 useEffect(()=>{if(floating){if(!choices.length&&!structuredForm)input.current?.focus();else title.current?.focus();}},[question.id,floating]);
 useEffect(()=>{if(other)input.current?.focus();},[other]);
 useEffect(()=>{if(externalError?.questionId===question.id&&externalError.taskId===question.taskId)setError(externalError.message);},[externalError?.id,question.id,question.taskId]);
 useEffect(()=>{if(!floating||!content.current)return;const element=content.current,report=()=>window.muon.questionHeight(question.id,element.getBoundingClientRect().height);const observer=new ResizeObserver(report);observer.observe(element);report();return()=>observer.disconnect();},[question.id,floating]);
 const submit=async(value:unknown)=>{
  if(busyRef.current)return;setError('');
  try{validateQuestionAnswer(question,value);busyRef.current=true;setBusy(true);await onAnswer(question,value);}
  catch(e:any){showError(String(e?.message||e));}
  finally{busyRef.current=false;setBusy(false);}
 };
 const submitText=()=>{
  try{
   if(structuredForm){void submit(structured);return;}
   if(isMultiple){let values=selected;if(other){if(otherSchemaForm){if(otherStructured===undefined)throw new Error('Enter your other answer.');values=[...values,otherStructured];}else{if(!raw.trim())throw new Error('Enter your other answer.');values=[...values,parseAnswer(customType,raw)];}}void submit(values);return;}
   if(effectiveType==='string'&&!['file','folder'].includes(question.inputHint||'')){
    if(!raw.trim())throw new Error('Enter a message.');if(busyRef.current)return;busyRef.current=true;setBusy(true);setError('');
    void window.agent.call('submitTask',{text:raw}).catch(e=>showError(String(e?.message||e))).finally(()=>{busyRef.current=false;setBusy(false);});return;
   }
   if(!raw.trim())throw new Error('Enter an answer.');void submit(parseAnswer(effectiveType,raw));
  }catch(e:any){showError(String(e?.message||e));}
 };
 const choosePath=async(kind:'file'|'folder')=>{try{const path=await window.agent.choose(kind);if(path)setRaw(path);}catch(e:any){showError(String(e?.message||e));}};
 return <section className="q-card" role="dialog" aria-labelledby={id} aria-busy={busy}>
  <div className="q-card-inner" ref={content}><div className="q-eyebrow"><span className="q-pulse"/> INPUT NEEDED</div><h3 id={id} tabIndex={-1} ref={title}>{question.question}</h3>
   {showAnyType&&<label className="q-field">Answer type<select value={anyType} onChange={e=>{setAnyType(e.target.value as ValueType|'null');setRaw('');setError('');}}><option value="string">Text</option><option value="number">Number</option><option value="boolean">Yes or No</option><option value="object">Object</option><option value="array">List</option><option value="null">No value (null)</option></select></label>}
   {choices.length>0&&<div className={'q-choices '+(effectiveType==='boolean'&&!hasDeclaredChoices?'q-yesno':'')} role={isMultiple?'group':undefined} aria-label={isMultiple?'Choose all that apply':undefined}>
    {choices.map((choice,i)=>isMultiple?<label className="q-choice q-check" key={i}><input type="checkbox" checked={selected.some(v=>same(v,choice.value))} disabled={busy||!choice.valid} onChange={e=>setSelected(e.target.checked?[...selected,choice.value]:selected.filter(v=>!same(v,choice.value)))}/><span>{choice.label}</span></label>:<button type="button" className="q-choice" key={i} disabled={busy||!choice.valid} onClick={()=>void submit(choice.value)}>{effectiveType!=='boolean'&&<span className="q-letter">{String.fromCharCode(65+i)}</span>}<span>{choice.label}</span></button>)}
    {allowOther&&<button type="button" className={'q-choice q-other '+(other?'selected':'')} aria-pressed={other} onClick={()=>{setOther(!other);setError('');if(!other&&isMultiple&&schema?.items&&otherStructured===undefined)setOtherStructured(blank(schema.items));}} disabled={busy}>{choices.some(c=>c.label.trim().toLowerCase()==='other')?'Other (type an answer)':'Other'}</button>}
   </div>}
   {choices.some(c=>!c.valid)&&<p className="q-note">Some options cannot be converted to the required answer type.</p>}
   {structuredForm&&<SchemaField schema={schema!} label={other?'Other answer':'Answer'} value={structured} onChange={setStructured} required/>}
   {isMultiple&&other&&!otherSchema&&<label className="q-field">Other answer type<select value={otherType} onChange={e=>{setOtherType(e.target.value as ValueType);setRaw('');}}><option value="string">Text</option><option value="number">Number</option><option value="boolean">Yes or No</option><option value="object">Object</option><option value="array">List</option></select></label>}
   {otherSchemaForm&&<SchemaField schema={otherSchema!} label="Other answer" value={otherStructured} onChange={setOtherStructured} required/>}
   {!rawFieldVisible&&raw.trim()&&<p className="q-note q-draft-note">Typed draft: {raw}</p>}
   {rawFieldVisible&&<label className="q-field" htmlFor={`${id}-answer`}><span>{other?'Other answer':'Your answer'}</span>{customType==='object'||customType==='array'||question.inputHint==='multiline'?<textarea ref={input as React.RefObject<HTMLTextAreaElement>} id={`${id}-answer`} rows={4} value={raw} onChange={e=>setRaw(e.target.value)} placeholder={customType==='array'?'Enter a JSON array':customType==='object'?'Enter a JSON object':'Type your answer'}/>:customType==='boolean'&&other?<select id={`${id}-answer`} value={raw} onChange={e=>setRaw(e.target.value)}><option value="">Choose Yes or No</option><option value="Yes">Yes</option><option value="No">No</option></select>:<input ref={input as React.RefObject<HTMLInputElement>} id={`${id}-answer`} type={customType==='number'?'number':'text'} step={customType==='number'?'any':undefined} value={raw} onChange={e=>setRaw(e.target.value)} placeholder={customType==='number'?'Enter a number':'Type your answer'} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();submitText();}}}/>}</label>}
   {(question.inputHint==='file'||question.inputHint==='folder')&&(!choices.length||other)&&<button type="button" className="q-subtle" onClick={()=>void choosePath(question.inputHint as 'file'|'folder')}>Choose {question.inputHint}</button>}
   {error&&<p className="q-error" role="alert">{error}</p>}
   <div className="q-actions">{(structuredForm||!choices.length||other||isMultiple)&&<button type="button" className="q-primary" disabled={busy} onClick={submitText}>{busy?'Sending…':'Send answer'}</button>}<button type="button" className="q-subtle" onClick={()=>window.muon.talk().catch(e=>showError(e.message))}>Talk</button>{onLater&&<button type="button" className="q-subtle" onClick={onLater}>Later</button>}<button type="button" className="q-subtle" onClick={()=>window.muon.stop().catch(e=>showError(e.message))}>Stop task</button></div>
  </div>
 </section>;
}

export function AppQuestionPrompt(props:Props){return <div className="q-app-overlay"><div className="q-app-holder"><div className="q-app-mascot" aria-hidden="true"><img src="./muon-mascot.png" alt=""/><img className="q-paw q-paw-left" src="./muon-mascot.png" alt=""/><img className="q-paw q-paw-right" src="./muon-mascot.png" alt=""/></div><QuestionForm {...props}/></div></div>;}
