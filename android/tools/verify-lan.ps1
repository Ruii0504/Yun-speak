param()
$ErrorActionPreference='Stop'
$project=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$jdk=(Get-ChildItem -LiteralPath (Join-Path $project '.toolchain') -Directory -Filter 'jdk-17*' | Select-Object -First 1).FullName
$checks=Join-Path $project 'build/lan-checks'
New-Item -ItemType Directory -Path $checks -Force | Out-Null
$env:JAVA_TOOL_OPTIONS='-Dfile.encoding=UTF-8 -Duser.home="'+(Join-Path $project '.android-home')+'"'
$cert=Join-Path $checks 'fixture.der'
$key=Join-Path $checks 'fixture.p12'
if (!(Test-Path -LiteralPath $key)) {
  & (Join-Path $jdk 'bin/keytool.exe') -genkeypair -alias fixture -keyalg RSA -keysize 2048 -dname 'CN=LAN Test Fixture' -validity 30 -storetype PKCS12 -keystore $key -storepass test-fixture-only -keypass test-fixture-only -noprompt
  if($LASTEXITCODE -ne 0){throw 'Fixture generation failed'}
}
& (Join-Path $jdk 'bin/keytool.exe') -exportcert -alias fixture -keystore $key -storepass test-fixture-only -file $cert
if($LASTEXITCODE -ne 0){throw 'Fixture export failed'}
$sources=@((Join-Path $project 'app/src/main/java/com/qingshuo/mic/LanPairing.java'),(Join-Path $project 'app/src/main/java/com/qingshuo/mic/LanTrustManager.java'),(Join-Path $PSScriptRoot 'tests/LanSecurityTest.java'),(Join-Path $PSScriptRoot 'tests/LanTlsTest.java'))
& (Join-Path $jdk 'bin/javac.exe') -encoding UTF-8 -d $checks @sources
if($LASTEXITCODE -ne 0){throw 'Security check compilation failed'}
& (Join-Path $jdk 'bin/java.exe') -cp $checks com.qingshuo.mic.LanSecurityTest $cert
if($LASTEXITCODE -ne 0){throw 'Security checks failed'}
node (Join-Path $PSScriptRoot 'tests/transport.test.cjs')
if($LASTEXITCODE -ne 0){throw 'JS bridge checks failed'}

& (Join-Path $jdk 'bin/java.exe') -cp $checks com.qingshuo.mic.LanTlsTest $key
if($LASTEXITCODE -ne 0){throw 'TLS handshake checks failed'}
node (Join-Path $PSScriptRoot 'tests/phone-contract.test.cjs')
if($LASTEXITCODE -ne 0){throw 'Phone page contract checks failed'}