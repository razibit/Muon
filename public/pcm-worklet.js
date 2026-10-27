class PcmCapture extends AudioWorkletProcessor {
 constructor(){ super(); this.samples=[]; this.phase=0; }
 process(inputs){
  const channel=inputs[0]&&inputs[0][0];if(!channel)return true;
  for(let i=0;i<channel.length;i++){
   this.phase+=24000;const value=Math.max(-1,Math.min(1,channel[i]));
   while(this.phase>=sampleRate){this.samples.push(value<0?value*32768:value*32767);this.phase-=sampleRate;}
  }
  while(this.samples.length>=1920){const chunk=Int16Array.from(this.samples.splice(0,1920));this.port.postMessage(chunk.buffer,[chunk.buffer]);}
  return true;
 }
}
registerProcessor('pcm-capture',PcmCapture);
