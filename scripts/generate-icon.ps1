$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$build = Join-Path (Split-Path $PSScriptRoot) 'build'
[void][IO.Directory]::CreateDirectory($build)
$sizes = 16, 24, 32, 48, 64, 128, 256
$hero = [Drawing.Image]::FromFile((Join-Path $build 'pcb-hero-rgba.png'))
$base = [Drawing.Bitmap]::new(1024,1024)
$g = [Drawing.Graphics]::FromImage($base)
$g.SmoothingMode = 'AntiAlias'
$g.InterpolationMode = 'HighQualityBicubic'
$g.ScaleTransform(4,4)
$path = [Drawing.Drawing2D.GraphicsPath]::new()
$path.AddArc(4,4,106,106,180,90)
$path.AddArc(146,4,106,106,270,90)
$path.AddArc(146,146,106,106,0,90)
$path.AddArc(4,146,106,106,90,90)
$path.CloseFigure()
$fill = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Rectangle]::new(0,0,256,256),
    [Drawing.Color]::FromArgb(252,254,255),[Drawing.Color]::FromArgb(158,197,218),65.0)
$rim = [Drawing.Pen]::new([Drawing.Color]::FromArgb(190,255,255,255),2)
$g.FillPath($fill,$path)
$g.DrawPath($rim,$path)
$g.SetClip($path)
$g.TranslateTransform(128,128)
$g.RotateTransform(-19)
# Layer offset alpha silhouettes to keep the shadow aligned with the component edges.
$attrs = [Drawing.Imaging.ImageAttributes]::new()
$matrix = [Drawing.Imaging.ColorMatrix]::new()
$matrix.Matrix00 = $matrix.Matrix11 = $matrix.Matrix22 = 0
$matrix.Matrix41 = 0.08
$matrix.Matrix42 = 0.18
$matrix.Matrix33 = 0.023
$attrs.SetColorMatrix($matrix)
for ($i=0; $i -lt 24; $i++) {
    $x = -130 + [Math]::Round(5*[Math]::Cos($i*2.4))
    $y = -89 + [Math]::Round(6*[Math]::Sin($i*2.4))
    $rect = [Drawing.Rectangle]::new($x,$y,244,210)
    $g.DrawImage($hero,$rect,0,0,$hero.Width,$hero.Height,[Drawing.GraphicsUnit]::Pixel,$attrs)
}
$g.DrawImage($hero,[Drawing.Rectangle]::new(-127,-99,244,210))
foreach ($resource in $attrs,$hero,$g,$path,$fill,$rim) { $resource.Dispose() }
$images = @()
foreach ($size in $sizes) {
    $bitmap = [Drawing.Bitmap]::new($size,$size)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.PixelOffsetMode = 'HighQuality'
    $g.DrawImage($base,0,0,$size,$size)
    $stream = [IO.MemoryStream]::new()
    $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
    $images += ,$stream.ToArray()
    foreach ($resource in $stream,$g,$bitmap) { $resource.Dispose() }
}
$base.Dispose()
[IO.File]::WriteAllBytes((Join-Path $build 'icon.png'), $images[-1])
$writer = [IO.BinaryWriter]::new([IO.File]::Create((Join-Path $build 'icon.ico')))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Length)
    $offset = 6 + 16 * $sizes.Length
    for ($i = 0; $i -lt $sizes.Length; $i++) {
        $size = $sizes[$i] % 256
        $writer.Write([byte[]]@($size,$size,0,0))
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([int]$images[$i].Length)
        $writer.Write([int]$offset)
        $offset += $images[$i].Length
    }
    foreach ($image in $images) { $writer.Write([byte[]]$image) }
} finally { $writer.Dispose() }
