param([long]$Handle,[int]$StartX,[int]$StartY,[int]$EndX,[int]$EndY)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MuonNativeMouse {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
[void][MuonNativeMouse]::SetProcessDPIAware()
$window=[IntPtr]::new($Handle)
# Bring only the isolated test mascot in front so an unrelated window cannot receive input.
if(-not [MuonNativeMouse]::SetWindowPos($window,[IntPtr]::new(-1),0,0,0,0,19)){throw 'Could not raise the isolated mascot window.'}
$old=New-Object MuonNativeMouse+Point
[void][MuonNativeMouse]::GetCursorPos([ref]$old)
$pressed=$false
try {
    $point=New-Object MuonNativeMouse+Point
    for($attempt=0;$attempt -lt 3;$attempt++){
        [void][MuonNativeMouse]::SetCursorPos($StartX,$StartY)
        [void][MuonNativeMouse]::GetCursorPos([ref]$point)
        if([Math]::Abs($point.X-$StartX) -le 1 -and [Math]::Abs($point.Y-$StartY) -le 1){break}
    }
    if([Math]::Abs($point.X-$StartX) -gt 1 -or [Math]::Abs($point.Y-$StartY) -gt 1){throw 'The test pointer could not reach the resize handle.'}
    if([MuonNativeMouse]::GetAncestor([MuonNativeMouse]::WindowFromPoint($point),2) -ne $window){throw 'The isolated mascot is not under the pointer.'}
    [void][MuonNativeMouse]::GetCursorPos([ref]$point)
    if([Math]::Abs($point.X-$StartX) -gt 1 -or [Math]::Abs($point.Y-$StartY) -gt 1){throw 'The pointer moved before the drag started.'}
    [MuonNativeMouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
    $pressed=$true
    Start-Sleep -Milliseconds 200
    for($i=1;$i -le 12;$i++){
        $x=[int]($StartX+($EndX-$StartX)*$i/12)
        $y=[int]($StartY+($EndY-$StartY)*$i/12)
        [void][MuonNativeMouse]::SetCursorPos($x,$y)
        Start-Sleep -Milliseconds 45
    }
    [MuonNativeMouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    $pressed=$false
    Start-Sleep -Milliseconds 300
} finally {
    if($pressed){[MuonNativeMouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)}
    [void][MuonNativeMouse]::SetCursorPos($old.X,$old.Y)
}
