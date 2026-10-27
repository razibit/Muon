$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$modelRoot = Join-Path $project 'models'
$modelName = 'vosk-model-small-en-us-0.15'
$modelDir = Join-Path $modelRoot $modelName
$archive = Join-Path $modelRoot "$modelName.zip"
$expectedHash = '30F26242C4EB449F948E42CB302DD7A686CB29A3423A8367F99FF41780942498'
if (Test-Path -LiteralPath (Join-Path $modelDir 'am/final.mdl')) {
  Write-Output 'Wake model is already installed.'
  exit 0
}
New-Item -ItemType Directory -Force -Path $modelRoot | Out-Null
if (!(Test-Path -LiteralPath $archive)) {
  Invoke-WebRequest -Uri 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip' -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expectedHash) {
  throw "Wake model archive checksum failed: $archive"
}
Expand-Archive -LiteralPath $archive -DestinationPath $modelRoot -Force
if (!(Test-Path -LiteralPath (Join-Path $modelDir 'am/final.mdl'))) { throw 'Wake model extraction failed.' }
Write-Output 'Wake model installed.'
