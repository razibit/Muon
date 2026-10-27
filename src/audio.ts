let stream:MediaStream|null=null,context:AudioContext|null=null,node:AudioWorkletNode|null=null,deviceInUse='',captureToken=0;
let playing:HTMLAudioElement|null=null,playingId='',playbackUrl='';
async function enumerate(){try{const devices=await navigator.mediaDevices.enumerateDevices();let i=0,o=0;window.muon.audioDevices({microphones:devices.filter(d=>d.kind==='audioinput').map(d=>({id:d.deviceId,name:d.label||`Microphone ${++i}`})),speakers:devices.filter(d=>d.kind==='audiooutput').map(d=>({id:d.deviceId,name:d.label||`Speaker ${++o}`}))});}catch{window.muon.audioDevices({microphones:[],speakers:[]});}}
async function stopCapture(){captureToken++;node?.disconnect();node=null;stream?.getTracks().forEach(t=>t.stop());stream=null;if(context){await context.close().catch(()=>{});context=null;}deviceInUse='';window.muon.audioCapture(false);}
async function capture(id:string){
 if(stream&&deviceInUse===id&&stream.getAudioTracks().some(t=>t.readyState==='live'))return;
 await stopCapture();const token=++captureToken;
 try{
  const next=await navigator.mediaDevices.getUserMedia({audio:{...(id&&id!=='default'?{deviceId:{exact:id}}:{}),echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
  if(token!==captureToken){next.getTracks().forEach(t=>t.stop());return;}
  const ctx=new AudioContext({sampleRate:24000});await ctx.audioWorklet.addModule(new URL('./pcm-worklet.js',document.baseURI).href);if(token!==captureToken){next.getTracks().forEach(t=>t.stop());await ctx.close();return;}
  const source=ctx.createMediaStreamSource(next),captureNode=new AudioWorkletNode(ctx,'pcm-capture'),mute=ctx.createGain();mute.gain.value=0;
  captureNode.port.onmessage=e=>{const data=new Uint8Array(e.data);let binary='';for(let i=0;i<data.length;i++)binary+=String.fromCharCode(data[i]);window.muon.audioFrame(btoa(binary));};
  source.connect(captureNode);captureNode.connect(mute);mute.connect(ctx.destination);await ctx.resume();stream=next;context=ctx;node=captureNode;deviceInUse=id;window.muon.audioCapture(true);await enumerate();
  next.getAudioTracks().forEach(track=>track.addEventListener('ended',()=>{if(stream===next){stopCapture();window.muon.audioError('Microphone disconnected.');}}));
 }catch(e:any){if(token===captureToken){await stopCapture();window.muon.audioError(e?.message||'Microphone unavailable.');}}
}
function stopPlayback(){if(!playing)return;const old=playing,id=playingId;playing=null;playingId='';old.pause();old.removeAttribute('src');if(playbackUrl)URL.revokeObjectURL(playbackUrl);playbackUrl='';window.muon.playbackDone({id,error:'Playback cancelled'});}
async function play(message:any){
 stopPlayback();const bytes=Uint8Array.from(atob(message.wav),(c)=>c.charCodeAt(0));const blob=new Blob([bytes],{type:'audio/wav'});const url=URL.createObjectURL(blob);const audio=new Audio(url);playing=audio;playingId=String(message.id);playbackUrl=url;audio.volume=Math.max(0,Math.min(1,Number(message.volume)));
 const sink=(audio as HTMLAudioElement & {setSinkId?:(id:string)=>Promise<void>}).setSinkId;
 if(message.speakerId&&message.speakerId!=='default'){
  if(sink){try{await sink.call(audio,message.speakerId);}catch{window.muon.audioNotice('Selected speaker unavailable; using the system default.');}}
  else window.muon.audioNotice('Speaker selection unavailable; using the system default.');
 }
 const done=(error?:string)=>{if(playing!==audio)return;playing=null;playingId='';URL.revokeObjectURL(url);playbackUrl='';window.muon.playbackDone({id:message.id,...(error?{error}:{})});};
 audio.onended=()=>done();audio.onerror=()=>done('Voice playback failed.');try{await audio.play();}catch(e:any){done(e?.message||'Voice playback failed.');}
}
window.muon.onAudio(message=>{if(message.type==='capture')capture(String(message.deviceId||'default'));if(message.type==='stopCapture')stopCapture();if(message.type==='enumerate')enumerate();if(message.type==='play')play(message);if(message.type==='stopPlayback')stopPlayback();});
navigator.mediaDevices?.addEventListener('devicechange',()=>enumerate());
window.muon.audioReady();
