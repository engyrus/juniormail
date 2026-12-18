# Generates JuniorMail Chrome extension icons (16, 32, 48, 128 px)
# Design: "Jr" in a serif font on a white envelope, with a red background.

Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot "..\icons"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-RoundedRectPath {
    param(
        [float]$X,
        [float]$Y,
        [float]$Width,
        [float]$Height,
        [float]$Radius
    )
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $Radius * 2
    if ($Radius -le 0) {
        $path.AddRectangle([System.Drawing.RectangleF]::new($X, $Y, $Width, $Height))
        return $path
    }
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $Width - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $Width - $d, $Y + $Height - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $Height - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function Render-Icon {
    param([int]$Size)

    # Supersample 4x for crisp anti-aliased edges and typography
    $scale = 4
    $s = $Size * $scale

    $hiRes = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($hiRes)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    # 1. Red rounded-square background with subtle vertical gradient
    $pad = $s * 0.04
    $bgW = $s - ($pad * 2)
    $bgR = $s * 0.21
    $bgPath = New-RoundedRectPath -X $pad -Y $pad -Width $bgW -Height $bgW -Radius $bgR
    $bgRect = New-Object System.Drawing.RectangleF($pad, $pad, $bgW, $bgW)
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $bgRect,
        [System.Drawing.Color]::FromArgb(255, 224, 52, 40),
        [System.Drawing.Color]::FromArgb(255, 179, 20, 18),
        90
    )
    $g.FillPath($bgBrush, $bgPath)

    # Subtle inner top highlight for depth
    $innerPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(35, 255, 255, 255), ($s * 0.015))
    $g.DrawPath($innerPen, $bgPath)

    # 2. White envelope centered on the red background
    $envW = $s * 0.76
    $envH = $s * 0.56
    $envX = ($s - $envW) / 2
    $envY = ($s - $envH) / 2 + ($s * 0.01)
    $envR = $s * 0.065

    # Soft shadow beneath envelope
    $shadowOffset = $s * 0.025
    $shadowPath = New-RoundedRectPath -X $envX -Y ($envY + $shadowOffset) -Width $envW -Height $envH -Radius $envR
    $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(65, 90, 8, 8))
    $g.FillPath($shadowBrush, $shadowPath)

    # Envelope body
    $envPath = New-RoundedRectPath -X $envX -Y $envY -Width $envW -Height $envH -Radius $envR
    $envBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
    $g.FillPath($envBrush, $envPath)

    # Clip to envelope for flap geometry
    $state = $g.Save()
    $g.SetClip($envPath)

    # Subtle top flap shading
    $flapPts = @(
        [System.Drawing.PointF]::new($envX - ($s * 0.02), $envY - ($s * 0.01)),
        [System.Drawing.PointF]::new($envX + ($envW / 2), $envY + ($envH * 0.44)),
        [System.Drawing.PointF]::new($envX + $envW + ($s * 0.02), $envY - ($s * 0.01))
    )
    $flapFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 246, 248))
    $g.FillPolygon($flapFill, $flapPts)

    # Envelope flap V-crease line
    $creaseWidth = [Math]::Max(2.0, $s * 0.022)
    $creasePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 212, 216, 222), $creaseWidth)
    $creasePen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawLines($creasePen, $flapPts)

    $g.Restore($state)

    # 3. "Jr" in bold serif font (Georgia) centered cleanly on the white envelope
    $fontSizeRatio = if ($Size -le 16) { 0.37 } else { 0.35 }
    $fontSize = $s * $fontSizeRatio
    $font = New-Object System.Drawing.Font("Georgia", $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)

    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center

    # Slight vertical optical centering inside the envelope
    $textY = [float]($envY + ($envH * 0.07))
    $textH = [float]($envH * 0.92)
    $textRect = [System.Drawing.RectangleF]::new([float]$envX, $textY, [float]$envW, $textH)
    $textBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 179, 20, 18))
    $g.DrawString("Jr", $font, $textBrush, $textRect, $sf)

    # Downsample to exact target dimensions
    $final = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $fg = [System.Drawing.Graphics]::FromImage($final)
    $fg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $fg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $fg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $fg.Clear([System.Drawing.Color]::Transparent)
    $fg.DrawImage($hiRes, 0, 0, $Size, $Size)

    $outPath = Join-Path $outDir "icon-$Size.png"
    $final.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    Write-Output "Created $outPath ($($Size)x$($Size))"

    # Cleanup GDI resources
    $fg.Dispose()
    $final.Dispose()
    $textBrush.Dispose()
    $sf.Dispose()
    $font.Dispose()
    $creasePen.Dispose()
    $flapFill.Dispose()
    $envBrush.Dispose()
    $envPath.Dispose()
    $shadowBrush.Dispose()
    $shadowPath.Dispose()
    $innerPen.Dispose()
    $bgBrush.Dispose()
    $bgPath.Dispose()
    $g.Dispose()
    $hiRes.Dispose()
}

foreach ($sz in @(16, 32, 48, 128)) {
    Render-Icon -Size $sz
}
