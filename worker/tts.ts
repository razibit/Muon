export type TtsProvider={baseUrl:string;model:string;voice:string;key:string};
export async function synthesizeTts(provider:TtsProvider,text:string,signal:AbortSignal):Promise<string>{
 if(!provider?.key)throw new Error('The TTS API key is unavailable. Update the provider settings.');
 const url=new URL(provider.baseUrl.replace(/\/+$/,'')+'/audio/speech');
 if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','::1'].includes(url.hostname)))throw new Error('Remote TTS providers require HTTPS.');
 let response:Response;
 try{response=await fetch(url,{method:'POST',headers:{'Authorization':`Bearer ${provider.key}`,'Content-Type':'application/json'},body:JSON.stringify({model:provider.model,voice:provider.voice,input:text,response_format:'wav'}),signal,redirect:'error'});}catch(e:any){if(signal.aborted)throw new Error('Speech generation cancelled or timed out.');throw new Error('Could not connect to the TTS provider.');}
 if(!response.ok)throw new Error(`TTS provider returned HTTP ${response.status}. Check its configuration and API key.`);
 const type=response.headers.get('content-type')||'';if(!type.toLowerCase().startsWith('audio/'))throw new Error('TTS provider returned an invalid audio response.');
 const data=Buffer.from(await response.arrayBuffer());if(data.length<44||data.length>30*1024*1024||data.toString('ascii',0,4)!=='RIFF'||data.toString('ascii',8,12)!=='WAVE')throw new Error('TTS provider did not return valid WAV audio.');
 return data.toString('base64');
}
