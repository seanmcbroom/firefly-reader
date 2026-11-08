# Draws the Blueberry icon (a blueberry with a hard offset shadow, in the study-desk palette) and writes static/icon.ico
# with 16, 24, 32, 48 and 256 px images (small sizes as 32-bit DIBs so .NET's Icon class reads them, 256 as PNG).
# Run once after changing the drawing; the .ico is committed:  powershell -File scripts/make-icon.ps1 [preview.png]
param([string]$Preview)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$ink = [System.Drawing.Color]::FromArgb(255, 0x3a, 0x28, 0x1e)    # --ink, cocoa
$shadow = [System.Drawing.Color]::FromArgb(110, 0x3a, 0x28, 0x1e) # --shadow, a little stronger so it reads on dark taskbars
$berry = [System.Drawing.Color]::FromArgb(255, 0x35, 0x4a, 0x80)
$berryDark = [System.Drawing.Color]::FromArgb(255, 0x26, 0x36, 0x63)
$crown = [System.Drawing.Color]::FromArgb(255, 0x1c, 0x24, 0x40)
$paper = [System.Drawing.Color]::FromArgb(230, 0xf7, 0xef, 0xe1)  # --page

function Star([float]$cx, [float]$cy, [float]$outer, [float]$inner) {
    $pts = New-Object 'System.Drawing.PointF[]' 10
    for ($i = 0; $i -lt 10; $i++) {
        $r = if ($i % 2 -eq 0) { $outer } else { $inner }
        $a = -[Math]::PI / 2 + $i * [Math]::PI / 5
        $pts[$i] = New-Object System.Drawing.PointF ([float]($cx + $r * [Math]::Cos($a))), ([float]($cy + $r * [Math]::Sin($a)))
    }
    return , $pts
}

function Draw([int]$s) {
    $bmp = New-Object System.Drawing.Bitmap $s, $s, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $stroke = [Math]::Max(1.0, $s / 22.0)
    $r = $s * 0.40
    $off = [Math]::Max(1.0, [Math]::Round($s * 0.06))
    $cx = $s * 0.5 - $off / 2
    $cy = $s * 0.53 - $off / 2

    # hard offset shadow (no blur), like the app's floating layers
    $b = New-Object System.Drawing.SolidBrush $shadow
    $g.FillEllipse($b, [float]($cx - $r + $off), [float]($cy - $r + $off), [float](2 * $r), [float](2 * $r))
    $b.Dispose()

    # the berry, darker towards the lower right
    $rect = New-Object System.Drawing.RectangleF ([float]($cx - $r)), ([float]($cy - $r)), ([float](2 * $r)), ([float](2 * $r))
    $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $berry, $berryDark, 45.0
    $g.FillEllipse($grad, $rect)
    $grad.Dispose()
    $pen = New-Object System.Drawing.Pen $ink, ([float]$stroke)
    $g.DrawEllipse($pen, $rect)
    $pen.Dispose()

    # the crown: a five-point calyx near the top
    $starCy = $cy - $r * 0.55
    $pts = Star $cx $starCy ($r * 0.32) ($r * 0.15)
    $b = New-Object System.Drawing.SolidBrush $crown
    $g.FillPolygon($b, $pts)
    $b.Dispose()

    # a paper-coloured highlight (left out at 16 px, where it would only be noise)
    if ($s -ge 24) {
        $hr = $r * 0.15
        $b = New-Object System.Drawing.SolidBrush $paper
        $g.FillEllipse($b, [float]($cx - $r * 0.52 - $hr), [float]($cy + $r * 0.02 - $hr), [float](2 * $hr), [float](2 * $hr * 1.3))
        $b.Dispose()
    }
    $g.Dispose()
    return $bmp
}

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

$root = Split-Path -Parent $PSScriptRoot
$sizes = 16, 24, 32, 48, 256
$images = @()
foreach ($s in $sizes) {
    $bmp = Draw $s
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
$file = Join-Path $root 'static\icon.ico'
[System.IO.File]::WriteAllBytes($file, $out.ToArray())
Write-Output "wrote $file ($($out.Length) bytes)"
