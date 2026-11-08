# Fetches the WebView2 SDK files the tray launcher needs (native/launcher/webview2/, committed) from nuget.org.
# Run by hand to change the SDK version:  powershell -File scripts/get-webview2.ps1 [version]
# The launcher hosts the app window in WebView2 (native/launcher/AppWindow.cs); the runtime itself comes with Windows.
param([string]$Version = '1.0.4191.47')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$out = Join-Path (Split-Path -Parent $PSScriptRoot) 'native\launcher\webview2'
$pkg = Join-Path $env:TEMP "webview2-$Version.nupkg"
Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$Version/microsoft.web.webview2.$Version.nupkg" -OutFile $pkg
New-Item -ItemType Directory -Force $out | Out-Null
$want = @{
    'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll'
    'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
    'runtimes/win-x64/native/WebView2Loader.dll' = 'WebView2Loader.dll'
    'LICENSE.txt' = 'LICENSE.txt'
}
$zip = [System.IO.Compression.ZipFile]::OpenRead($pkg)
try {
    foreach ($e in $zip.Entries) {
        $name = $want[$e.FullName]
        if ($name) { [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $out $name), $true); $want.Remove($e.FullName) }
    }
} finally { $zip.Dispose() }
Remove-Item $pkg
if ($want.Count) { throw "not in the package: $($want.Keys -join ', ')" }
Set-Content -Encoding ascii (Join-Path $out 'VERSION.txt') "Microsoft.Web.WebView2 $Version (https://www.nuget.org/packages/Microsoft.Web.WebView2)"
Get-ChildItem $out | ForEach-Object { "{0,-40} {1,8:N0} KB" -f $_.Name, ($_.Length / 1KB) }
