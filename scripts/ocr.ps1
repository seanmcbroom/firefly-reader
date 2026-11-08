# Persistent Windows OCR worker.
# Protocol: one base64-encoded image per line on stdin -> one JSON line on stdout.
# First output line is a status line: {"ready":true} or {"ready":false,"error":"..."}
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($op, [Type]$type) {
    $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    $null = $task.Wait(-1)
    $task.Result
}

function Emit($obj) {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $obj -Compress -Depth 6))
    [Console]::Out.Flush()
}

$lang = if ($args.Count -gt 0) { $args[0] } else { 'ja' }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($lang))
if ($null -eq $engine) {
    Emit @{ ready = $false; error = "Windows OCR language '$lang' is not installed." }
} else {
    Emit @{ ready = $true; lang = $lang; maxDim = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension }
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    if ($line.Length -eq 0) { continue }
    try {
        if ($null -eq $engine) { throw "Windows OCR language '$lang' is not installed." }
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $bytes = [Convert]::FromBase64String($line)
        $ms = New-Object System.IO.MemoryStream (, $bytes)
        $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
        $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $w = $bitmap.PixelWidth; $h = $bitmap.PixelHeight
        $lines = @($result.Lines | ForEach-Object {
            @{ text = $_.Text; words = @($_.Words | ForEach-Object {
                $r = $_.BoundingRect
                @{ t = $_.Text; x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
            }) }
        })
        $bitmap.Dispose(); $ras.Dispose(); $ms.Dispose()
        Emit @{ width = $w; height = $h; lines = $lines; engineMs = [int]$sw.ElapsedMilliseconds }
    } catch {
        Emit @{ error = $_.Exception.Message }
    }
}
