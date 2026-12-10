param([ValidateSet('Debug','Release')][string]$Variant='Debug', [switch]$Offline, [switch]$UpdateLocks, [switch]$WithAndroidTests)
$ErrorActionPreference='Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$tools = Join-Path $project '.toolchain'
$jdk = Get-ChildItem -LiteralPath $tools -Directory -Filter 'jdk-17*' -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$jdk -or !(Test-Path -LiteralPath (Join-Path $tools 'gradle-8.9/bin/gradle.bat')) -or !(Test-Path -LiteralPath (Join-Path $tools 'sdk/platforms/android-34/android.jar'))) {
  throw 'Project toolchain missing. See android/README.md and tools/toolchain-lock.json; JDK 17, Gradle 8.9, SDK 34 are required.'
}
$env:JAVA_HOME=$jdk.FullName
$env:ANDROID_HOME=Join-Path $tools 'sdk'
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
$env:ANDROID_USER_HOME=Join-Path $project '.android-home'
$env:GRADLE_USER_HOME=Join-Path $project '.gradle-user-home'
$env:JAVA_TOOL_OPTIONS='-Dfile.encoding=UTF-8 -Duser.home="'+(Join-Path $project '.android-home')+'"'
New-Item -ItemType Directory -Path $env:ANDROID_USER_HOME,$env:GRADLE_USER_HOME -Force | Out-Null
$gradleArgs=@('--no-daemon','--console=plain','--max-workers=2',('-Djava.io.tmpdir='+(Join-Path $tools 'tmp')),('assemble'+$Variant),('lint'+$Variant))
if($WithAndroidTests){$gradleArgs+='assembleDebugAndroidTest'}
if($Offline){$gradleArgs+='--offline'}
if($UpdateLocks){$gradleArgs+=@('--write-locks','--write-verification-metadata','sha256')}
New-Item -ItemType Directory -Path (Join-Path $tools 'tmp') -Force | Out-Null
Push-Location -LiteralPath $project
try { & (Join-Path $tools 'gradle-8.9/bin/gradle.bat') @gradleArgs
  if($LASTEXITCODE -ne 0){throw "Android build failed ($LASTEXITCODE)"}
} finally { Pop-Location }
