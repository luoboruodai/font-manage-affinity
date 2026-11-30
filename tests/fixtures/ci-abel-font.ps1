$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'The test font is installed only on disposable GitHub-hosted runners.'
}
$font = Join-Path $env:WINDIR 'Fonts/FontManageTest-Abel.ttf'
$source = 'https://raw.githubusercontent.com/google/fonts/3b99d83d2625944fc0b8bd328d793fa819b92381/ofl/abel/Abel-Regular.ttf'
$hash = '8809dcad25318225052f88333e208c5aad4adcb7b2c934c135735ec19aa410b4'
$temp = Join-Path $env:RUNNER_TEMP 'FontManageTest-Abel.ttf'
Invoke-WebRequest -Uri $source -OutFile $temp -UseBasicParsing
$sha = [Security.Cryptography.SHA256]::Create()
try { $actual = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($temp))).Replace('-', '') }
finally { $sha.Dispose() }
if ($actual -ne $hash) { throw 'Unexpected Abel test font' }
Copy-Item -LiteralPath $temp -Destination $font
New-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts' -Name 'Abel (TrueType)' -Value 'FontManageTest-Abel.ttf' -Force | Out-Null
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public class FontManageFixture {
    [DllImport("gdi32.dll", CharSet=CharSet.Unicode)] public static extern int AddFontResourceW(string path);
}
'@
if ([FontManageFixture]::AddFontResourceW($font) -eq 0) { throw 'Could not register the test font' }
