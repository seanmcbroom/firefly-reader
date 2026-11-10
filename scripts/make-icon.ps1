# Draws the Yomiberry icon (a blueberry seen from above: its five-pointed crown, an ink outline and a hard offset shadow, the same
# drawing as the app bar's mark in static/index.html) and writes static/icon.ico
# with 16, 24, 32, 48 and 256 px images (small sizes as 32-bit DIBs so .NET's Icon class reads them, 256 as PNG).
# Run once after changing the drawing; the .ico is committed:  powershell -File scripts/make-icon.ps1 [preview.png]
param([string]$Preview)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$ink = [System.Drawing.Color]::FromArgb(255, 0x3a, 0x28, 0x1e)    # --ink, cocoa
$shadow = [System.Drawing.Color]::FromArgb(110, 0x3a, 0x28, 0x1e) # --mark-shadow, a little stronger so it reads on dark taskbars
# An .ico can't follow the theme, so the berry uses the dark theme's brighter --berry / --berry-core (it stays bright on dark
# taskbars) while the outline stays ink (it keeps a crisp edge on light backgrounds).
$berry = [System.Drawing.Color]::FromArgb(255, 0x97, 0xae, 0xf0)  # --berry (dark theme)
$core = [System.Drawing.Color]::FromArgb(255, 0x6b, 0x81, 0xc4)   # --berry-core (dark theme)
$calyx = [System.Drawing.Color]::FromArgb(255, 0x1c, 0x24, 0x40)  # --calyx
$leaf = [System.Drawing.Color]::FromArgb(255, 0x7f, 0xb0, 0x69)   # .mark .leaf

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

    # the 32-unit SVG mark scaled to $s: berry radius 11.5 at (15,18), shadow offset (1.5,1.5), crown radius 6.37 (inner .45 of it), a leaf on top
    $k = $s / 32.0
    $stroke = [Math]::Max(1.0, $s / 20.0)
    $off = [Math]::Max(1.0, [Math]::Round($s * 0.05))
    $r = 11.5 * $k
    $cx = 15 * $k
    $cy = 18 * $k

    # hard offset shadow (no blur), like the app's floating layers
    $b = New-Object System.Drawing.SolidBrush $shadow
    $g.FillEllipse($b, [float]($cx - $r + $off), [float]($cy - $r + $off), [float](2 * $r), [float](2 * $r))
    $b.Dispose()

    # the berry, flat, with an ink outline
    $rect = New-Object System.Drawing.RectangleF ([float]($cx - $r)), ([float]($cy - $r)), ([float](2 * $r)), ([float](2 * $r))
    $b = New-Object System.Drawing.SolidBrush $berry
    $g.FillEllipse($b, $rect)
    $b.Dispose()
    $pen = New-Object System.Drawing.Pen $ink, ([float]$stroke)
    $g.DrawEllipse($pen, $rect)
    $pen.Dispose()

    # the crown, seen from above, filling the middle
    $outer = 6.37 * $k
    $pts = Star $cx ($cy + 0.35 * $k) $outer ($outer * 0.45)
    $b = New-Object System.Drawing.SolidBrush $calyx
    $g.FillPolygon($b, $pts)
    $b.Dispose()

    # its dimple (left out at 16 px, where it would only be noise)
    if ($s -ge 24) {
        $cr = 1.7 * $k
        $b = New-Object System.Drawing.SolidBrush $core
        $g.FillEllipse($b, [float]($cx - $cr), [float]($cy + 0.2 * $k - $cr), [float](2 * $cr), [float](2 * $cr))
        $b.Dispose()
    }

    # the leaf: gives the silhouette something besides a circle
    $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $gp.AddBezier([float](15 * $k), [float](6.8 * $k), [float](15 * $k), [float](4.5 * $k), [float](17 * $k), [float](2.6 * $k), [float](21.5 * $k), [float](2.6 * $k))
    $gp.AddBezier([float](21.5 * $k), [float](2.6 * $k), [float](21.5 * $k), [float](6 * $k), [float](18.8 * $k), [float](8 * $k), [float](15 * $k), [float](6.8 * $k))
    $gp.CloseFigure()
    $b = New-Object System.Drawing.SolidBrush $leaf
    $g.FillPath($b, $gp)
    $b.Dispose()
    $pen = New-Object System.Drawing.Pen $ink, ([float][Math]::Max(1.0, $s / 26.0))
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawPath($pen, $gp)
    $pen.Dispose()
    $gp.Dispose()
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

