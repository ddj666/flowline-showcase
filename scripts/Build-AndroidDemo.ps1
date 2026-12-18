# PowerShell 7。共用原生工程，串行生成各架构。
[CmdletBinding()]
param(
    [ValidateSet('x86_64', 'arm64-v8a', IgnoreCase = $false)]
    [string]$Abi = 'x86_64',
    [switch]$Development
)

function Get-SignerDigest([string]$Path) {
    $result = apksigner.bat verify --print-certs $Path
    if ($LASTEXITCODE) { throw "验签失败 $Path" }
    $digests = @($result | ForEach-Object {
        if ($_ -match 'certificate SHA-256 digest: ([0-9a-f]{64})$') { $Matches[1] }
    } | Sort-Object -Unique)
    if ($digests.Count -ne 1) { throw '无法确定唯一签名' }
    return $digests[0]
}

$ErrorActionPreference = 'Stop'
Push-Location "$PSScriptRoot/.."
try {
    & ./scripts/Use-Android.ps1
    $dir = Join-Path $PWD '.local-backups/android'
    if (!(Test-Path "$dir/res/raw/flowline_ca.pem")) { throw '缺少本机 CA 公证书，请先按开发指南配置 HTTPS' }
    $lock = [IO.File]::Open("$dir/build.lock", 'OpenOrCreate', 'Write', 'None')
    $runtime = Get-Content mobile/runtime.json -Raw | ConvertFrom-Json
    $mode = if ($Development) { 'development' } else { 'demo' }
    $apk = "$dir/Flowline-$mode-$Abi.apk"
    $candidate = "$dir/$mode-$Abi.pending.apk"
    $previous = @(Get-ChildItem $dir -Filter "Flowline-$mode-*.apk" -File |
        ForEach-Object { Get-SignerDigest $_.FullName } | Sort-Object -Unique)
    if ($previous.Count -gt 1) { throw '已有同类安装包的签名不一致，请核实来源' }
    if (!$Development -and $previous.Count -and !(Test-Path "$dir/demo.p12")) {
        throw '已有演示包，请恢复原签名资料'
    }
    $ca = '.local-backups/android/res/raw/flowline_ca.pem'
    if ((Get-Content $ca -Raw) -notmatch '(?s)^\s*-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----\s*$') {
        throw '只允许单个 CA 公证书'
    }
    $env:NODE_ENV = if ($Development) { 'development' } else { 'production' }
    $env:EXPO_OFFLINE = '1'
    $env:CI = 'true'
    pnpm --dir mobile prebuild:android
    if ($LASTEXITCODE) { throw '生成工程失败' }
    $source = if ($Development) { 'flowlineDev' } else { 'demoRelease' }
    $raw = "mobile/android/app/src/$source/res/raw"
    New-Item -Force -ItemType Directory $raw | Out-Null
    Copy-Item $ca "$raw/flowline_ca.pem"
    Push-Location mobile/android
    try {
        [string[]]$tasks = if ($Development) { ':app:assembleDebug', '-PflowlineDev=true' } else { ':app:assembleDemoRelease' }
        ./gradlew.bat -I ../../scripts/android-paths.gradle @tasks "-PreactNativeArchitectures=$Abi" --build-cache '-Pexpo.useLegacyPackaging=true' --max-workers=8 --console=plain
        if ($LASTEXITCODE) { throw '构建失败' }
    } finally { Pop-Location }

    if ($Development) {
        Copy-Item mobile/android/app/build/outputs/apk/debug/app-debug.apk $candidate
    } else {
        $store = "$dir/demo.p12"
        $secret = "$dir/demo.dpapi"
        $unsigned = Get-Item 'mobile/android/app/build/outputs/apk/demoRelease/*-unsigned.apk'
        if ((Test-Path $store) -ne (Test-Path $secret)) { throw '演示签名文件不完整，请恢复原文件' }
        try {
            if (!(Test-Path $store)) {
                $env:FLOWLINE_SIGN_PASS = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
                keytool -genkeypair -keystore $store -storetype PKCS12 -alias flowline -keyalg RSA -keysize 3072 -validity 3650 -dname 'CN=Flowline Local Demo' -storepass:env FLOWLINE_SIGN_PASS
                if ($LASTEXITCODE) { throw '签名密钥生成失败' }
                ConvertTo-SecureString $env:FLOWLINE_SIGN_PASS -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $secret
            } else {
                $pass = Get-Content $secret | ConvertTo-SecureString
                $env:FLOWLINE_SIGN_PASS = [Net.NetworkCredential]::new('', $pass).Password
            }
            apksigner.bat sign --v4-signing-enabled true --ks $store --ks-pass env:FLOWLINE_SIGN_PASS --ks-key-alias flowline --out $candidate $unsigned.FullName
            if ($LASTEXITCODE -or !(Test-Path "$candidate.idsig")) { throw '签名失败' }
        } finally { $env:FLOWLINE_SIGN_PASS = $null }
    }
    $digest = Get-SignerDigest $candidate
    if ($previous.Count -and $digest -ne $previous[0]) { throw '签名与旧包不符，保留旧包' }
    $badging = aapt.exe dump badging $candidate
    if ($LASTEXITCODE -or !$badging[0].StartsWith("package: name='$($runtime.$mode)'")) { throw '包名不符' }
    $zip = [IO.Compression.ZipFile]::OpenRead($candidate)
    try {
        $libs = @($zip.Entries | Where-Object FullName -Match '^lib/[^/]+/.+\.so$')
        $abis = @($libs | ForEach-Object { $_.FullName.Split('/')[1] } | Sort-Object -Unique)
        if ($abis.Count -ne 1 -or $abis[0] -ne $Abi) { throw '原生库架构不符' }
        if (!$zip.GetEntry("lib/$Abi/libexpo-sqlite.so")) { throw '缺少原生 SQLite 库' }
        if (!$Development -and !$zip.GetEntry('assets/index.android.bundle')) { throw '缺少内嵌 JS' }
    } finally { $zip.Dispose() }
    $summary = [ordered]@{
        package = $runtime.$mode
        abi = $Abi
        libraries = $libs.Count
        signerSHA256 = $digest
        sha256 = (Get-FileHash $candidate).Hash
        bytes = (Get-Item $candidate).Length
    } | ConvertTo-Json
    [IO.File]::Move($candidate, $apk, $true)
    if (!$Development) {
        [IO.File]::Move("$candidate.idsig", "$apk.idsig", $true)
    }
    Set-Content "$apk.json" $summary
    $summary
} finally {
    if ($lock) { $lock.Dispose() }
    Pop-Location
}
