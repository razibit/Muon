export type Skill = {kind?:'file-rename'|'browser-search';browserRole?:'searchbox';browserName?:string;id:string; version:number; origin:'learned'|'seed'|'generated'|'repaired'; status:'candidate'|'verified'|'stale'; goal:string; sourceUrl:string; sourceText:string; sourceDigest?:string; template:string; parameters:{name:string;example:string}[]; observedSource:string; observedResult:string; evidence:unknown[]; createdAt:string; successCount:number;};
export function renderFilename(template:string, values:Record<string,string>):string {
 const output=template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g,(_,key)=>{const value=values[key]; if(typeof value!=='string'||!value.trim()) throw new Error(`Missing input: ${key}`); return value;});
 if (/\{|\}/.test(output)||!output||output.length>240||/[<>:"/\\|?*\x00-\x1f]/.test(output)||/[. ]$/.test(output)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(output)) throw new Error('The proposed filename is invalid on Windows.');
 return output;
}
export function inferRename(before:{name:string;size:number;mtime:number}[],after:{name:string;size:number;mtime:number}[]) {
 const old=before.filter(x=>!after.some(y=>y.name===x.name)); const added=after.filter(x=>!before.some(y=>y.name===x.name));
 const matches=old.flatMap(a=>added.filter(b=>a.size===b.size&&Math.abs(a.mtime-b.mtime)<2).map(b=>({from:a.name,to:b.name})));
 if(matches.length!==1) throw new Error('Could not identify exactly one rename. Repeat the teaching session with one file change.');
 return matches[0];
}
export function checkSource(saved:string,current:string){return current.includes(saved);}

export function estimateMetaCost(usage:{prompt_tokens:number;completion_tokens:number;prompt_tokens_details?:{cached_tokens?:number}}|undefined,model:string):number|null {
 if(!usage||!/^muse-spark-1\.[123]$/.test(model))return null;
 const cached=usage.prompt_tokens_details?.cached_tokens||0;
 return ((usage.prompt_tokens-cached)*1.25+cached*0.15+usage.completion_tokens*4.25)/1e6;
}
export function backgroundBudgetAllows(usages:{scope:string;day:string;estimatedCost:number|null}[],day:string,limit:number,reserve:number):boolean {
 const today=usages.filter(x=>x.scope==='background'&&x.day===day);
 return !today.some(x=>x.estimatedCost===null)&&today.reduce((sum,x)=>sum+(x.estimatedCost||0),0)+reserve<=limit;
}
