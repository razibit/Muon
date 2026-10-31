param([int]$OwnerPid,[string]$FilePath,[switch]$InspectOnly,[long]$DialogHandle=0,[switch]$UseAutomation)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MuonPickerTest {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder text, int length);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint source, uint target, bool attach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    public delegate bool EnumChildProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumChildProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumChildProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
    [DllImport("user32.dll",EntryPoint="SendMessageW",CharSet=CharSet.Unicode)] public static extern IntPtr SendText(IntPtr h, uint msg, IntPtr w, string text);
    [DllImport("user32.dll",EntryPoint="PostMessageW")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
}
'@
if(-not (Test-Path -LiteralPath $FilePath -PathType Leaf)){throw 'The controlled test file is missing.'}
$dialog=[IntPtr]::Zero
try {
    if($UseAutomation -and $DialogHandle -eq 0){
        for($i=0;$i -lt 80;$i++){
            $dialogCandidates=New-Object System.Collections.Generic.List[long]
            $cb=[MuonPickerTest+EnumChildProc]{param($h,$p) [uint32]$candidatePid=0;[void][MuonPickerTest]::GetWindowThreadProcessId($h,[ref]$candidatePid);$class=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($h,$class,$class.Capacity);if($candidatePid -eq $OwnerPid -and $class.ToString() -eq '#32770'){$dialogCandidates.Add($h.ToInt64())};return $true}
            [void][MuonPickerTest]::EnumWindows($cb,[IntPtr]::Zero)
            if($dialogCandidates.Count -gt 1){throw 'The isolated app has more than one dialog.'}
            if($dialogCandidates.Count -eq 1){$dialog=[IntPtr]::new($dialogCandidates[0]);break}
            Start-Sleep -Milliseconds 100
        }
    }
    if($DialogHandle -gt 0){
        $candidate=[IntPtr]::new($DialogHandle)
        [uint32]$candidatePid=0;[void][MuonPickerTest]::GetWindowThreadProcessId($candidate,[ref]$candidatePid)
        $class=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($candidate,$class,$class.Capacity)
        $foreground=[MuonPickerTest]::GetForegroundWindow();[uint32]$foregroundPid=0;$thread=[MuonPickerTest]::GetWindowThreadProcessId($foreground,[ref]$foregroundPid)
        if($candidatePid -ne $OwnerPid -or $class.ToString() -ne '#32770'){throw 'The test dialog is not from the isolated app.'}
        if($UseAutomation){$dialog=$candidate}else{
            if($foregroundPid -ne $OwnerPid){throw 'The foreground window is not from the isolated app.'}
            $current=[MuonPickerTest]::GetCurrentThreadId();$attached=[MuonPickerTest]::AttachThreadInput($current,$thread,$true)
            try {[void][MuonPickerTest]::SetForegroundWindow($candidate)} finally {if($attached){[void][MuonPickerTest]::AttachThreadInput($current,$thread,$false)}}
        }
    }
    for($i=0;$dialog -eq [IntPtr]::Zero -and $i -lt 80;$i++){
        $candidate=[MuonPickerTest]::GetForegroundWindow()
        [uint32]$pidValue=0;[void][MuonPickerTest]::GetWindowThreadProcessId($candidate,[ref]$pidValue)
        $class=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($candidate,$class,$class.Capacity)
        if($pidValue -eq $OwnerPid -and $class.ToString() -eq '#32770'){$dialog=$candidate;break}
        Start-Sleep -Milliseconds 100
    }
    if($dialog -eq [IntPtr]::Zero){
        $foreground=[MuonPickerTest]::GetForegroundWindow();[uint32]$foregroundPid=0;[void][MuonPickerTest]::GetWindowThreadProcessId($foreground,[ref]$foregroundPid)
        $class=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($foreground,$class,$class.Capacity)
        throw ("The isolated file picker did not become foreground (PID $foregroundPid, class $($class.ToString())).")
    }
    if($InspectOnly){[Console]::WriteLine($dialog.ToInt64());return}
    if($UseAutomation){
        $edits=New-Object System.Collections.Generic.List[long];$buttons=New-Object System.Collections.Generic.List[long]
        $cb=[MuonPickerTest+EnumChildProc]{param($h,$p) $class=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($h,$class,$class.Capacity);$id=[MuonPickerTest]::GetDlgCtrlID($h);if($class.ToString() -eq 'Edit' -and $id -eq 1148){$edits.Add($h.ToInt64())};if($class.ToString() -eq 'Button' -and $id -eq 1){$buttons.Add($h.ToInt64())};return $true}
        [void][MuonPickerTest]::EnumChildWindows($dialog,$cb,[IntPtr]::Zero)
        if($edits.Count -ne 1 -or $buttons.Count -ne 1){throw 'The isolated file picker controls were not found uniquely.'}
        if([MuonPickerTest]::SendText([IntPtr]::new($edits[0]),12,[IntPtr]::Zero,$FilePath) -eq [IntPtr]::Zero){throw 'The isolated file name field could not be set.'}
        if(-not [MuonPickerTest]::PostMessage($dialog,273,[IntPtr]::new(1),[IntPtr]::new($buttons[0]))){throw 'The isolated file picker could not be submitted.'}
        Start-Sleep -Milliseconds 300
        return
    }
    if([MuonPickerTest]::GetForegroundWindow() -ne $dialog){$fg=[MuonPickerTest]::GetForegroundWindow();[uint32]$fgPid=0;[void][MuonPickerTest]::GetWindowThreadProcessId($fg,[ref]$fgPid);$fgClass=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($fg,$fgClass,$fgClass.Capacity);throw ("The isolated file picker lost focus before input (PID $fgPid, class $($fgClass.ToString())).")}
    [System.Windows.Forms.SendKeys]::SendWait('%n')
    if([MuonPickerTest]::GetForegroundWindow() -ne $dialog){throw 'The isolated file picker lost focus before input.'}
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    $escaped=[regex]::Replace($FilePath,'[+^%~(){}]','{$0}')
    if([MuonPickerTest]::GetForegroundWindow() -ne $dialog){throw 'The isolated file picker lost focus before input.'}
    [System.Windows.Forms.SendKeys]::SendWait($escaped)
    if([MuonPickerTest]::GetForegroundWindow() -ne $dialog){throw 'The isolated file picker lost focus before input.'}
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Milliseconds 500
    if([MuonPickerTest]::GetForegroundWindow() -eq $dialog){
        $root=[System.Windows.Automation.AutomationElement]::FromHandle($dialog)
        $condition=New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ControlTypeProperty),([System.Windows.Automation.ControlType]::Edit)
        $edits=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
        $details=@();foreach($edit in $edits){$details+=('{0}:{1}' -f $edit.Current.Name,$edit.Current.AutomationId)}
        throw ('The test file dialog remained open. Edit controls: '+($details -join ', '))
    }
} finally {
    if(-not $InspectOnly -and $dialog -ne [IntPtr]::Zero -and [MuonPickerTest]::GetForegroundWindow() -eq $dialog){[System.Windows.Forms.SendKeys]::SendWait('{ESC}')}
}
