using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

internal static class OutlineRecognizer
{
    private const double VerifiedDistance = 0.015;
    private sealed class Signature
    {
        public Geometry Path;
        public Rect Bounds;
        public byte[] Pixels;
        public double InkRatio;

        public static Signature Create(Geometry path, int resolution = 96)
        {
            var bounds = path.Bounds;
            if (bounds.IsEmpty || bounds.Width < 0.00001 || bounds.Height < 0.00001) return null;
            var visual = new DrawingVisual();
            using (var drawing = visual.RenderOpen())
            {
                var transform = new Matrix((resolution - 4) / bounds.Width, 0, 0,
                    (resolution - 4) / bounds.Height, 2 - bounds.Left * (resolution - 4) / bounds.Width,
                    2 - bounds.Top * (resolution - 4) / bounds.Height);
                drawing.PushTransform(new MatrixTransform(transform));
                drawing.DrawGeometry(Brushes.White, null, path);
                drawing.Pop();
            }
            var bitmap = new RenderTargetBitmap(resolution, resolution, 96, 96, PixelFormats.Pbgra32);
            bitmap.Render(visual);
            var pixels = new byte[resolution * resolution * 4];
            bitmap.CopyPixels(pixels, resolution * 4, 0);
            double ink = 0;
            for (int i = 3; i < pixels.Length; i += 4) ink += pixels[i];
            return new Signature { Path = path, Bounds = bounds, Pixels = pixels,
                InkRatio = ink / (255 * (resolution - 4.0) * (resolution - 4.0)) };
        }

        public double Distance(Signature other)
        {
            double aspect = Math.Abs(Math.Log((Bounds.Width / Bounds.Height) / (other.Bounds.Width / other.Bounds.Height)));
            if (aspect > 0.03 || Pixels.Length != other.Pixels.Length) return 1;
            double difference = 0, union = 0;
            for (int i = 3; i < Pixels.Length; i += 4)
            {
                difference += Math.Abs(Pixels[i] - other.Pixels[i]);
                union += Math.Max(Pixels[i], other.Pixels[i]);
            }
            return difference / Math.Max(1, union) + aspect;
        }
    }

    private sealed class Glyph
    {
        public string Text;
        public ushort Index;
        public Geometry Path;
        public Signature Signature;
    }

    private sealed class Candidate
    {
        public string Text;
        public Face Face;
        public Geometry Path;
        public List<Geometry> GlyphPaths;
        public double Size;
        public Point Origin;
        public double Distance;
        public bool LayoutVerified;
    }

    private sealed class TextLayout
    {
        public Geometry Path;
        public List<Geometry> GlyphPaths;
    }

    private sealed class SearchBudget
    {
        private readonly Stopwatch timer = Stopwatch.StartNew();
        public bool Complete = true;
        public bool Available
        {
            get
            {
                if (timer.Elapsed.TotalSeconds < 20) return true;
                Complete = false;
                return false;
            }
        }
    }

    private sealed class Spelling
    {
        public string Text = "";
        public List<Glyph> Glyphs = new List<Glyph>();
        public double Distance;
    }

    public static Dictionary<string, object> Reply(JsonElement request, IReadOnlyDictionary<string, Face> catalog)
    {
        var payload = request.TryGetProperty("payload", out var nested) ? nested : request;
        if (payload.ValueKind != JsonValueKind.Object) return Failure("invalid-outline", "请选择完整、闭合的文字轮廓。");
        var shapes = Parse(payload);
        if (shapes == null) return Failure("invalid-outline", "请选择完整、闭合的文字轮廓。");
        var combined = Combine(shapes);
        var input = Signature.Create(combined);
        if (input == null) return Failure("invalid-outline", "轮廓为空。");
        var hint = payload.TryGetProperty("hint", out var hintValue) && hintValue.ValueKind == JsonValueKind.String
            ? hintValue.GetString().Trim() : "";
        if (hint.EnumerateRunes().Count() > 128 || hint.Any(c => c == '\n' || c == '\r'))
            return Failure("unsupported-layout", "一次仅识别一行、最多 128 个字符。");
        var requested = payload.TryGetProperty("fonts", out var fonts) && fonts.ValueKind == JsonValueKind.Array
            ? fonts.EnumerateArray().Where(value => value.ValueKind == JsonValueKind.String).Select(value => value.GetString()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray()
            : catalog.Keys.ToArray();
        if (requested.Length == 0 || requested.Length > 20000) return Failure("no-fonts", "没有可供匹配的本机字体。");
        var faces = requested.Where(catalog.ContainsKey).Select(id => catalog[id]).ToArray();
        if (faces.Length == 0) return Failure("font-unavailable", "指定字款在本机不可用。");
        var components = Components(combined);
        // Affinity keeps overlapping letters in separate curve nodes after outlining.
        var leaves = shapes.OrderBy(shape => shape.Bounds.Left).ToList();
        var parts = leaves.Count > 1 || components.Count <= 1 ? leaves : components;
        if (parts.Count > 128) return Failure("unsupported-layout", "一次仅识别一行、最多 128 个字形。");
        var targets = parts.Select(path => Signature.Create(path)).ToArray();
        if (targets.Any(target => target == null)) return Failure("invalid-outline", "文字轮廓包含空字形。");
        var fineInput = Signature.Create(combined, 384);
        var fineTargets = parts.Select(path => Signature.Create(path, 384)).ToArray();
        var candidates = new List<Candidate>();
        var proposed = new HashSet<string>(StringComparer.Ordinal);
        var budget = new SearchBudget();
        if (hint.Length > 0)
        {
            proposed.Add(hint);
            foreach (var face in faces) AddTextCandidates(hint, face, input, targets, candidates);
            candidates = Refine(candidates, fineInput, fineTargets);
        }
        else
        {
            foreach (var face in faces)
            {
                if (!budget.Available) break;
                InferText(face, targets, input, candidates, proposed, false, budget);
            }
            candidates = Refine(candidates, fineInput, fineTargets);
            if (!candidates.Any(candidate => candidate.Distance <= VerifiedDistance && candidate.LayoutVerified))
            {
                var extended = new List<Candidate>();
                foreach (var face in faces)
                {
                    if (!budget.Available) break;
                    InferText(face, targets, input, extended, proposed, true, budget);
                }
                candidates.AddRange(Refine(extended, fineInput, fineTargets));
            }
        }
        if (candidates.Count == 0)
        {
            var failure = budget.Complete ? Failure("outline-mismatch", "轮廓未能与本机字体及默认字距匹配，可输入原文继续核对。")
                : Failure("search-incomplete", "字库匹配尚未完成，请输入原文以缩小搜索范围。");
            failure["proposalSource"] = hint.Length > 0 ? "hint" : "glyphs";
            failure["proposedTexts"] = proposed.Take(8).ToArray();
            return failure;
        }
        candidates = candidates.OrderBy(candidate => !candidate.LayoutVerified || candidate.Distance > VerifiedDistance)
            .ThenBy(candidate => candidate.Distance).ThenBy(candidate => candidate.Face.Id, StringComparer.Ordinal)
            .ThenBy(candidate => candidate.Text, StringComparer.Ordinal)
            .GroupBy(candidate => (candidate.Text, candidate.Face.Id)).Select(group => group.First()).ToList();
        var best = candidates[0];
        var verified = best.Distance <= VerifiedDistance;
        var alternatives = candidates.Skip(1).Where(candidate => candidate.LayoutVerified == best.LayoutVerified
            && candidate.Distance <= Math.Min(VerifiedDistance, best.Distance + 0.01)).ToArray();
        bool textAmbiguous = verified && alternatives.Any(candidate => candidate.Text != best.Text);
        bool fontAmbiguous = verified && alternatives.Any(candidate => candidate.Face.Id != best.Face.Id);
        var result = Summary(best);
        result["recognized"] = verified && best.LayoutVerified && !textAmbiguous && !fontAmbiguous && budget.Complete;
        result["fontAmbiguous"] = fontAmbiguous;
        result["textAmbiguous"] = textAmbiguous;
        result["reason"] = !budget.Complete ? "search-incomplete" : !verified ? "outline-mismatch" : textAmbiguous ? "ambiguous-text" : fontAmbiguous ? "ambiguous-font" : !best.LayoutVerified ? "layout-mismatch" : "verified-outline";
        result["message"] = !budget.Complete ? "已有轮廓匹配候选，字库搜索尚未完成，请确认字款。" : !verified ? "候选文字与原曲线的轮廓差异过大。" : textAmbiguous ? "多个文字候选具有相同轮廓，请确认原文。" : fontAmbiguous ? "多个本机字款的轮廓相同，请选择字款。" : !best.LayoutVerified ? "字形匹配，原字距需要手动确认。" : "已用本机字体轮廓及整行排版验证。";
        result["candidates"] = candidates.Take(8).Select(Summary).ToArray();
        result["proposalSource"] = hint.Length > 0 ? "hint" : "glyphs";
        result["proposedTexts"] = new[] { best.Text }.Concat(proposed).Distinct().Take(8).ToArray();
        result["bounds"] = new Dictionary<string, object> { ["x"] = input.Bounds.X, ["y"] = input.Bounds.Y, ["width"] = input.Bounds.Width, ["height"] = input.Bounds.Height };
        return result;
    }

    private static List<Candidate> Refine(List<Candidate> candidates, Signature input, Signature[] targets)
    {
        var retained = candidates.OrderBy(candidate => !candidate.LayoutVerified || candidate.Distance > VerifiedDistance)
            .ThenBy(candidate => candidate.Distance).ThenBy(candidate => candidate.Face.Id, StringComparer.Ordinal)
            .ThenBy(candidate => candidate.Text, StringComparer.Ordinal).Take(160).ToList();
        foreach (var candidate in retained) Verify(candidate, input, targets, 384);
        return retained;
    }

    private static Dictionary<string, object> Failure(string reason, string message) => new Dictionary<string, object>
    {
        ["recognized"] = false, ["reason"] = reason, ["message"] = message,
        ["candidates"] = Array.Empty<object>()
    };

    private static Dictionary<string, object> Summary(Candidate candidate) => new Dictionary<string, object>
    {
        ["text"] = candidate.Text, ["font"] = candidate.Face.Id, ["size"] = candidate.Size,
        ["origin"] = new Dictionary<string, object> { ["x"] = candidate.Origin.X, ["y"] = candidate.Origin.Y },
        ["baseline"] = candidate.Origin.Y, ["distance"] = candidate.Distance,
        ["confidence"] = Math.Max(0, 1 - candidate.Distance), ["outlineVerified"] = candidate.Distance <= VerifiedDistance,
        ["layoutVerified"] = candidate.LayoutVerified, ["verification"] = candidate.LayoutVerified ? "line" : "glyphs"
    };

    private static List<Geometry> Parse(JsonElement payload)
    {
        if (!payload.TryGetProperty("shapes", out var shapes) || shapes.ValueKind != JsonValueKind.Array
            || shapes.GetArrayLength() == 0 || shapes.GetArrayLength() > 256) return null;
        var paths = new List<Geometry>();
        int segmentCount = 0;
        foreach (var shape in shapes.EnumerateArray())
        {
            if (shape.ValueKind != JsonValueKind.Object || !shape.TryGetProperty("curves", out var curves) || curves.ValueKind != JsonValueKind.Array || curves.GetArrayLength() == 0) return null;
            var path = new PathGeometry { FillRule = FillRule.EvenOdd };
            foreach (var curve in curves.EnumerateArray())
            {
                if (curve.ValueKind != JsonValueKind.Object) return null;
                if (curve.TryGetProperty("closed", out var closed) && closed.ValueKind == JsonValueKind.False) return null;
                if (!curve.TryGetProperty("start", out var start) || !PointValue(start, out var startPoint)) return null;
                if (!curve.TryGetProperty("segments", out var segments) || segments.ValueKind != JsonValueKind.Array || segments.GetArrayLength() == 0) return null;
                var figure = new PathFigure { StartPoint = startPoint, IsClosed = true, IsFilled = true };
                foreach (var segment in segments.EnumerateArray())
                {
                    if (++segmentCount > 100000 || segment.ValueKind != JsonValueKind.Array) return null;
                    var values = segment.EnumerateArray().ToArray();
                    if (values.Any(value => value.ValueKind != JsonValueKind.Number || !value.TryGetDouble(out var number) || !double.IsFinite(number) || Math.Abs(number) >= 1e9)) return null;
                    if (values.Length == 2) figure.Segments.Add(new LineSegment(new Point(values[0].GetDouble(), values[1].GetDouble()), true));
                    else if (values.Length == 6) figure.Segments.Add(new BezierSegment(new Point(values[0].GetDouble(), values[1].GetDouble()), new Point(values[2].GetDouble(), values[3].GetDouble()), new Point(values[4].GetDouble(), values[5].GetDouble()), true));
                    else return null;
                }
                path.Figures.Add(figure);
            }
            paths.Add(path);
        }
        return paths;
    }

    private static bool PointValue(JsonElement value, out Point point)
    {
        point = new Point();
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() != 2) return false;
        var values = value.EnumerateArray().ToArray();
        if (values.Any(item => item.ValueKind != JsonValueKind.Number || !item.TryGetDouble(out var number) || !double.IsFinite(number) || Math.Abs(number) >= 1e9)) return false;
        point = new Point(values[0].GetDouble(), values[1].GetDouble());
        return true;
    }

    private static Geometry Combine(IEnumerable<Geometry> paths)
    {
        var group = new GeometryGroup { FillRule = FillRule.EvenOdd };
        foreach (var path in paths) group.Children.Add(path);
        return group;
    }

    private static List<Geometry> Components(Geometry path)
    {
        var contours = PathGeometry.CreateFromGeometry(path).Figures.Select(figure =>
        {
            var contour = new PathGeometry { FillRule = FillRule.EvenOdd };
            contour.Figures.Add(figure.Clone());
            return (Geometry)contour;
        }).Where(contour => contour.Bounds.Width > 0.00001 && contour.Bounds.Height > 0.00001)
            .OrderBy(contour => contour.Bounds.Left).ToList();
        var groups = new List<Geometry>();
        foreach (var contour in contours)
        {
            if (groups.Count > 0 && contour.Bounds.Left < groups[groups.Count - 1].Bounds.Right - 0.00001)
                groups[groups.Count - 1] = Combine(new[] { groups[groups.Count - 1], contour });
            else groups.Add(contour);
        }
        return groups;
    }

    private static bool BasicCharacter(int codePoint) => (codePoint >= 33 && codePoint <= 0x24F)
        || (codePoint >= 0x2000 && codePoint <= 0x206F);

    private static void InferText(Face face, Signature[] targets, Signature input, List<Candidate> candidates, HashSet<string> proposed, bool extended, SearchBudget budget)
    {
        if (targets.Length == 0) return;
        var options = new List<Glyph>[targets.Length];
        for (int i = 0; i < options.Length; i++) options[i] = new List<Glyph>();
        // Match the tallest glyph first to eliminate unrelated fonts before scanning every letter.
        int anchor = Array.IndexOf(targets, targets.OrderByDescending(target => target.Bounds.Height).First());
        var entries = face.CharToGlyph.Where(pair => pair.Value != 0 && pair.Key >= 33 && Rune.IsValid(pair.Key)
            && !Rune.IsWhiteSpace(new Rune(pair.Key)) && !Rune.IsControl(new Rune(pair.Key))
            && (extended || BasicCharacter(pair.Key)))
            .GroupBy(pair => (pair.Value, Text: char.ConvertFromUtf32(pair.Key).Normalize(NormalizationForm.FormKC)))
            .Select(group => group.First()).ToArray();
        var glyphs = new Dictionary<int, Glyph>();
        var advances = face.Glyph.AdvanceWidths;
        var heights = face.Glyph.AdvanceHeights;
        var leftBearings = face.Glyph.LeftSideBearings;
        var rightBearings = face.Glyph.RightSideBearings;
        var topBearings = face.Glyph.TopSideBearings;
        var bottomBearings = face.Glyph.BottomSideBearings;
        Glyph Load(KeyValuePair<int, int> entry)
        {
            if (glyphs.TryGetValue(entry.Value, out var existing))
                return new Glyph { Text = char.ConvertFromUtf32(entry.Key).Normalize(NormalizationForm.FormKC), Index = existing.Index, Path = existing.Path, Signature = existing.Signature };
            try
            {
                var path = face.Glyph.GetGlyphOutline((ushort)entry.Value, 100, 100);
                if (path.Bounds.IsEmpty || path.Bounds.Width < 0.00001 || path.Bounds.Height < 0.00001) return null;
                var glyph = new Glyph { Text = char.ConvertFromUtf32(entry.Key).Normalize(NormalizationForm.FormKC), Index = (ushort)entry.Value, Path = path };
                return glyph;
            }
            catch { return null; }
        }
        bool Match(Glyph glyph, Signature target)
        {
            var box = glyph.Path.Bounds;
            double aspect = Math.Abs(Math.Log((target.Bounds.Width / target.Bounds.Height) / (box.Width / box.Height)));
            if (aspect > 0.03) return false;
            double area = glyph.Path.GetArea(0.01, ToleranceType.Absolute) / (box.Width * box.Height);
            if (Math.Abs(area - target.InkRatio) > 0.025) return false;
            glyph.Signature ??= Signature.Create(glyph.Path);
            if (glyph.Signature == null || target.Distance(glyph.Signature) > 0.03) return false;
            glyphs[glyph.Index] = glyph;
            return true;
        }
        bool MetricsMatch(KeyValuePair<int, int> entry, Signature target, double[] scales)
        {
            ushort index = (ushort)entry.Value;
            double width = advances[index] - leftBearings[index] - rightBearings[index];
            double height = heights[index] - topBearings[index] - bottomBearings[index];
            if (width <= 0 || height <= 0) return false;
            if (Math.Abs(Math.Log((target.Bounds.Width / target.Bounds.Height) / (width / height))) > 0.08) return false;
            return scales == null || scales.Any(value => Math.Abs(target.Bounds.Height / (height * 100) / value - 1) < 0.05);
        }
        foreach (var entry in entries)
        {
            if (!budget.Available) return;
            if (!MetricsMatch(entry, targets[anchor], null)) continue;
            var glyph = Load(entry);
            if (glyph != null && Match(glyph, targets[anchor])) options[anchor].Add(glyph);
        }
        if (options[anchor].Count == 0) return;
        var scales = options[anchor].Select(glyph => targets[anchor].Bounds.Height / glyph.Path.Bounds.Height).ToArray();
        for (int i = 0; i < targets.Length; i++)
        {
            if (i == anchor) continue;
            foreach (var entry in entries)
            {
                if (!budget.Available) return;
                if (!MetricsMatch(entry, targets[i], scales)) continue;
                var glyph = Load(entry);
                if (glyph == null) continue;
                double scale = targets[i].Bounds.Height / glyph.Path.Bounds.Height;
                if (!scales.Any(value => Math.Abs(scale / value - 1) < 0.025)) continue;
                if (Match(glyph, targets[i])) options[i].Add(glyph);
            }
            if (options[i].Count == 0) return;
        }
        var spellings = new List<Spelling> { new Spelling() };
        for (int index = 0; index < targets.Length; index++)
        {
            var next = new List<Spelling>();
            foreach (var spelling in spellings)
            foreach (var glyph in options[index].OrderBy(glyph => targets[index].Distance(glyph.Signature)).Take(8))
            {
                var scale = targets[index].Bounds.Height / glyph.Path.Bounds.Height;
                if (index > 0)
                {
                    var firstScale = targets[0].Bounds.Height / spelling.Glyphs[0].Path.Bounds.Height;
                    var baseline = targets[index].Bounds.Top - glyph.Path.Bounds.Top * firstScale;
                    var firstBaseline = targets[0].Bounds.Top - spelling.Glyphs[0].Path.Bounds.Top * firstScale;
                    if (Math.Abs(scale / firstScale - 1) > 0.015 || Math.Abs(baseline - firstBaseline) / (firstScale * 100) > 0.012) continue;
                    scale = firstScale;
                }
                var spaces = SpaceCounts(spelling, glyph, index, targets, face, scale);
                foreach (int count in spaces)
                {
                    var updated = new Spelling { Text = spelling.Text + new string(' ', count) + glyph.Text,
                        Glyphs = new List<Glyph>(spelling.Glyphs) { glyph }, Distance = spelling.Distance + targets[index].Distance(glyph.Signature) };
                    next.Add(updated);
                }
            }
            spellings = next.OrderBy(spelling => spelling.Distance).ThenBy(spelling => spelling.Text, StringComparer.Ordinal).Take(64).ToList();
            if (spellings.Count == 0) return;
        }
        foreach (var spelling in spellings)
        {
            proposed.Add(spelling.Text);
            AddTextCandidates(spelling.Text, face, input, targets, candidates);
        }
    }

    private static IEnumerable<int> SpaceCounts(Spelling spelling, Glyph next, int index, Signature[] targets, Face face, double scale)
    {
        if (index == 0) return new[] { 0 };
        var previous = spelling.Glyphs[spelling.Glyphs.Count - 1];
        double origin = targets[index - 1].Bounds.Left - previous.Path.Bounds.Left * scale;
        double nextOrigin = targets[index].Bounds.Left - next.Path.Bounds.Left * scale;
        double expected = face.Glyph.AdvanceWidths[previous.Index] * 100;
        double space = face.CharToGlyph.TryGetValue(32, out var spaceGlyph) ? face.Glyph.AdvanceWidths[(ushort)spaceGlyph] * 100 : 0;
        var counts = new List<int>();
        for (int count = 0; count <= (space > 0 ? 8 : 0); count++)
            if (Math.Abs((nextOrigin - origin) / scale - expected - count * space) <= 15) counts.Add(count);
        return counts;
    }

    private static void AddTextCandidates(string text, Face face, Signature input, Signature[] targets, List<Candidate> candidates)
    {
        if (text.EnumerateRunes().Any(rune => !face.CharToGlyph.TryGetValue(rune.Value, out var glyph) || glyph == 0)) return;
        foreach (var layout in TextPaths(text, face))
        {
            var candidate = new Candidate { Text = text, Face = face, Path = layout.Path, GlyphPaths = layout.GlyphPaths };
            Verify(candidate, input, targets, 96);
            if (candidate.Distance < 0.12) candidates.Add(candidate);
        }
    }

    private static IEnumerable<TextLayout> TextPaths(string text, Face face)
    {
        var layouts = new List<TextLayout>();
        try
        {
            var formatted = new FormattedText(text, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, face.Typeface, 100, Brushes.White, 1);
            var drawing = new DrawingGroup();
            using (var context = drawing.Open()) context.DrawText(formatted, new Point(0, -formatted.Baseline));
            var formattedPaths = new List<Geometry>();
            bool exactFace = true;
            void Collect(Drawing item)
            {
                if (item is DrawingGroup group)
                {
                    if (group.Transform != null && !group.Transform.Value.IsIdentity) { exactFace = false; return; }
                    foreach (var child in group.Children) Collect(child);
                }
                else if (item is GlyphRunDrawing glyphDrawing)
                {
                    var run = glyphDrawing.GlyphRun;
                    if ((run.BidiLevel & 1) != 0 || !run.GlyphTypeface.Equals(face.Glyph)) { exactFace = false; return; }
                    double advance = 0;
                    for (int i = 0; i < run.GlyphIndices.Count; i++)
                    {
                        var path = run.GlyphTypeface.GetGlyphOutline(run.GlyphIndices[i], run.FontRenderingEmSize, run.FontRenderingEmSize).Clone();
                        var offset = run.GlyphOffsets != null && run.GlyphOffsets.Count > i ? run.GlyphOffsets[i] : new Point();
                        path.Transform = new TranslateTransform(run.BaselineOrigin.X + advance + offset.X, run.BaselineOrigin.Y - offset.Y);
                        if (!path.Bounds.IsEmpty && path.Bounds.Width > 0.00001 && path.Bounds.Height > 0.00001) formattedPaths.Add(path);
                        advance += run.AdvanceWidths[i];
                    }
                }
            }
            Collect(drawing);
            if (exactFace && formattedPaths.Count > 0)
                layouts.Add(new TextLayout { Path = Combine(formattedPaths), GlyphPaths = formattedPaths.OrderBy(path => path.Bounds.Left).ToList() });
        }
        catch { }
        var paths = new List<Geometry>();
        double x = 0;
        foreach (var rune in text.EnumerateRunes())
        {
            var glyph = (ushort)face.CharToGlyph[rune.Value];
            var path = face.Glyph.GetGlyphOutline(glyph, 100, 100).Clone();
            path.Transform = new TranslateTransform(x, 0);
            if (!path.Bounds.IsEmpty && path.Bounds.Width > 0.00001 && path.Bounds.Height > 0.00001) paths.Add(path);
            x += face.Glyph.AdvanceWidths[glyph] * 100;
        }
        layouts.Add(new TextLayout { Path = Combine(paths), GlyphPaths = paths.OrderBy(path => path.Bounds.Left).ToList() });
        return layouts;
    }

    private static void Verify(Candidate candidate, Signature input, Signature[] targets, int resolution)
    {
        var bounds = candidate.Path.Bounds;
        if (bounds.IsEmpty || bounds.Width <= 0 || bounds.Height <= 0
            || Math.Abs(Math.Log((input.Bounds.Width / input.Bounds.Height) / (bounds.Width / bounds.Height))) > 0.03)
        {
            candidate.Distance = 1;
            candidate.LayoutVerified = false;
            return;
        }
        var signature = Signature.Create(candidate.Path, resolution);
        if (signature == null) { candidate.Distance = 1; return; }
        double scale = input.Bounds.Height / signature.Bounds.Height;
        candidate.Size = scale * 100;
        candidate.Origin = new Point(input.Bounds.Left - signature.Bounds.Left * scale, input.Bounds.Top - signature.Bounds.Top * scale);
        candidate.Distance = input.Distance(signature);
        candidate.LayoutVerified = true;
        var paths = candidate.GlyphPaths.Count == targets.Length ? candidate.GlyphPaths : Components(candidate.Path);
        var parts = paths.Select(path => Signature.Create(path, resolution)).ToArray();
        if (parts.Length != targets.Length)
        {
            // A whole-line check still covers touching letters, but every supplied leaf must verify.
            candidate.Distance = Math.Max(candidate.Distance, 0.04);
            return;
        }
        double perGlyph = 0;
        double positionError = 0;
        for (int i = 0; i < parts.Length; i++)
        {
            double sizeError = Math.Abs((targets[i].Bounds.Height / parts[i].Bounds.Height) / scale - 1);
            double baseError = Math.Abs(targets[i].Bounds.Top - parts[i].Bounds.Top * scale - candidate.Origin.Y) / candidate.Size;
            double xError = Math.Abs(targets[i].Bounds.Left - parts[i].Bounds.Left * scale - candidate.Origin.X) / candidate.Size;
            perGlyph = Math.Max(perGlyph, targets[i].Distance(parts[i]) + sizeError + baseError);
            positionError = Math.Max(positionError, xError);
        }
        candidate.Distance = Math.Max(candidate.Distance, perGlyph);
        candidate.LayoutVerified = positionError <= 0.012;
    }
}
