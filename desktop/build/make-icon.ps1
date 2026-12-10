param([string]$SharpModule = '', [string]$Node = 'node')
$ErrorActionPreference = 'Stop'
$generator = Join-Path $PSScriptRoot '..\scripts\generate-app-icons.cjs'
if ($SharpModule) { & $Node $generator --sharp $SharpModule }
else { & $Node $generator }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
