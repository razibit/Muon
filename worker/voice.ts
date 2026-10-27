export function normalizeWords(text:string):string { return text.toLowerCase().replace(/[^a-z0-9\s]/g,' ').replace(/\s+/g,' ').trim(); }
export function stripWakePhrase(text:string):string { return text.replace(/^\s*hey\s+(?:muon|moon|mew\s*on|me\s+on)\b[\s,.:;!?-]*/i,'').trim(); }
export function parseEndPhrase(existing:string, next:string, phrases:string[]):{text:string;commit:boolean} {
 const previous=existing.trim(), current=stripWakePhrase(next).trim();
 const normalized=normalizeWords(current);
 if(previous && phrases.some(p=>normalizeWords(p)===normalized)) return {text:previous,commit:true};
 for(const phrase of phrases.map(p=>p.trim()).filter(p=>p.includes(' '))){
  const escaped=phrase.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=current.match(new RegExp(`^(.*\\S)\\s*[,;:]?\\s+${escaped}[.!?]*$`,'i'));
  if(match && match[1].replace(/[,;:]+$/, '').trim()) return {text:[previous,match[1].replace(/[,;:]+$/, '').trim()].filter(Boolean).join(' '),commit:true};
 }
 return {text:[previous,current].filter(Boolean).join(' '),commit:false};
}
