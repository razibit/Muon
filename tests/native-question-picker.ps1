param([int]$OwnerPid,[string]$FilePath)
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
}
'@
if(-not (Test-Path -LiteralPath $FilePath -PathType Leaf)){throw 'The controlled test file is missing.'}
$dialog=[IntPtr]::Zero
try {
    for($i=0;$i -lt 80;$i++){
        $candidate=[MuonPickerTest]::GetForegroundWindow()
        [uint32]$pidValue=0;[void][MuonPickerTest]::GetWindowThreadProcessId($candidate,[ref]$pidValue)
        $class=New-Object System.Text.StringBuilder 256;[void][MuonPickerTest]::GetClassName($candidate,$class,$class.Capacity)
        if($pidValue -eq $OwnerPid -and $class.ToString() -eq '#32770'){$dialog=$candidate;break}
        Start-Sleep -Milliseconds 100
    }
    if($dialog -eq [IntPtr]::Zero){throw 'The isolated file picker did not become foreground.'}
    [System.Windows.Forms.SendKeys]::SendWait('%n')
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    $escaped=[regex]::Replace($FilePath,'[+^%~(){}]','{$0}')
    [System.Windows.Forms.SendKeys]::SendWait($escaped)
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
    if($dialog -ne [IntPtr]::Zero -and [MuonPickerTest]::GetForegroundWindow() -eq $dialog){[System.Windows.Forms.SendKeys]::SendWait('{ESC}')}
}
