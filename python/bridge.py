import json, sys, time, threading, os, ctypes, tempfile, base64
import pythoncom
import win32gui, win32process

def send(o):
 with _send_lock: print(json.dumps(o, ensure_ascii=False), flush=True)

watching = False
captures = {}
_send_lock = threading.Lock()
try: ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception: pass

def rect(h):
 return list(win32gui.GetWindowRect(h))

def window_info(h):
 _,pid=win32process.GetWindowThreadProcessId(h)
 return {'handle':h,'pid':pid,'title':win32gui.GetWindowText(h),'bounds':rect(h)}

def ensure_window(h,pid):
 if not win32gui.IsWindow(h) or win32process.GetWindowThreadProcessId(h)[1]!=pid:raise ValueError('Window changed; inspect it again')

def ensure_expected_window(h,expected):
 if not expected:return
 if h!=int(expected['handle']):raise ValueError('Training capture targets a different window')
 ensure_window(h,int(expected['pid']))
 if win32gui.GetWindowText(h)!=expected['title']:raise ValueError('Training window identity changed')

def focus_window(h):
 if win32gui.IsIconic(h):win32gui.ShowWindow(h,9)
 if win32gui.GetForegroundWindow()==h:return True
 try:win32gui.SetForegroundWindow(h)
 except Exception:pass
 if win32gui.GetForegroundWindow()==h:return True
 # Windows can give foreground permission to the currently active GUI thread.
 # Attach briefly to that thread rather than sending keystrokes to another app.
 from ctypes import wintypes
 user32=ctypes.windll.user32;current=ctypes.windll.kernel32.GetCurrentThreadId()
 foreground=win32gui.GetForegroundWindow();front_thread=win32process.GetWindowThreadProcessId(foreground)[0] if foreground else 0
 target_thread=win32process.GetWindowThreadProcessId(h)[0]
 message=wintypes.MSG();user32.PeekMessageW(ctypes.byref(message),None,0,0,0)
 attached=[]
 try:
  for thread in set([front_thread,target_thread]):
   if thread and thread!=current and user32.AttachThreadInput(current,thread,True):attached.append(thread)
  try:win32gui.BringWindowToTop(h);win32gui.SetForegroundWindow(h)
  except Exception:pass
 finally:
  for thread in attached:user32.AttachThreadInput(current,thread,False)
 return win32gui.GetForegroundWindow()==h

def executable_name(pid):
 from ctypes import wintypes
 kernel=ctypes.windll.kernel32
 kernel.OpenProcess.restype=wintypes.HANDLE
 kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]
 kernel.QueryFullProcessImageNameW.argtypes=[wintypes.HANDLE,wintypes.DWORD,wintypes.LPWSTR,ctypes.POINTER(wintypes.DWORD)]
 kernel.CloseHandle.argtypes=[wintypes.HANDLE]
 handle=kernel.OpenProcess(0x1000,False,int(pid))
 if not handle:return ''
 try:
  size=wintypes.DWORD(32768);name=ctypes.create_unicode_buffer(size.value)
  return os.path.basename(name.value).lower() if kernel.QueryFullProcessImageNameW(handle,0,name,ctypes.byref(size)) else ''
 finally: kernel.CloseHandle(handle)

def physical_input_hook():
 # Only physical activity is reported, never key values. Injected agent input is excluded.
 from ctypes import wintypes
 callback_type=ctypes.WINFUNCTYPE(ctypes.c_ssize_t,ctypes.c_int,wintypes.WPARAM,wintypes.LPARAM)
 user32=ctypes.windll.user32
 user32.SetWindowsHookExW.restype=ctypes.c_void_p
 user32.SetWindowsHookExW.argtypes=[ctypes.c_int,callback_type,ctypes.c_void_p,ctypes.c_uint32]
 user32.CallNextHookEx.restype=ctypes.c_ssize_t
 user32.CallNextHookEx.argtypes=[ctypes.c_void_p,ctypes.c_int,wintypes.WPARAM,wintypes.LPARAM]
 last=[0.0]
 def notify():
  if watching and time.time()-last[0]>.3:
   title=win32gui.GetWindowText(win32gui.GetForegroundWindow())
   if 'Muon' not in title:
    last[0]=time.time();send({'event':'user_input','data':{'at':time.time(),'source':'physical'}})
 def mouse(code,wparam,lparam):
  if code>=0 and watching:
   flags=ctypes.c_uint32.from_address(lparam+12).value
   if not flags & 1: notify()
  return user32.CallNextHookEx(None,code,wparam,lparam)
 def keyboard(code,wparam,lparam):
  if code>=0 and watching:
   flags=ctypes.c_uint32.from_address(lparam+8).value
   if not flags & 16: notify()
  return user32.CallNextHookEx(None,code,wparam,lparam)
 m=callback_type(mouse);k=callback_type(keyboard)
 hooks=[user32.SetWindowsHookExW(14,m,None,0),user32.SetWindowsHookExW(13,k,None,0)]
 msg=wintypes.MSG()
 while user32.GetMessageW(ctypes.byref(msg),None,0,0)>0:
  user32.TranslateMessage(ctypes.byref(msg));user32.DispatchMessageW(ctypes.byref(msg))
threading.Thread(target=physical_input_hook,daemon=True).start()

def known_folders():
 import uuid
 from ctypes import wintypes
 ids={'Desktop':'B4BFCC3A-DB2C-424C-B029-7FE99A87C641','Documents':'FDD39AD0-238F-46AF-ADB4-6C85480369C7','Downloads':'374DE290-123F-4565-9164-39C4925E467B','Pictures':'33E28130-4E1E-4676-835A-98395C3BC3BB','Music':'4BD8D571-6D19-48D3-BE97-422220080E43','Videos':'18989B1D-99B5-455B-841C-AB7C74E4DDFC','Profile':'5E6C858F-0E22-4760-9AFE-EA3317B67173'}
 call=ctypes.windll.shell32.SHGetKnownFolderPath;call.argtypes=[ctypes.c_void_p,wintypes.DWORD,wintypes.HANDLE,ctypes.POINTER(ctypes.c_void_p)];call.restype=ctypes.c_long
 free=ctypes.windll.ole32.CoTaskMemFree;free.argtypes=[ctypes.c_void_p]
 result={}
 for name,identity in ids.items():
  guid=ctypes.create_string_buffer(uuid.UUID(identity).bytes_le);pointer=ctypes.c_void_p()
  try:
   hr=call(guid,0,None,ctypes.byref(pointer))
   if hr==0:result[name]={'path':ctypes.wstring_at(pointer),'exists':os.path.isdir(ctypes.wstring_at(pointer)),'source':'SHGetKnownFolderPath'}
  finally:
   if pointer:free(pointer)
 return {'folders':result,'observedAt':int(time.time()*1000)}

def process_identity(pid):
 from ctypes import wintypes
 kernel=ctypes.windll.kernel32;kernel.OpenProcess.restype=wintypes.HANDLE;kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];kernel.CloseHandle.argtypes=[wintypes.HANDLE]
 handle=kernel.OpenProcess(0x1000,False,int(pid));result={'pid':pid,'executable':'','appId':''}
 if not handle:return result
 try:
  size=wintypes.DWORD(32768);buf=ctypes.create_unicode_buffer(size.value)
  kernel.QueryFullProcessImageNameW.argtypes=[wintypes.HANDLE,wintypes.DWORD,wintypes.LPWSTR,ctypes.POINTER(wintypes.DWORD)]
  if kernel.QueryFullProcessImageNameW(handle,0,buf,ctypes.byref(size)):result['executable']=buf.value
  call=kernel.GetApplicationUserModelId;call.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.UINT),wintypes.LPWSTR];length=wintypes.UINT(0)
  if call(handle,ctypes.byref(length),None)==122:
   app=ctypes.create_unicode_buffer(length.value)
   if call(handle,ctypes.byref(length),app)==0:result['appId']=app.value
 finally:kernel.CloseHandle(handle)
 return result

def execution_alias_appid(target):
 # Windows execution aliases are reparse points, not the final executable.
 # Accept only the AppExecLink tag and a well-formed package/application ID.
 import struct, win32file, win32con, winioctlcon
 try:
  handle=win32file.CreateFile(target,0,win32con.FILE_SHARE_READ|win32con.FILE_SHARE_WRITE|win32con.FILE_SHARE_DELETE,None,win32con.OPEN_EXISTING,0x00200000,None)
  try:data=win32file.DeviceIoControl(handle,winioctlcon.FSCTL_GET_REPARSE_POINT,None,16384)
  finally:handle.Close()
  if len(data)<14:return ''
  tag,length,_=struct.unpack_from('<IHH',data)
  if tag!=0x8000001b or length<6 or len(data)<8+length:return ''
  payload=data[8:8+length]
  if struct.unpack_from('<I',payload)[0]!=3:return ''
  fields=payload[4:].decode('utf-16le').split('\0')
  if len(fields)<2 or not fields[0] or not fields[1].startswith(fields[0]+'!'):return ''
  return fields[1]
 except Exception:return ''

def ensure_training_window(handle, token):
 if not token:return
 info=window_info(handle)
 expected=(str(token)+' - Notepad').casefold()
 if info['title'].lstrip('*').casefold()!=expected or process_identity(info['pid'])['appId'].casefold()!='microsoft.windowsnotepad_8wekyb3d8bbwe!app':
  raise ValueError('Training document is not the selected Notepad window; inspect the target again')

def inspect_app(target):
 target=str(target)
 if target.lower().endswith('.lnk'):
  import win32com.client
  pythoncom.CoInitialize()
  try:target=win32com.client.Dispatch('WScript.Shell').CreateShortcut(target).TargetPath
  finally:pythoncom.CoUninitialize()
 appid=target[len('shell:AppsFolder\\'):] if target.startswith('shell:AppsFolder\\') else execution_alias_appid(target)
 windows=[];identities={}
 def visit(h,_):
  if not win32gui.IsWindowVisible(h):return
  info=window_info(h);pids={info['pid']}
  win32gui.EnumChildWindows(h,lambda child,_:pids.add(win32process.GetWindowThreadProcessId(child)[1]),None)
  for pid in pids:
   if pid not in identities:identities[pid]=process_identity(pid)
   identity=identities[pid]
   if (appid and identity['appId'].lower()==appid.lower()) or (not appid and identity['executable'] and os.path.normcase(os.path.abspath(identity['executable']))==os.path.normcase(os.path.abspath(target))):
    windows.append({**info,'identity':identity});break
 win32gui.EnumWindows(visit,None)
 return {'target':target,'matched':bool(windows),'windows':windows,'observedAt':int(time.time()*1000)}

def desktop_handle(op,a):
 if op=='muon_topmost':
  h=int(a['handle']); owner=int(a['ownerPid'])
  if not win32gui.IsWindow(h) or win32process.GetWindowThreadProcessId(h)[1]!=owner or win32gui.GetWindowText(h)!='Muon mascot':raise ValueError('Muon mascot window is unavailable')
  win32gui.SetWindowPos(h,-1,0,0,0,0,0x13)
  return {'topmost':bool(win32gui.GetWindowLong(h,-20)&8)}
 global watching
 from pywinauto import Desktop
 if op=='knownFolders':return known_folders()
 if op=='appInspect':return inspect_app(a['target'])
 if op=='watch': watching=bool(a.get('enabled'));return {'watching':watching}
 if op=='windows':
  windows=[]
  win32gui.EnumWindows(lambda h,_:windows.append(window_info(h)) if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h) else None,None)
  return windows
 if op=='browserChallenge':
  title=str(a.get('title',''));channel=str(a.get('channel',''))
  if not title.startswith('Muon browser check ') or channel not in ('chrome','msedge'):raise ValueError('Invalid browser check')
  candidates=[]
  def visit(h,_):
   if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h).startswith(title):
    info=window_info(h)
    if executable_name(info['pid'])==('chrome.exe' if channel=='chrome' else 'msedge.exe'):candidates.append({'handle':h,'pid':info['pid']})
  win32gui.EnumWindows(visit,None)
  return candidates[0] if len(candidates)==1 else {}
 if op=='browserNavigate':
  from urllib.parse import urlparse
  from pywinauto import keyboard
  h=int(a['handle']);pid=int(a['pid']);url=str(a['url']);parsed=urlparse(url)
  if parsed.scheme not in ('http','https') or not parsed.hostname:raise ValueError('Use an HTTP(S) address')
  ensure_window(h,pid)
  if not focus_window(h):raise ValueError('Browser window could not be focused; select it and resume')
  keyboard.send_keys('^l');ensure_window(h,pid)
  if win32gui.GetForegroundWindow()!=h:raise ValueError('Window focus changed during navigation')
  keyboard.send_keys(''.join('{'+c+'}' if c in '+^%~(){}' else c for c in url),with_spaces=True)
  ensure_window(h,pid)
  if win32gui.GetForegroundWindow()!=h:raise ValueError('Window focus changed during navigation')
  keyboard.send_keys('{ENTER}');captures.clear();return {'dispatched':True,'verified':False}
 if op=='browsers':
  import winreg
  found=[]
  for hive in [winreg.HKEY_CURRENT_USER,winreg.HKEY_LOCAL_MACHINE]:
   for access in [winreg.KEY_READ|winreg.KEY_WOW64_64KEY,winreg.KEY_READ|winreg.KEY_WOW64_32KEY]:
    try:
     with winreg.OpenKey(hive,r'SOFTWARE\Clients\StartMenuInternet',0,access) as parent:
      for i in range(winreg.QueryInfoKey(parent)[0]):
       name=winreg.EnumKey(parent,i)
       try:
        with winreg.OpenKey(parent,name+r'\shell\open\command') as entry: command=winreg.QueryValue(entry,None)
        found.append({'name':name,'launchCommand':command,'access':'visible-window','profileIdentity':'requires inspection'})
       except OSError: pass
    except OSError: pass
  return {'browsers':list({x['launchCommand']:x for x in found}.values())}
 if op=='apps':
  import winreg
  query=str(a.get('query','')).lower(); found=[]
  for hive in [winreg.HKEY_CURRENT_USER,winreg.HKEY_LOCAL_MACHINE]:
   try:
    with winreg.OpenKey(hive,r'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths') as parent:
     for i in range(winreg.QueryInfoKey(parent)[0]):
      name=winreg.EnumKey(parent,i)
      if query in name.lower():
       with winreg.OpenKey(parent,name) as child:
        found.append({'name':name,'target':winreg.QueryValue(child,None)})
   except OSError: pass
  for root in [os.path.join(os.environ.get('APPDATA',''),r'Microsoft\Windows\Start Menu\Programs'),os.path.join(os.environ.get('PROGRAMDATA',''),r'Microsoft\Windows\Start Menu\Programs')]:
   for directory,_,files in os.walk(root):
    for name in files:
     if name.lower().endswith('.lnk') and query in name.lower():found.append({'name':name[:-4],'target':os.path.join(directory,name)})
  # Packaged apps and execution aliases are not necessarily registered under App Paths.
  import win32com.client
  pythoncom.CoInitialize()
  try:
   for item in win32com.client.Dispatch('Shell.Application').NameSpace('shell:AppsFolder').Items():
    if query in str(item.Name).lower():
     item_path=str(item.Path);item_name=str(item.Name)
     # Desktop shortcuts may also appear in AppsFolder. They are aliases of
     # the observed executable, not another packaged application variant.
     if '!' not in item_path and any(x['name'].lower()==item_name.lower() for x in found):continue
     found.append({'name':item_name,'target':item_path if os.path.isfile(item_path) else 'shell:AppsFolder\\'+item_path})
  except Exception:pass
  finally:pythoncom.CoUninitialize()
  for directory in os.environ.get('PATH','').split(os.pathsep):
   try:
    for name in os.listdir(directory):
     if name.lower().endswith('.exe') and query in name.lower():found.append({'name':name,'target':os.path.join(directory,name)})
   except OSError:pass
  unique={};pythoncom.CoInitialize()
  try:
   shell=win32com.client.Dispatch('WScript.Shell')
   for entry in found:
    identity=entry['target'].lower()
    if identity.endswith('.lnk'):
     try:
      shortcut=shell.CreateShortcut(entry['target'])
      if shortcut.TargetPath:identity=os.path.normcase(os.path.abspath(shortcut.TargetPath))+'|'+str(shortcut.Arguments)
     except Exception:pass
    elif os.path.isfile(entry['target']):identity=os.path.normcase(os.path.abspath(entry['target']))+'|'
    existing=unique.get(identity)
    if not existing or existing['name'].lower().endswith('.exe'):unique[identity]={**entry,'id':identity,'kind':'application'}
  finally:pythoncom.CoUninitialize()
  return {'apps':list(unique.values())[:100],'observedAt':int(time.time()*1000)}
 if op=='launch':
  import subprocess
  target=str(a['target'])
  if target.startswith('shell:AppsFolder\\') or target.lower().endswith('.lnk'):os.startfile(target)
  elif os.path.isfile(target):
   # Applications outlive the helper and Muon itself. If Windows does not
   # permit breaking away from the helper's job, fail rather than create a
   # process that cancellation or shutdown could unexpectedly terminate.
   subprocess.Popen([target]+list(a.get('arguments',[])),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_BREAKAWAY_FROM_JOB|subprocess.DETACHED_PROCESS)
  else:raise ValueError('Resolve an installed app target before launching')
  return {'dispatched':True,'verified':False}
 if op=='arrange':
  if a.get('trainingWindows'):
   expected=a['trainingWindows']
   if {int(w['handle']) for w in a['windows']}!={int(w['handle']) for w in expected}:raise ValueError('Training window set changed')
   for w in expected:
    h=int(w['handle']);ensure_window(h,int(w['pid']))
    if not win32gui.IsWindowVisible(h) or win32gui.GetWindowText(h)!=w['title']:raise ValueError('Training window identity changed')
  result=[]
  for w in a['windows']:
   h=int(w['handle']);win32gui.ShowWindow(h,9);win32gui.SetWindowPos(h,0,int(w['x']),int(w['y']),int(w['width']),int(w['height']),0x14)
   actual=rect(h);desired=[int(w['x']),int(w['y']),int(w['x']+w['width']),int(w['y']+w['height'])]
   result.append({'handle':h,'bounds':actual,'matched':actual==desired})
  captures.clear();return {'windows':result,'verified':all(w['matched'] for w in result)}
 if op=='inspect':
  if a.get('pid'):ensure_window(int(a['handle']),int(a['pid']))
  if a.get('expectedTitle') and win32gui.GetWindowText(int(a['handle']))!=a['expectedTitle']:raise ValueError('Training window identity changed')
  if a.get('trainingWindowToken'):ensure_training_window(int(a['handle']),a['trainingWindowToken'])
  window=Desktop(backend='uia').window(handle=int(a['handle'])) if a.get('handle') else Desktop(backend='uia').window(title_re=a['title'])
  info=window_info(window.handle);controls=[]
  for c in window.descendants()[:400]:
   try:
    if getattr(c.element_info,'is_password',False):continue
    item={'name':c.window_text()[:240],'type':c.element_info.control_type,'automationId':c.element_info.automation_id,'bounds':[c.rectangle().left,c.rectangle().top,c.rectangle().right,c.rectangle().bottom],'enabled':c.is_enabled()}
    if c.element_info.control_type=='Edit':
     try:item['value']=c.get_value()[:4000]
     except Exception:pass
    controls.append(item)
   except Exception: pass
  return {**info,'controls':controls,'observedAt':time.time()}
 if op=='readControl':
  h=int(a['handle'])
  if a.get('pid'):ensure_window(h,int(a['pid']))
  if a.get('trainingWindowToken'):ensure_training_window(h,a['trainingWindowToken'])
  window=Desktop(backend='uia').window(handle=h)
  # Text controls can change their accessible name when edited. If no name
  # was supplied, accept the type/automation ID only when exactly one matches.
  matches=[c for c in window.descendants(control_type=str(a['controlType'])) if ('name' not in a or c.window_text()==str(a['name'])) and (not a.get('automationId') or c.element_info.automation_id==a['automationId'])]
  if len(matches)!=1:raise ValueError('Target missing or ambiguous')
  target=matches[0]
  if getattr(target.element_info,'is_password',False):raise ValueError('Password controls cannot be read')
  if a.get('pid'):ensure_window(h,int(a['pid']))
  if a.get('trainingWindowToken'):ensure_training_window(h,a['trainingWindowToken'])
  try:value=target.get_value()
  except Exception:
   try:value=target.iface_value.CurrentValue
   except Exception:raise ValueError('This control does not expose a readable value')
  info=window_info(h)
  return {'handle':h,'pid':info['pid'],'name':target.window_text(),'controlType':str(a['controlType']),'value':str(value),'enabled':bool(target.is_enabled()),'observedAt':time.time()}
 if op=='control':
  if a.get('pid'):ensure_window(int(a['handle']),int(a['pid']))
  if a.get('trainingWindowToken'):ensure_training_window(int(a['handle']),a['trainingWindowToken'])
  window=Desktop(backend='uia').window(handle=int(a['handle']));kwargs={'title':str(a['name']),'control_type':str(a['controlType'])}
  if a.get('automationId'):kwargs['auto_id']=a['automationId']
  if a.get('strict'):
   matches=[c for c in window.descendants(control_type=kwargs['control_type']) if c.window_text()==kwargs['title'] and (not a.get('automationId') or c.element_info.automation_id==a['automationId'])]
   if len(matches)!=1:raise ValueError('Target missing or ambiguous')
   target=matches[0]
  else:
   control=window.child_window(**kwargs);control.wait('ready',timeout=5);target=control.wrapper_object()
  if getattr(target.element_info,'is_password',False):raise ValueError('Enter passwords yourself')
  if a.get('trainingWindowToken'):ensure_training_window(int(a['handle']),a['trainingWindowToken'])
  action=a['action'];verified=False
  if action=='invoke':target.invoke()
  elif action=='fill':
   value=str(a['value'])
   if not target.is_enabled():raise ValueError('Target control is disabled')
   setter=getattr(target,'set_edit_text',None)
   if callable(setter):setter(value)
   else:
    try:pattern=target.iface_value
    except Exception:raise ValueError('Target control has no supported value-setting interface')
    if pattern.CurrentIsReadOnly:raise ValueError('Target control is read-only')
    pattern.SetValue(value)
   try:verified=target.get_value()==value
   except Exception:
    try:verified=target.iface_value.CurrentValue==value
    except Exception:verified=False
  elif action=='select':target.select(a.get('value')) if a.get('value') is not None else target.select()
  elif action=='toggle':
   desired=bool(a['value'])
   if bool(target.get_toggle_state())!=desired:target.toggle()
   verified=bool(target.get_toggle_state())==desired
  elif action=='expand':target.expand()
  elif action=='collapse':target.collapse()
  elif action=='scroll':target.scroll(str(a.get('value','down')),'page',count=1)
  else:raise ValueError('Unsupported control action')
  captures.clear();return {'dispatched':True,'verified':verified}
 if op=='monitors':
  import win32api
  monitors=[]
  for index,(monitor,_,bounds) in enumerate(win32api.EnumDisplayMonitors()):
   info=win32api.GetMonitorInfo(monitor)
   monitors.append({'id':index,'bounds':list(bounds),'workArea':list(info['Work']),'primary':bool(info['Flags']&1)})
  return {'monitors':monitors,'observedAt':time.time()}
 if op=='capture':
  from PIL import ImageGrab
  import io,uuid,hashlib
  target=str(a.get('target') or 'window')
  if a.get('expectedWindow') and target!='window':raise ValueError('Training capture must target its own window')
  if target in ('desktop','monitor','region'):
   user32=ctypes.windll.user32;virtual=[user32.GetSystemMetrics(76),user32.GetSystemMetrics(77),user32.GetSystemMetrics(76)+user32.GetSystemMetrics(78),user32.GetSystemMetrics(77)+user32.GetSystemMetrics(79)]
   if target=='desktop':bounds=virtual
   elif target=='monitor':
    monitors=desktop_handle('monitors',{})['monitors'];index=int(a.get('monitorId',0))
    if index<0 or index>=len(monitors):raise ValueError('Monitor no longer exists; inspect monitors again')
    bounds=monitors[index]['bounds']
   else:
    bounds=a.get('bounds')
    if not isinstance(bounds,list) or len(bounds)!=4 or any(not isinstance(x,int) for x in bounds):raise ValueError('Region requires four physical coordinates')
    if bounds[0]<virtual[0] or bounds[1]<virtual[1] or bounds[2]>virtual[2] or bounds[3]>virtual[3] or bounds[0]>=bounds[2] or bounds[1]>=bounds[3]:raise ValueError('Region is outside the desktop')
   img=ImageGrab.grab(bbox=tuple(bounds),all_screens=True);buffer=io.BytesIO();img.save(buffer,format='PNG')
   return {'target':target,'bounds':bounds,'width':img.width,'height':img.height,'timestamp':time.time(),'inputAllowed':False,'imageDataUrl':'data:image/png;base64,'+base64.b64encode(buffer.getvalue()).decode('ascii')}
  if target!='window':raise ValueError('Choose window, desktop, monitor or region')
  h=int(a.get('handle') or win32gui.GetForegroundWindow())
  ensure_expected_window(h,a.get('expectedWindow'))
  if win32gui.IsIconic(h):raise ValueError('Restore the target window before visual interaction')
  # ImageGrab captures visible pixels. Reject obscured target windows rather than mislabel their pixels.
  if h!=win32gui.GetForegroundWindow():raise ValueError('Visual capture requires the target window in the foreground; use windows.focus first')
  bounds=rect(h);img=ImageGrab.grab(bbox=tuple(bounds),all_screens=True);buffer=io.BytesIO();img.save(buffer,format='PNG')
  capture_id=str(uuid.uuid4());captures[capture_id]={'handle':h,'bounds':bounds,'time':time.time(),'hash':hashlib.sha256(img.tobytes()).hexdigest()}
  while len(captures)>8:captures.pop(next(iter(captures)))
  return {'captureId':capture_id,'handle':h,'bounds':bounds,'width':img.width,'height':img.height,'dpi':ctypes.windll.user32.GetDpiForWindow(h),'timestamp':time.time(),'imageDataUrl':'data:image/png;base64,'+base64.b64encode(buffer.getvalue()).decode('ascii')}
 if op=='focus':
  h=int(a['handle'])
  if a.get('pid'):ensure_window(h,int(a['pid']))
  if a.get('expectedTitle') and win32gui.GetWindowText(h)!=a['expectedTitle']:raise ValueError('Training window identity changed')
  if a.get('trainingWindowToken'):ensure_training_window(h,a['trainingWindowToken'])
  return {'handle':h,'verified':focus_window(h)}
 if op=='input':
  import hashlib
  from PIL import ImageGrab
  from pywinauto import mouse,keyboard
  capture=captures.get(a['captureId'])
  if not capture or time.time()-capture['time']>120:raise ValueError('Capture expired; observe again')
  h=capture['handle'];bounds=capture['bounds']
  ensure_expected_window(h,a.get('expectedWindow'))
  if rect(h)!=bounds or win32gui.GetForegroundWindow()!=h:raise ValueError('Window geometry or focus changed; capture again')
  if hashlib.sha256(ImageGrab.grab(bbox=tuple(bounds),all_screens=True).tobytes()).hexdigest()!=capture['hash']:raise ValueError('Pixels changed since capture; observe again')
  def xy(p):
   x=float(p['x']);y=float(p['y'])
   if not (0<=x<=1000 and 0<=y<=1000):raise ValueError('Coordinates outside capture')
   return (round(bounds[0]+x*(bounds[2]-bounds[0]-1)/1000),round(bounds[1]+y*(bounds[3]-bounds[1]-1)/1000))
  action=a['action']
  if action=='click':mouse.click(coords=xy(a))
  elif action=='doubleClick':mouse.double_click(coords=xy(a))
  elif action=='key':keyboard.send_keys(str(a['value']))
  elif action=='text':keyboard.send_keys(''.join('{'+c+'}' if c in '+^%~(){}' else c for c in str(a['value'])),with_spaces=True,pause=.001)
  elif action in ('stroke','drag'):
   import win32api
   from pointer import perform_drag
   points=a['points']
   if not 2<=len(points)<=500:raise ValueError('Stroke needs 2-500 points')
   def validate_drag():
    ensure_expected_window(h,a.get('expectedWindow'))
    if rect(h)!=bounds or win32gui.GetForegroundWindow()!=h:raise ValueError('Window changed during stroke')
   perform_drag(mouse,points,xy,validate_drag,win32api.GetCursorPos,time.sleep)
  else:raise ValueError('Unsupported input')
  captures.clear();return {'dispatched':True,'verified':False}
 raise ValueError('Unknown desktop operation')

def handle(op, a):
 if op=='ping': return {'ok':True}
 if op in ['watch','windows','browserChallenge','browserNavigate','browsers','apps','launch','arrange','inspect','readControl','control','capture','input','focus','monitors','muon_topmost','knownFolders','appInspect']: return desktop_handle(op,a)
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
