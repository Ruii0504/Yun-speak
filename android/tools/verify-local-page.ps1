param([string]$EvidencePath)
$ErrorActionPreference='Stop'
$project=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$jdk=(Get-ChildItem -LiteralPath (Join-Path $project '.toolchain') -Directory -Filter 'jdk-17*' | Select-Object -First 1).FullName
$checks=Join-Path $project 'build/local-page-checks'
New-Item -ItemType Directory -Path $checks -Force | Out-Null
$env:JAVA_TOOL_OPTIONS='-Dfile.encoding=UTF-8 -Duser.home="'+(Join-Path $project '.android-home')+'" -Djava.io.tmpdir="'+(Join-Path $project '.toolchain/tmp')+'"'
node (Join-Path $PSScriptRoot 'tests/local-page-runtime.cjs') generate
if($LASTEXITCODE -ne 0){throw 'Fixture generation failed'}
& (Join-Path $jdk 'bin/javac.exe') -encoding UTF-8 -d $checks (Join-Path $project 'app/src/main/java/com/qingshuo/mic/LocalPhonePage.java') (Join-Path $PSScriptRoot 'tests/LocalPageTest.java')
if($LASTEXITCODE -ne 0){throw 'Local page test compilation failed'}
& (Join-Path $jdk 'bin/java.exe') -cp $checks com.qingshuo.mic.LocalPageTest (Join-Path $checks 'phone.html') (Join-Path $project 'app/src/main/assets/lan/transport.js') (Join-Path $checks 'response.json')
if($LASTEXITCODE -ne 0){throw 'Local response regression failed'}
if($EvidencePath){
  node (Join-Path $PSScriptRoot 'tests/local-page-runtime.cjs') $EvidencePath
  if($LASTEXITCODE -ne 0){throw 'Chromium local page regression failed'}
}
