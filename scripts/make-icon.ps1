# Makes static/icon.ico (the window, taskbar and tray icon) from the mark: docs/images/mark.svg (a red book with 蛍 on its
# cover; also the README's picture) and docs/images/mark-small.svg (every size below 256 px: no blurred shadow, and a
# simpler 蛍 drawn on the pixel grid). The SVGs are drawn by headless Edge on a transparent page, each at its size. mark-small.svg is also
# copied to static/mark.svg, the mark beside the name in the page's app bar.
# 16, 24, 32, 48 and 256 px images (small sizes as 32-bit DIBs so .NET's Icon class reads them, 256 as PNG).
# Run once after changing the drawing; the .ico is committed:  powershell -File scripts/make-icon.ps1 [preview.png]
param([string]$Preview)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$static = Join-Path $root 'static'
$docs = Join-Path $root 'docs\images'
$edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw 'Microsoft Edge not found' }

# One row of images, each at its own size (so each is drawn for that size, not scaled down), at known positions.
$sizes = 16, 24, 32, 48, 256
$x = 0
$cells = @()
$imgs = foreach ($s in $sizes) {
    $file = if ($s -lt 256) { 'mark-small.svg' } else { 'mark.svg' }
    $uri = ([System.Uri](Join-Path $docs $file)).AbsoluteUri
    $cells += , @($x, $s)
    "<img src=""$uri"" width=""$s"" height=""$s"" style=""position:absolute;left:${x}px;top:0"">"
    $x += $s + 8
}
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("firefly-icon-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $tmp | Out-Null
try {
    $html = Join-Path $tmp 'icon.html'
    $shot = Join-Path $tmp 'icon.png'
    "<!doctype html><html><body style=""margin:0;background:transparent"">$($imgs -join '')</body></html>" |
        Set-Content -Encoding utf8 $html
    $ErrorActionPreference = 'Continue' # Edge reports on stderr, which Windows PowerShell would take as a failure
    & $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --allow-file-access-from-files `
        --default-background-color=00000000 --window-size="$x,256" --virtual-time-budget=3000 `
        --user-data-dir="$tmp\edge" --screenshot="$shot" ([System.Uri]$html).AbsoluteUri 2>$null | Out-Null
    $ErrorActionPreference = 'Stop'
    for ($i = 0; $i -lt 50 -and -not (Test-Path $shot); $i++) { Start-Sleep -Milliseconds 100 }
    $sheet = New-Object System.Drawing.Bitmap $shot

    function DibBytes([System.Drawing.Bitmap]$bmp) {
        $s = $bmp.Width
        $ms = New-Object System.IO.MemoryStream
        $w = New-Object System.IO.BinaryWriter $ms
        $maskRow = [int][Math]::Floor(($s + 31) / 32) * 4
        $w.Write([int]40); $w.Write([int]$s); $w.Write([int]($s * 2)); $w.Write([int16]1); $w.Write([int16]32)
        $w.Write([int]0); $w.Write([int]($s * $s * 4 + $maskRow * $s)); $w.Write([int]0); $w.Write([int]0); $w.Write([int]0); $w.Write([int]0)
        for ($y = $s - 1; $y -ge 0; $y--) {
            for ($x = 0; $x -lt $s; $x++) {
                $c = $bmp.GetPixel($x, $y)
                $w.Write([byte]$c.B); $w.Write([byte]$c.G); $w.Write([byte]$c.R); $w.Write([byte]$c.A)
            }
        }
        $w.Write((New-Object 'byte[]' ($maskRow * $s))) # AND mask unused: the alpha channel decides
        $w.Flush()
        return , $ms.ToArray()
    }

    $images = @()
    foreach ($cell in $cells) {
        $s = $cell[1]
        $bmp = $sheet.Clone((New-Object System.Drawing.Rectangle $cell[0], 0, $s, $s), [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        if ($s -eq 256) {
            $ms = New-Object System.IO.MemoryStream
            $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
            $images += , $ms.ToArray()
            if ($Preview) { $bmp.Save($Preview, [System.Drawing.Imaging.ImageFormat]::Png) }
        } else {
            $images += , (DibBytes $bmp)
        }
        $bmp.Dispose()
    }
    $sheet.Dispose()
} finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]; $len = $images[$i].Length
    $dim = if ($s -ge 256) { 0 } else { $s }
    $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([int16]1); $w.Write([int16]32); $w.Write([int]$len); $w.Write([int]$offset)
    $offset += $len
}
foreach ($img in $images) { $w.Write($img) }
$w.Flush()
$file = Join-Path $static 'icon.ico'
[System.IO.File]::WriteAllBytes($file, $out.ToArray())
Write-Output "wrote $file ($($out.Length) bytes)"
Copy-Item (Join-Path $docs 'mark-small.svg') (Join-Path $static 'mark.svg')
Write-Output "wrote $(Join-Path $static 'mark.svg')"
