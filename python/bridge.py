import json, sys, time, threading, os, ctypes, tempfile, base64
import pythoncom
import win32gui, win32process

def send(o):
 print(json.dumps(o, ensure_ascii=False), flush=True)

def monitor():
 last=None
 while True:
  try:
   h=win32gui.GetForegroundWindow(); title=win32gui.GetWindowText(h)
   if h and (h,title)!=last and title and 'Learning Agent' not in title and 'Muon' not in title:
    _,pid=win32process.GetWindowThreadProcessId(h)
    send({'event':'foreground','data':{'timestamp':time.time(),'window':title[:160],'pid':pid,'source':'uncertain'}}); last=(h,title)
  except Exception: pass
  time.sleep(1)
threading.Thread(target=monitor,daemon=True).start()
def input_monitor():
 # Only a yes/no activity signal is emitted; individual keys and values are never recorded.
 was_down=False
 while True:
  try:
   down=any(ctypes.windll.user32.GetAsyncKeyState(k) & 0x8000 for k in range(1,256))
   if down and not was_down: send({'event':'user_input','data':{'at':time.time()}})
   was_down=bool(down)
  except Exception: pass
  time.sleep(0.12)
threading.Thread(target=input_monitor,daemon=True).start()

def handle(op, a):
 if op=='ping': return {'ok':True}
 if op=='foreground':
  h=win32gui.GetForegroundWindow(); return {'title':win32gui.GetWindowText(h),'handle':h}
 if op=='voices':
  import win32com.client
  pythoncom.CoInitialize()
  try:
   voice=win32com.client.Dispatch('SAPI.SpVoice')
   return [{'id':token.Id,'name':token.GetDescription()} for token in voice.GetVoices()]
  finally: pythoncom.CoUninitialize()
 if op=='synthesize':
  import win32com.client
  pythoncom.CoInitialize()
  tmp=None
  try:
   voice=win32com.client.Dispatch('SAPI.SpVoice')
   voice_id=str(a.get('voiceId',''))
   if voice_id:
    matches=[token for token in voice.GetVoices() if token.Id==voice_id]
    if not matches: raise RuntimeError('Selected Windows voice is unavailable')
    voice.Voice=matches[0]
   f=tempfile.NamedTemporaryFile(prefix='muon-speech-',suffix='.wav',delete=False);tmp=f.name;f.close()
   stream=win32com.client.Dispatch('SAPI.SpFileStream');stream.Open(tmp,3,False);voice.AudioOutputStream=stream
   try: voice.Speak(str(a.get('text',''))[:2000])
   finally: stream.Close()
   with open(tmp,'rb') as audio: return {'wav':base64.b64encode(audio.read()).decode('ascii')}
  finally:
   if tmp and os.path.exists(tmp): os.unlink(tmp)
   pythoncom.CoUninitialize()
 if op=='speak':
  import win32com.client
  pythoncom.CoInitialize()
  try: win32com.client.Dispatch('SAPI.SpVoice').Speak(str(a.get('text',''))[:1000]); return {'spoken':True}
  finally: pythoncom.CoUninitialize()
 if op=='exists':
  from pywinauto import Desktop
  return {'exists':Desktop(backend='uia').window(title_re=a['title']).exists(timeout=1)}
 if op=='inspect':
  from pywinauto import Desktop
  title=a['title']; window=Desktop(backend='uia').window(title_re=title)
  controls=window.descendants()[:100]
  return {'title':window.window_text(),'controls':[{'name':c.window_text()[:120],'type':c.element_info.control_type} for c in controls]}
 if op=='click':
  from pywinauto import Desktop
  window=Desktop(backend='uia').window(title_re=a['title']); target=window.child_window(title=a['name'],control_type=a.get('controlType','Button'))
  target.wait('ready',timeout=5); target.invoke(); return {'invoked':True}
 raise ValueError('Unknown native operation')
for line in sys.stdin:
 try:
  msg=json.loads(line); send({'id':msg.get('id'),'result':handle(msg['op'],msg.get('args',{}))})
 except Exception as e: send({'id':msg.get('id') if 'msg' in locals() else None,'error':str(e)[:300]})
