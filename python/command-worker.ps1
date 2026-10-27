$ErrorActionPreference='Continue'
while ($null -ne ($agentLine = [Console]::ReadLine())) {
  try {
    $agentRequest = $agentLine | ConvertFrom-Json
    if ($agentRequest.directory) { Set-Location -LiteralPath $agentRequest.directory -ErrorAction Stop }
    $global:LASTEXITCODE = 0
    $agentBlock = [ScriptBlock]::Create($agentRequest.command)
    $agentItems = @(. $agentBlock 2>&1)
    $agentOut = @(); $agentErr = @()
    foreach ($agentItem in $agentItems) {
      if ($agentItem -is [System.Management.Automation.ErrorRecord]) { $agentErr += $agentItem.ToString() }
      else { $agentOut += $agentItem.ToString() }
    }
    $agentExit = $global:LASTEXITCODE
    if ($agentErr.Count -gt 0 -and $agentExit -eq 0) { $agentExit = 1 }
    $agentResponse = @{ id=$agentRequest.id; stdout=($agentOut -join "`n"); stderr=($agentErr -join "`n"); exitCode=$agentExit; directory=(Get-Location).Path }
  } catch { $agentResponse = @{id=$agentRequest.id; stdout=''; stderr=$_.Exception.Message; exitCode=1; directory=(Get-Location).Path} }
  [Console]::Out.WriteLine(($agentResponse | ConvertTo-Json -Compress -Depth 5))
}

