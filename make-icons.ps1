#requires -Version 5.1
<# Genere les icones de l'extension : oeil vert (pont OK + page lue) et gris (inactif). #>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$OutDir = Join-Path $Root 'extension\icons'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function New-RoundedPath([System.Drawing.RectangleF]$Rect, [float]$Radius) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $Radius * 2
    $path.AddArc($Rect.X, $Rect.Y, $d, $d, 180, 90)
    $path.AddArc($Rect.Right - $d, $Rect.Y, $d, $d, 270, 90)
    $path.AddArc($Rect.Right - $d, $Rect.Bottom - $d, $d, $d, 0, 90)
    $path.AddArc($Rect.X, $Rect.Bottom - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-EyeIcon([string]$Path, [int]$Size, [System.Drawing.Color]$Color) {
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = [float]([Math]::Max(1, $Size * 0.05))
    $rect = New-Object System.Drawing.RectangleF($pad, $pad, ($Size - 2 * $pad), ($Size - 2 * $pad))
    $radius = [float]($Size * 0.26)
    $bgPath = New-RoundedPath $rect $radius

    $bgBrush = New-Object System.Drawing.SolidBrush($Color)
    $g.FillPath($bgBrush, $bgPath)

    # Oeil : amande blanche + pupille de la couleur du fond
    $eyeW = [float]($Size * 0.66)
    $eyeH = [float]($Size * 0.44)
    $eyeX = [float](($Size - $eyeW) / 2)
    $eyeY = [float](($Size - $eyeH) / 2)
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $g.FillEllipse($white, $eyeX, $eyeY, $eyeW, $eyeH)

    $pupilD = [float]($Size * 0.24)
    $pupilX = [float](($Size - $pupilD) / 2)
    $pupilY = [float](($Size - $pupilD) / 2)
    $g.FillEllipse($bgBrush, $pupilX, $pupilY, $pupilD, $pupilD)

    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
    $bgBrush.Dispose()
    $white.Dispose()
}

$on  = [System.Drawing.Color]::FromArgb(255, 34, 197, 94)   # vert
$off = [System.Drawing.Color]::FromArgb(255, 154, 160, 166) # gris

foreach ($size in 16, 32, 48, 128) {
    New-EyeIcon (Join-Path $OutDir "on$size.png")  $size $on
    New-EyeIcon (Join-Path $OutDir "off$size.png") $size $off
}

Get-ChildItem $OutDir | Select-Object Name, Length | Format-Table -AutoSize
Write-Host "Icones generees dans $OutDir" -ForegroundColor Green
