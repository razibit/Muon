"""Report only whether Muon's window or one of its owned dialogs is foreground."""
import ctypes
import sys
import time
from ctypes import wintypes

owner = int(sys.argv[1])
expected_pid = int(sys.argv[2])
user32 = ctypes.windll.user32
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
user32.GetWindow.restype = wintypes.HWND
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]

pid = wintypes.DWORD()
title = ctypes.create_unicode_buffer(64)
if not user32.IsWindow(owner):
    sys.exit(1)
user32.GetWindowThreadProcessId(owner, ctypes.byref(pid))
user32.GetWindowTextW(owner, title, len(title))
if pid.value != expected_pid or title.value != 'Muon':
    sys.exit(1)

last = None
while user32.IsWindow(owner):
    foreground = user32.GetForegroundWindow()
    seen = set()
    owned = False
    while foreground and foreground not in seen:
        if foreground == owner:
            owned = True
            break
        seen.add(foreground)
        foreground = user32.GetWindow(foreground, 4)  # GW_OWNER
    if owned != last:
        print('1' if owned else '0', flush=True)
        last = owned
    time.sleep(0.2)
