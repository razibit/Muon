export type ActivationMode = 'wake'|'click';
export type VoiceState = 'idle'|'wake'|'connecting'|'listening'|'processing'|'speaking'|'muted'|'error';
export type MuonSettings = {activation:ActivationMode; microphoneId:string; speakerId:string; voiceId:string; volume:number; wakeSensitivity:'low'|'normal'|'high'; pauseMs:number; endPhrases:string[]; startOnLogin:boolean; mascotPosition:{x:number;y:number}|null};
export const defaults:MuonSettings={activation:'wake',microphoneId:'default',speakerId:'default',voiceId:'',volume:0.8,wakeSensitivity:'normal',pauseMs:900,endPhrases:['go ahead','go','yeah','do something'],startOnLogin:false,mascotPosition:null};
export function sanitizeSettings(value:Partial<MuonSettings>):MuonSettings {
 const pos=value.mascotPosition;
 return {activation:value.activation==='click'?'click':'wake', microphoneId:typeof value.microphoneId==='string'?value.microphoneId:'default',speakerId:typeof value.speakerId==='string'?value.speakerId:'default',voiceId:typeof value.voiceId==='string'?value.voiceId:'',volume:Math.min(1,Math.max(0,typeof value.volume==='number'&&Number.isFinite(value.volume)?value.volume:0.8)),wakeSensitivity:value.wakeSensitivity==='low'||value.wakeSensitivity==='high'?value.wakeSensitivity:'normal',pauseMs:Math.min(3000,Math.max(300,typeof value.pauseMs==='number'&&Number.isFinite(value.pauseMs)?Math.round(value.pauseMs):900)),endPhrases:Array.isArray(value.endPhrases)?value.endPhrases.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().slice(0,60)).slice(0,12):defaults.endPhrases,startOnLogin:value.startOnLogin===true,mascotPosition:pos&&Number.isFinite(pos.x)&&Number.isFinite(pos.y)?{x:Math.round(pos.x),y:Math.round(pos.y)}:null};
}
export function restorePosition(saved:{x:number;y:number}|null, displays:{x:number;y:number;width:number;height:number}[], size:{width:number;height:number}){
 const fits=(p:{x:number;y:number},d:{x:number;y:number;width:number;height:number})=>p.x+size.width>d.x&&p.x<d.x+d.width&&p.y+size.height>d.y&&p.y<d.y+d.height;
 const d=(saved&&displays.find(x=>fits(saved,x)))||displays[0];if(!d)return {x:0,y:0};
 const p=saved&&fits(saved,d)?saved:{x:d.x+d.width-size.width-20,y:d.y+d.height-size.height-60};
 return {x:Math.max(d.x,Math.min(p.x,d.x+d.width-size.width)),y:Math.max(d.y,Math.min(p.y,d.y+d.height-size.height))};
}
