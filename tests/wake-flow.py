import audioop, json, os, subprocess, sys, tempfile, wave
import win32com.client
root=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
model=os.path.join(root,'models','vosk-model-small-en-us-0.15')

def pcm_for(text):
 with tempfile.TemporaryDirectory() as folder:
  filename=os.path.join(folder,'sample.wav')
  voice=win32com.client.Dispatch('SAPI.SpVoice')
  stream=win32com.client.Dispatch('SAPI.SpFileStream')
  stream.Open(filename,3,False)
  voice.AudioOutputStream=stream
  voice.Speak(text)
  stream.Close()
  with wave.open(filename,'rb') as f:
   audio=f.readframes(f.getnframes()); rate=f.getframerate(); width=f.getsampwidth(); channels=f.getnchannels()
  if width != 2: audio=audioop.lin2lin(audio,width,2)
  if channels==2: audio=audioop.tomono(audio,2,.5,.5)
  audio,_=audioop.ratecv(audio,2,1,rate,24000,None)
  return audio + bytes(24000*2)

def detect(text):
 proc=subprocess.Popen([sys.executable,os.path.join(root,'python','wake.py'),model,'normal'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 out,err=proc.communicate(pcm_for(text),timeout=30)
 if proc.returncode: raise RuntimeError(err.decode(errors='replace') or out.decode(errors='replace'))
 events=[json.loads(line) for line in out.decode().splitlines()]
 return any(event['event']=='wake' for event in events)

assert detect('Hey Moon. Open the browser.'), 'wake phrase with immediate command was missed'
assert detect('Hey Muon, open the browser.'), 'Muon pronunciation was missed'
assert not detect('Hello there. Open the browser.'), 'unrelated phrase falsely woke Muon'
print('PASS local wake recognition on three synthesized Windows speech samples; physical microphone not tested')

