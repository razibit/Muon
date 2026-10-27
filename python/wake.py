import sys, json, os, re, audioop
from vosk import Model, KaldiRecognizer, SetLogLevel

def send(event, **data):
 print(json.dumps({'event':event, **data}), flush=True)

try:
 SetLogLevel(-1)
 model_dir = sys.argv[1]
 sensitivity = sys.argv[2] if len(sys.argv)>2 else 'normal'
 if not os.path.isdir(model_dir):
  raise RuntimeError('Local wake-word model is not installed')
 model=Model(model_dir)
 words=['hey muon','hey moon','hey me on','hey mue on','[unk]']
 recognizer=KaldiRecognizer(model,16000,json.dumps(words))
 state=None
 last=''; stable=0
 needed={'high':1,'normal':2,'low':3}.get(sensitivity,2)
 send('ready')
 while True:
  chunk=sys.stdin.buffer.read(3840)
  if not chunk: break
  pcm,state=audioop.ratecv(chunk,2,1,24000,16000,state)
  if recognizer.AcceptWaveform(pcm):
   text=json.loads(recognizer.Result()).get('text',''); stable=0; last=''
  else:
   text=json.loads(recognizer.PartialResult()).get('partial','')
  norm=re.sub(r'[^a-z ]',' ',text.lower()).strip()
  matched=any(re.search(r'(^|\s)'+re.escape(w)+r'($|\s)',norm) for w in words if w!='[unk]')
  if matched:
   stable=stable+1 if norm==last else 1
   last=norm
   if stable>=needed:
    send('wake');break
  else:
   stable=0;last=norm
except Exception as exc:
 send('error',message=str(exc)[:180]);sys.exit(1)
