export {};
declare global {
 interface Window {
  agent:{call:(op:string,args?:any)=>Promise<any>;choose:(kind:string)=>Promise<string>;onEvent:(fn:(event:any)=>void)=>()=>void};
  muon:{ttsSave:(value:any)=>Promise<any>;ttsRemove:(id:string)=>Promise<any>;ttsTest:(id:string)=>Promise<void>;state:()=>Promise<any>;saveSettings:(patch:any)=>Promise<any>;saveKey:(key:string)=>Promise<any>;voices:()=>Promise<{id:string;name:string}[]>;talk:()=>Promise<void>;pause:()=>Promise<void>;stop:()=>Promise<void>;open:(view?:string)=>Promise<void>;menu:()=>Promise<void>;questionErrorSpeech:(taskId:string,questionId:string,message:string)=>Promise<void>;questionLater:()=>Promise<void>;questionOpen:()=>Promise<void>;questionHeight:(id:string,height:number)=>void;questionDraft:(value:any)=>void;onQuestionDraft:(fn:(value:any)=>void)=>()=>void;resetPosition:()=>Promise<void>;setMascotSize:(scale:number,commit:boolean)=>void;resizeMascot:(phase:'start'|'move'|'end')=>void;onState:(fn:(state:any)=>void)=>()=>void;onNavigate:(fn:(view:string)=>void)=>()=>void;onAudio:(fn:(value:any)=>void)=>()=>void;audioReady:()=>void;audioFrame:(data:string,requestId:string)=>void;audioDevices:(data:any)=>void;audioError:(message:string,requestId:string)=>void;audioNotice:(message:string)=>void;audioCapture:(active:boolean,requestId:string)=>void;playbackDone:(data:any)=>void};
 }
}
