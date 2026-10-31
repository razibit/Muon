export type ActivationMode = 'wake'|'click';
export type VoiceState = 'idle'|'wake'|'connecting'|'listening'|'processing'|'speaking'|'muted'|'error';
export type Point={x:number;y:number};
export type Size={width:number;height:number};
export type Rectangle=Point&Size;
export const MASCOT_BASE_SIZE:Size={width:180,height:188};
export const MASCOT_MIN_SCALE=50, MASCOT_MAX_SCALE=200, MASCOT_SCALE_STEP=5, MASCOT_DEFAULT_SCALE=100;
export type TtsProvider = {id:string; name:string; baseUrl:string; model:string; voice:string};
export type MuonSettings = {ttsProviders:TtsProvider[]; activation:ActivationMode; microphoneId:string; speakerId:string; voiceId:string; volume:number; wakeSensitivity:'low'|'normal'|'high'; pauseMs:number; endPhrases:string[]; startOnLogin:boolean; mascotPosition:Point|null; mascotScale:number; mascotVisible:boolean};
export const defaults:MuonSettings={ttsProviders:[],activation:'wake',microphoneId:'default',speakerId:'default',voiceId:'',volume:0.8,wakeSensitivity:'normal',pauseMs:900,endPhrases:['go ahead','go','yeah','do something'],startOnLogin:false,mascotPosition:null,mascotScale:MASCOT_DEFAULT_SCALE,mascotVisible:true};
export function sanitizeMascotScale(value:unknown):number {
 if(typeof value!=='number'||!Number.isFinite(value))return MASCOT_DEFAULT_SCALE;
 return Math.min(MASCOT_MAX_SCALE,Math.max(MASCOT_MIN_SCALE,Math.round(value/MASCOT_SCALE_STEP)*MASCOT_SCALE_STEP));
}
export function mascotSize(scale:number):Size {
 const factor=sanitizeMascotScale(scale)/100;
 return {width:Math.round(MASCOT_BASE_SIZE.width*factor),height:Math.round(MASCOT_BASE_SIZE.height*factor)};
}
export function fitMascotSize(scale:number,area:Size):Size&{effectiveScale:number;limited:boolean} {
 const requested=sanitizeMascotScale(scale),factor=Math.max(0,Math.min(requested/100,area.width/MASCOT_BASE_SIZE.width,area.height/MASCOT_BASE_SIZE.height));
 return {width:Math.max(1,Math.min(area.width,Math.round(MASCOT_BASE_SIZE.width*factor))),height:Math.max(1,Math.min(area.height,Math.round(MASCOT_BASE_SIZE.height*factor))),effectiveScale:Math.round(factor*100),limited:factor<requested/100-0.000001};
}
export function clampPosition(position:Point,area:Rectangle,size:Size):Point {
 return {x:Math.max(area.x,Math.min(Math.round(position.x),area.x+area.width-size.width)),y:Math.max(area.y,Math.min(Math.round(position.y),area.y+area.height-size.height))};
}
export function resizeScaleFromDrag(startScale:number,start:Point,current:Point):number {
 const dx=start.x-current.x,dy=start.y-current.y,{width,height}=MASCOT_BASE_SIZE;
 return sanitizeMascotScale(startScale+100*(dx*width+dy*height)/(width*width+height*height));
}
export function sanitizeSettings(value:Partial<MuonSettings>):MuonSettings {
 const pos=value.mascotPosition;
 return {ttsProviders:Array.isArray(value.ttsProviders)?value.ttsProviders.filter(p=>p&&typeof p.id==='string'&&/^[a-zA-Z0-9-]{1,80}$/.test(p.id)&&typeof p.name==='string'&&typeof p.baseUrl==='string'&&typeof p.model==='string'&&typeof p.voice==='string').map(p=>({id:p.id,name:p.name.slice(0,100),baseUrl:p.baseUrl.slice(0,1000),model:p.model.slice(0,200),voice:p.voice.slice(0,200)})).slice(0,50):[],activation:value.activation==='click'?'click':'wake', microphoneId:typeof value.microphoneId==='string'?value.microphoneId:'default',speakerId:typeof value.speakerId==='string'?value.speakerId:'default',voiceId:typeof value.voiceId==='string'?value.voiceId:'',volume:Math.min(1,Math.max(0,typeof value.volume==='number'&&Number.isFinite(value.volume)?value.volume:0.8)),wakeSensitivity:value.wakeSensitivity==='low'||value.wakeSensitivity==='high'?value.wakeSensitivity:'normal',pauseMs:Math.min(3000,Math.max(300,typeof value.pauseMs==='number'&&Number.isFinite(value.pauseMs)?Math.round(value.pauseMs):900)),endPhrases:Array.isArray(value.endPhrases)?value.endPhrases.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().slice(0,60)).slice(0,12):defaults.endPhrases,startOnLogin:value.startOnLogin===true,mascotPosition:pos&&Number.isFinite(pos.x)&&Number.isFinite(pos.y)?{x:Math.round(pos.x),y:Math.round(pos.y)}:null,mascotScale:sanitizeMascotScale(value.mascotScale),mascotVisible:value.mascotVisible!==false};
}
export function restorePosition(saved:{x:number;y:number}|null, displays:{x:number;y:number;width:number;height:number}[], size:{width:number;height:number}){
 const fits=(p:{x:number;y:number},d:{x:number;y:number;width:number;height:number})=>p.x+size.width>d.x&&p.x<d.x+d.width&&p.y+size.height>d.y&&p.y<d.y+d.height;
 const d=(saved&&displays.find(x=>fits(saved,x)))||displays[0];if(!d)return {x:0,y:0};
 const p=saved&&fits(saved,d)?saved:{x:d.x+d.width-size.width-20,y:d.y+d.height-size.height-20};
 return clampPosition(p,d,size);
}
