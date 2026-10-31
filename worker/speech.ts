import {questionChoices} from './brain/graph';
import type {Question} from './brain/graph';

/** Use the same labels and enabled choices as the visible question. */
export function spokenQuestion(question:Question):string {
 const choices=questionChoices(question).filter(choice=>choice.valid).map(choice=>choice.label.trim()).filter(Boolean);
 if((question.choices?.length||question.options?.length)&&question.allowOther!==false)
  choices.push(choices.some(label=>label.toLowerCase()==='other')?'Other, type an answer':'Other');
 if(!choices.length)return question.question.trim();
 const instruction=question.selection==='multiple'?'You can choose more than one.':'Your options are:';
 return `${question.question.trim()} ${instruction} ${choices.join(', ')}.`;
}

/** Read the values displayed in the task result as well as its summary. */
export function spokenResult(summary:string,values:Record<string,unknown>):string {
 const entries=Object.entries(values).map(([name,value])=>{
  const rendered=typeof value==='string'?value:JSON.stringify(value);
  return rendered===undefined?'':`${name}: ${rendered}`;
 }).filter(Boolean);
 return entries.length?`${summary.trim()} Results: ${entries.join('. ')}.`:summary.trim();
}

/** Keep all text, splitting at sentence or word boundaries when possible. */
export function splitSpeech(text:string,limit=1400):string[] {
 if(!Number.isInteger(limit)||limit<2)throw new Error('Invalid speech segment length.');
 const parts:string[]=[];let remaining=text;
 while(remaining.length>limit){
  let end=limit;
  if(/[\uD800-\uDBFF]/.test(remaining[end-1])&&/[\uDC00-\uDFFF]/.test(remaining[end]))end--;
  const prefix=remaining.slice(0,end),boundary=Math.max(prefix.lastIndexOf('. '),prefix.lastIndexOf('? '),prefix.lastIndexOf('! '),prefix.lastIndexOf('\n'),prefix.lastIndexOf(' '));
  if(boundary>=Math.floor(end/2))end=boundary+1;
  parts.push(remaining.slice(0,end));remaining=remaining.slice(end);
 }
 if(remaining)parts.push(remaining);
 return parts;
}
