param([long]$Handle,[int]$X,[int]$Y,[string]$Text,[switch]$ClickOnly)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MuonQuestionInput {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
[void][MuonQuestionInput]::SetProcessDPIAware()
$window=[IntPtr]::new($Handle)
$old=New-Object MuonQuestionInput+Point
[void][MuonQuestionInput]::GetCursorPos([ref]$old)
$pressed=$false
try {
    $point=New-Object MuonQuestionInput+Point
    for($attempt=0;$attempt -lt 3;$attempt++){
        [void][MuonQuestionInput]::SetCursorPos($X,$Y)
        [void][MuonQuestionInput]::GetCursorPos([ref]$point)
        if([Math]::Abs($point.X-$X) -le 1 -and [Math]::Abs($point.Y-$Y) -le 1){break}
    }
    if([Math]::Abs($point.X-$X) -gt 1 -or [Math]::Abs($point.Y-$Y) -gt 1){throw 'The test pointer could not reach the question.'}
    if([MuonQuestionInput]::GetAncestor([MuonQuestionInput]::WindowFromPoint($point),2) -ne $window){throw 'The isolated mascot is not under the pointer.'}
    [void][MuonQuestionInput]::GetCursorPos([ref]$point)
    if([Math]::Abs($point.X-$X) -gt 1 -or [Math]::Abs($point.Y-$Y) -gt 1){throw 'The pointer moved before the click.'}
    [MuonQuestionInput]::mouse_event(2,0,0,0,[UIntPtr]::Zero);$pressed=$true
    [MuonQuestionInput]::mouse_event(4,0,0,0,[UIntPtr]::Zero);$pressed=$false
    Start-Sleep -Milliseconds 200
    if(-not $ClickOnly){
        if([MuonQuestionInput]::GetForegroundWindow() -ne $window){throw 'The isolated mascot did not receive keyboard focus.'}
        [System.Windows.Forms.SendKeys]::SendWait($Text)
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    }
    Start-Sleep -Milliseconds 300
} finally {
    if($pressed){[MuonQuestionInput]::mouse_event(4,0,0,0,[UIntPtr]::Zero)}
    [void][MuonQuestionInput]::SetCursorPos($old.X,$old.Y)
}
