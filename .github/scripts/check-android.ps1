# 独立编译检查。只使用临时资源，不调用本机演示签名流程。
$ErrorActionPreference = 'Stop'
$env:NODE_ENV = 'production'
$env:EXPO_OFFLINE = '1'
$env:CI = 'true'
Push-Location "$PSScriptRoot/../.."
$res = [IO.Directory]::CreateTempSubdirectory('flowline-ci-')
try {
    if ($IsWindows) { & ./scripts/Use-Android.ps1 }
    pnpm --dir mobile prebuild:android
    if ($LASTEXITCODE) { throw 'Expo prebuild failed' }
    $raw = $res.CreateSubdirectory('raw')
    Copy-Item mobile/android/app/src/demoRelease/res/xml $res.FullName -Recurse
    $key = [Security.Cryptography.RSA]::Create(2048)
    try {
        $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
            'CN=Flowline CI', $key, [Security.Cryptography.HashAlgorithmName]::SHA256,
            [Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$false,0,$true))
        $now = [DateTimeOffset]::UtcNow
        $cert = $request.CreateSelfSigned($now.AddMinutes(-1), $now.AddDays(1))
        $cert.ExportCertificatePem() | Set-Content (Join-Path $raw.FullName 'flowline_ca.pem') -Encoding ascii
        $cert.Dispose()
    } finally { $key.Dispose() }

    Push-Location mobile/android
    try {
        $gradle = if ($IsWindows) { './gradlew.bat' } else { './gradlew' }
        & $gradle -I ../../scripts/android-paths.gradle :app:assembleDemoRelease "-PflowlineCiRes=$($res.FullName)" `
            '-PreactNativeArchitectures=x86_64' '-Pexpo.useLegacyPackaging=true' --max-workers=2 --console=plain
        if ($LASTEXITCODE) { throw 'Android native build failed' }
        $apk = @(Get-ChildItem app/build/outputs/apk/demoRelease/*-unsigned.apk)
        if ($apk.Count -ne 1) { throw 'Expected one unsigned APK' }
        $zip = [IO.Compression.ZipFile]::OpenRead($apk[0].FullName)
        try {
            foreach ($name in 'assets/index.android.bundle','lib/x86_64/libexpo-sqlite.so') {
                if (!$zip.GetEntry($name).Length) { throw "Missing $name" }
            }
            $pem = @($zip.Entries | Where-Object FullName -Like '*.pem')
            if ($pem.Count -ne 1) { throw 'Expected one temporary CA' }
            $reader = [IO.StreamReader]::new($pem[0].Open())
            try {
                if ($reader.ReadToEnd() -cne (Get-Content "$($raw.FullName)/flowline_ca.pem" -Raw)) { throw 'Unexpected CA' }
            } finally { $reader.Dispose() }
        } finally { $zip.Dispose() }
        Write-Output 'Unsigned demoRelease verified with ephemeral CA, JS bundle and native SQLite.'
    } finally { Pop-Location }
} finally {
    Pop-Location
    if ($res.Parent.FullName -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and $res.Name.StartsWith('flowline-ci-')) {
        Remove-Item -LiteralPath $res.FullName -Recurse -Force
    }
}
