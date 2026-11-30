$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore

function New-Outline($family, $weight, $text, [double]$size) {
    $face = [Windows.Media.Typeface]::new([Windows.Media.FontFamily]::new($family),
        [Windows.FontStyles]::Normal, $weight, [Windows.FontStretches]::Normal)
    $glyphs = $null
    if (-not $face.TryGetGlyphTypeface([ref]$glyphs)) { throw "Missing test face $family" }
    $x = 83.25
    $baseline = 219.5
    $shapes = foreach ($ch in $text.ToCharArray()) {
        $id = $glyphs.CharacterToGlyphMap[[int]$ch]
        $path = $glyphs.GetGlyphOutline($id, $size, $size)
        $flat = $path.GetFlattenedPathGeometry($size / 4000, [Windows.Media.ToleranceType]::Absolute)
        $transform = $flat.Transform
        if ($null -eq $transform) { $transform = [Windows.Media.Transform]::Identity }
        $curves = foreach ($figure in $flat.Figures) {
            $segments = [Collections.Generic.List[object]]::new()
            foreach ($segment in $figure.Segments) {
                if ($segment -is [Windows.Media.PolyLineSegment]) { $points = $segment.Points }
                elseif ($segment -is [Windows.Media.LineSegment]) { $points = @($segment.Point) }
                else { throw "Unexpected flattened segment $segment" }
                foreach ($p in $points) {
                    $point = $transform.Transform($p)
                    $segments.Add(@(($point.X + $x), ($point.Y + $baseline)))
                }
            }
            if ($segments.Count) {
                $start = $transform.Transform($figure.StartPoint)
                @{ start = @(($start.X + $x), ($start.Y + $baseline)); segments = $segments; closed = $figure.IsClosed }
            }
        }
        if ($curves) { @{ curves = @($curves) } }
        $x += $size * $glyphs.AdvanceWidths[$id]
    }
    @{ text = $text; size = $size; origin = @{x = 83.25; y = $baseline}; shapes = @($shapes) }
}

$samples = @(
    New-Outline 'Arial' ([Windows.FontWeights]::Normal) 'Metro 58' 37.5
    New-Outline 'Georgia' ([Windows.FontWeights]::Normal) 'North Studio' 40
    New-Outline 'Courier New' ([Windows.FontWeights]::Bold) 'Code 907' 52
    New-Outline 'Microsoft YaHei' ([Windows.FontWeights]::Normal) ([string][char]0x6625 + [char]0x5c71) 44
)
ConvertTo-Json -Depth 12 -Compress -InputObject $samples
