# 仅配置当前 PowerShell 进程，关闭终端后恢复原有 Java 和 Android 设置。
[CmdletBinding()]
param(
    [string]$Sdk = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }),
    [string]$Jdk,
    [string]$BuildTools = '37.0.0'
)

$ErrorActionPreference = 'Stop'
if (-not $Jdk) {
    $Jdk = Get-ChildItem "$env:LOCALAPPDATA\Flowline\Java" -Directory -Filter 'jdk-17*' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
    if (-not $Jdk) { $Jdk = $env:JAVA_HOME }
}
if (-not $Jdk -or -not (Test-Path -LiteralPath "$Jdk\bin\javac.exe")) {
    throw '请用 -Jdk 指定 JDK 安装目录。'
}
$Sdk = (Resolve-Path -LiteralPath $Sdk).Path
$Jdk = (Resolve-Path -LiteralPath $Jdk).Path
$tools = @(
    "$Sdk\platform-tools\adb.exe"
    "$Sdk\cmdline-tools\latest\bin\avdmanager.bat"
    "$Sdk\emulator\emulator.exe"
    "$Sdk\build-tools\$BuildTools\aapt.exe"
    "$Sdk\build-tools\$BuildTools\apksigner.bat"
)
foreach ($tool in $tools) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) {
        throw "缺少 $tool，请核对 -Sdk 和 -BuildTools 或安装对应组件。"
    }
}
$dirs = @("$Jdk\bin") + ($tools | ForEach-Object { Split-Path -Parent $_ } | Select-Object -Unique)
$env:JAVA_HOME = $Jdk
$env:ANDROID_HOME = $Sdk
if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT = $Sdk }
$env:Path = ($dirs + ($env:Path -split ';' | Where-Object { $_ -and $_ -notin $dirs })) -join ';'
Write-Host "JAVA_HOME=$Jdk"
Write-Host "ANDROID_HOME=$Sdk"
