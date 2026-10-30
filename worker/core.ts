/** Windows filename validation shared by the file adapter. */
export function renderFilename(template:string, values:Record<string,string>):string {
 const output=template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g,(_,key)=>{const value=values[key]; if(typeof value!=='string'||!value.trim()) throw new Error(`Missing input: ${key}`); return value;});
 if (/\{|\}/.test(output)||!output||output.length>240||/[<>:"/\\|?*\x00-\x1f]/.test(output)||/[. ]$/.test(output)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(output)) throw new Error('The proposed filename is invalid on Windows.');
 return output;
}
