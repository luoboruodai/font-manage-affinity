$ErrorActionPreference = 'Stop'
$runtimeId = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$keys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$runtimeId",
    "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$runtimeId",
    "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$runtimeId"
)
function Get-RuntimeVersion {
    foreach ($key in $keys) {
        $version = (Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction SilentlyContinue).pv
        if ($version -and $version -ne '0.0.0.0') { return $version }
    }
}
$version = Get-RuntimeVersion
if (-not $version) {
    if ($env:CI -ne 'true') { throw 'WebView2 Runtime is required for the Windows native integration test.' }
    $installer = Join-Path $env:TEMP 'font-manage-webview2-setup.exe'
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $installer
    $signature = Get-AuthenticodeSignature $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft Corporation') {
        throw 'The WebView2 installer must have a valid Microsoft signature.'
    }
    $process = Start-Process -FilePath $installer -ArgumentList '/silent', '/install' -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "WebView2 installation failed with exit code $($process.ExitCode)." }
    $version = Get-RuntimeVersion
    if (-not $version) { throw 'The WebView2 Runtime registry version is missing after installation.' }
    Remove-Item $installer
}
Write-Output "WebView2 Evergreen Runtime $version"
