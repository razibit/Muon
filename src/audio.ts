let stream:MediaStream|null=null,context:AudioContext|null=null,node:AudioWorkletNode|null=null,deviceInUse='',captureToken=0,captureRequestId='';
let playing:HTMLAudioElement|null=null,playingId='',playbackUrl='';
type CaptureResources={stream:MediaStream|null;context:AudioContext|null;node:AudioWorkletNode|null;requestId:string};
function takeCapture():CaptureResources{
 const old={stream,context,node,requestId:captureRequestId};stream=null;context=null;node=null;deviceInUse='';captureRequestId='';return old;
}
async function releaseCapture(old:CaptureResources){old.node?.disconnect();old.stream?.getTracks().forEach(t=>t.stop());if(old.context)await old.context.close().catch(()=>{});}
async function enumerate(){try{const devices=await navigator.mediaDevices.enumerateDevices();let i=0,o=0;window.muon.audioDevices({microphones:devices.filter(d=>d.kind==='audioinput').map(d=>({id:d.deviceId,name:d.label||`Microphone ${++i}`})),speakers:devices.filter(d=>d.kind==='audiooutput').map(d=>({id:d.deviceId,name:d.label||`Speaker ${++o}`}))});}catch{window.muon.audioDevices({microphones:[],speakers:[]});}}
async function stopCapture(){captureToken++;const old=takeCapture();await releaseCapture(old);if(old.requestId)window.muon.audioCapture(false,old.requestId);}
async function capture(id:string,requestId:string){
 if(stream&&deviceInUse===id&&stream.getAudioTracks().some(t=>t.readyState==='live')){captureRequestId=requestId;window.muon.audioCapture(true,requestId);return;}
 const token=++captureToken,old=takeCapture();await releaseCapture(old);if(token!==captureToken)return;
 try{
  const next=await navigator.mediaDevices.getUserMedia({audio:{...(id&&id!=='default'?{deviceId:{exact:id}}:{}),echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
  if(token!==captureToken){next.getTracks().forEach(t=>t.stop());return;}
  const ctx=new AudioContext({sampleRate:24000});await ctx.audioWorklet.addModule(new URL('./pcm-worklet.js',document.baseURI).href);if(token!==captureToken){next.getTracks().forEach(t=>t.stop());await ctx.close();return;}
  const source=ctx.createMediaStreamSource(next),captureNode=new AudioWorkletNode(ctx,'pcm-capture'),mute=ctx.createGain();mute.gain.value=0;
  captureNode.port.onmessage=e=>{const activeRequest=captureRequestId;if(!activeRequest)return;const data=new Uint8Array(e.data);let binary='';for(let i=0;i<data.length;i++)binary+=String.fromCharCode(data[i]);window.muon.audioFrame(btoa(binary),activeRequest);};
  source.connect(captureNode);captureNode.connect(mute);mute.connect(ctx.destination);await ctx.resume();
  if(token!==captureToken){next.getTracks().forEach(t=>t.stop());await ctx.close().catch(()=>{});return;}
  stream=next;context=ctx;node=captureNode;deviceInUse=id;captureRequestId=requestId;window.muon.audioCapture(true,requestId);await enumerate();
  next.getAudioTracks().forEach(track=>track.addEventListener('ended',()=>{if(stream===next){const failedRequest=captureRequestId;stopCapture().then(()=>window.muon.audioError('Microphone disconnected.',failedRequest));}}));
 }catch(e:any){if(token===captureToken){await stopCapture();window.muon.audioError(e?.message||'Microphone unavailable.',requestId);}}
}
function stopPlayback(){if(!playing)return;const old=playing,id=playingId;playing=null;playingId='';old.pause();old.removeAttribute('src');if(playbackUrl)URL.revokeObjectURL(playbackUrl);playbackUrl='';window.muon.playbackDone({id,error:'Playback cancelled'});}
async function play(message:any){
 stopPlayback();const bytes=Uint8Array.from(atob(message.wav),(c)=>c.charCodeAt(0));const blob=new Blob([bytes],{type:'audio/wav'});const url=URL.createObjectURL(blob);const audio=new Audio(url);playing=audio;playingId=String(message.id);playbackUrl=url;audio.volume=Math.max(0,Math.min(1,Number(message.volume)));
 const done=(error?:string)=>{if(playing!==audio)return;playing=null;playingId='';URL.revokeObjectURL(url);playbackUrl='';window.muon.playbackDone({id:message.id,...(error?{error}:{})});};
 const sink=(audio as HTMLAudioElement & {setSinkId?:(id:string)=>Promise<void>}).setSinkId;
 if(message.speakerId&&message.speakerId!=='default'){
  if(sink){try{await sink.call(audio,message.speakerId);}catch{done('Selected speaker is unavailable. Choose an available speaker in Settings.');return;}}
  else {done('Speaker selection is unavailable. Choose the system default speaker in Settings.');return;}
 }
 if(playing!==audio)return;
 audio.onended=()=>done();audio.onerror=()=>done('Voice playback failed.');try{await audio.play();}catch(e:any){done(e?.message||'Voice playback failed.');}
}
window.muon.onAudio(message=>{if(message.type==='capture')capture(String(message.deviceId||'default'),String(message.requestId||''));if(message.type==='stopCapture')stopCapture();if(message.type==='enumerate')enumerate();if(message.type==='play')play(message);if(message.type==='stopPlayback')stopPlayback();});
navigator.mediaDevices?.addEventListener('devicechange',()=>enumerate());
window.muon.audioReady();
