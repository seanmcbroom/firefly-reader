// The lookup popup, part 2: Jitendex's structured entries, drawn like the page draws them (src/web/text/entry.ts): sense groups
// with their chips, numbered senses with their own chips, boxes for explanations, notes, origin, cross-references (clickable)
// and example sentences, the forms table, and the headword's tags. Keep the two in step. Not drawn here: furigana on example
// sentences and pictures (GDI+ cannot decode Jitendex's AVIF).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Text;

partial class PopupWindow
{
    /// <summary>Something clickable, in content coordinates: an add-to-Anki button, a cross-reference, or the back row.</summary>
    class Hit
    {
        public RectangleF R;
        public int Kind, Entry;
        public string Term, Reading;

        public bool Same(Hit o)
        {
            return o != null && o.Kind == Kind && o.Entry == Entry && o.R == R && o.Term == Term;
        }
    }

    const int HitAdd = 0, HitRef = 1, HitBack = 2;

    /// <summary>A piece of a flowed paragraph: text in one style, a chip (Fill set), a keyword under the highlighter, or a link.</summary>
    class Run
    {
        public string Text;
        public Font Font;
        public Color Color;
        public Color Fill = Color.Empty;
        public bool Mark, Link;
        public string Term, Reading;

        public Run(string text, Font font, Color color) { Text = text; Font = font; Color = color; }
    }

    /// <summary>Raised when a cross-reference is clicked, with its term and reading ("" when the dictionary gives none).</summary>
    public Action<string, string> OnRef;
    /// <summary>Raised when the back row is clicked.</summary>
    public Action OnBack;
    /// <summary>When set, a "← word" row at the top goes back to that word's entries.</summary>
    public string BackTo;

    // Text widths, measured once per popup: the content is laid out again on every scroll and hover change.
    readonly Dictionary<Font, Dictionary<string, float>> widths = new Dictionary<Font, Dictionary<string, float>>();
    readonly StringFormat sfMeasure = new StringFormat(StringFormat.GenericTypographic)
    {
        FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip | StringFormatFlags.MeasureTrailingSpaces
    };

    float TextW(Graphics g, string s, Font f)
    {
        Dictionary<string, float> byText;
        if (!widths.TryGetValue(f, out byText)) { byText = new Dictionary<string, float>(); widths[f] = byText; }
        float w;
        if (!byText.TryGetValue(s, out w)) { w = g.MeasureString(s, f, 100000, sfMeasure).Width; byText[s] = w; }
        return w;
    }

    /// <summary>Sense numbers as Jitendex writes them: ① to ⑳, then (21), (22)…</summary>
    static string SenseNumber(int n)
    {
        return n >= 1 && n <= 20 ? ((char)(0x245f + n)).ToString() : "(" + n + ")";
    }

    // Closing punctuation stays on the line of the character before it.
    const string NoLineStart = "、。，．・：；？！ー）」』】〕〉》ぁぃぅぇぉっゃゅょァィゥェォッャュョ";

    static bool Wide(char c) { return c >= 0x2E80; }

    /// <summary>Where a line may break: after a space, and between Japanese characters (not before closing punctuation).</summary>
    static List<string> Tokens(string s)
    {
        var list = new List<string>();
        var sb = new StringBuilder();
        for (int i = 0; i < s.Length; i++)
        {
            char c = s[i];
            if (c == '\n') { if (sb.Length > 0) { list.Add(sb.ToString()); sb.Length = 0; } list.Add("\n"); continue; }
            if (c == ' ') { sb.Append(c); list.Add(sb.ToString()); sb.Length = 0; continue; }
            if (Wide(c) || char.IsHighSurrogate(c))
            {
                string ch = char.IsHighSurrogate(c) && i + 1 < s.Length ? s.Substring(i++, 2) : c.ToString();
                if (NoLineStart.IndexOf(c) >= 0 && (sb.Length > 0 || list.Count > 0))
                {
                    if (sb.Length > 0) sb.Append(ch); else list[list.Count - 1] += ch;
                    continue;
                }
                if (sb.Length > 0) { list.Add(sb.ToString()); sb.Length = 0; }
                sb.Append(ch);
                // a wide character is a token of its own, unless closing punctuation follows (handled above on the next round)
                list.Add(sb.ToString()); sb.Length = 0;
                continue;
            }
            sb.Append(c);
        }
        if (sb.Length > 0) list.Add(sb.ToString());
        return list;
    }

    Run Chip(string label, Color fill, Color text)
    {
        return new Run(label, fTag, text) { Fill = fill };
    }

    Run Chip(Dictionary<string, object> tag)
    {
        return Chip(Dict.Str(tag, "label"), Palette.TagColor(Dict.Str(tag, "kind")), Palette.OnTag);
    }

    /// <summary>
    /// Lay `runs` out as a paragraph between `left` and `right`, its first line starting at `x`, `lineH` per line. Draws when
    /// asked and registers the links it places as hits. Returns the y below its last line.
    /// </summary>
    float Flow(Graphics g, List<Run> runs, float left, float right, float x, float y, float lineH, bool draw)
    {
        float cx = x, cy = y, baseline = Baseline(runs, lineH);
        var seg = new StringBuilder(); // the part of the current run on the current line, drawn as one string
        foreach (var run in runs)
        {
            if (run.Fill != Color.Empty)
            {
                float w = TextW(g, run.Text, run.Font) + 10 * u;
                if (cx > left && cx + w > right) { cx = left; cy += lineH; }
                if (draw)
                {
                    float top = cy + (lineH - 16 * u) / 2;
                    Gfx.FillRounded(g, run.Fill, new RectangleF(cx, top, w, 16 * u), 2 * u);
                    using (var b = new SolidBrush(run.Color)) g.DrawString(run.Text, run.Font, b, cx + 5 * u, top + 1 * u, sfLine);
                }
                cx += w + 6 * u;
                continue;
            }
            float segX = cx;
            foreach (string tok in Tokens(run.Text))
            {
                bool newline = tok == "\n";
                string shown = tok.TrimEnd(' ');
                float ws = shown.Length > 0 ? TextW(g, shown, run.Font) : 0;
                if (newline || (cx > left && cx + ws > right))
                {
                    Segment(g, run, seg, segX, cy, baseline, lineH, draw);
                    cx = segX = left; cy += lineH;
                    if (shown.Length == 0) continue;
                }
                seg.Append(tok);
                cx += TextW(g, tok, run.Font);
            }
            Segment(g, run, seg, segX, cy, baseline, lineH, draw);
        }
        return cy + lineH;
    }

    /// <summary>
    /// Draw one run's text on one line at x, as a single string so GDI+ spaces its glyphs itself (drawn word by word, grid
    /// fitting makes words wider than measured and eats the spaces between them); its highlighter band, its underline and hit.
    /// </summary>
    void Segment(Graphics g, Run run, StringBuilder seg, float x, float cy, float baseline, float lineH, bool draw)
    {
        string text = seg.ToString().TrimEnd(' ');
        seg.Length = 0;
        if (text.Length == 0) return;
        float w = TextW(g, text, run.Font);
        if (draw)
        {
            if (run.Mark) using (var hl = new SolidBrush(pal.HlSoft)) g.FillRectangle(hl, x, cy + lineH * 0.58f, w, lineH * 0.34f);
            using (var b = new SolidBrush(run.Color)) g.DrawString(text, run.Font, b, x, cy + baseline - Ascent(run.Font), sfLine);
            if (run.Link)
            {
                bool hot = hover != null && hover.Kind == HitRef && hover.Term == run.Term;
                float uy = cy + baseline + 2.5f * u;
                using (var pen = new Pen(run.Color, (hot ? 2 : 1) * Math.Max(1, u))) g.DrawLine(pen, x, uy, x + w, uy);
            }
        }
        if (run.Link) hits.Add(new Hit { R = new RectangleF(x, cy, w, lineH), Kind = HitRef, Entry = -1, Term = run.Term, Reading = run.Reading });
    }

    /// <summary>How far below a font's line top (as DrawString places it) its baseline is.</summary>
    static float Ascent(Font f)
    {
        var ff = f.FontFamily;
        return f.Size * ff.GetCellAscent(f.Style) / ff.GetEmHeight(f.Style);
    }

    static float Descent(Font f)
    {
        var ff = f.FontFamily;
        return f.Size * ff.GetCellDescent(f.Style) / ff.GetEmHeight(f.Style);
    }

    /// <summary>Where the shared baseline of a line of these runs sits below its top: the largest font's, centred in `lineH`.</summary>
    static float Baseline(List<Run> runs, float lineH)
    {
        Font main = null;
        foreach (var r in runs) if (r.Fill == Color.Empty && (main == null || r.Font.Size > main.Size)) main = r.Font;
        return main == null ? lineH * 0.75f : Baseline(main, lineH);
    }

    static float Baseline(Font f, float lineH)
    {
        float asc = Ascent(f), desc = Descent(f);
        return (lineH - asc - desc) / 2 + asc;
    }

    /// <summary>A box under a sense: a coloured rule down its left side and the flowed runs beside it. Returns the y below it.</summary>
    float Box(Graphics g, List<Run> runs, Color rule, float left, float right, float y, float lineH, bool draw)
    {
        float top = y + 2 * u;
        float bottom = Flow(g, runs, left + 9 * u, right, left + 9 * u, top, lineH, draw);
        if (draw) using (var b = new SolidBrush(rule)) g.FillRectangle(b, left, top + 1 * u, 2 * u, bottom - top - 2 * u);
        return bottom + 2 * u;
    }

    /// <summary>A Jitendex entry's senses (and its forms). Returns the y below them.</summary>
    float PaintRichSenses(Graphics g, object[] senses, Dictionary<string, object> forms, float y, float pad, float inner, bool draw)
    {
        float right = pad + inner, tx = pad + 24 * u, lineH = fBody.GetHeight(g) + 1 * u, small = fSmall.GetHeight(g) + 3 * u;
        int n = 0;
        using (var muted = new SolidBrush(pal.Muted))
        {
            foreach (object so in senses)
            {
                var s = so as Dictionary<string, object>;
                if (s == null) continue;
                n++;
                // A group of senses opens with its chips (part of speech…) and any restriction to some spellings.
                object[] group = Dict.Arr(s, "group");
                string only = Dict.Str(s, "only");
                if ((group != null && group.Length > 0) || only.Length > 0)
                {
                    var chips = new List<Run>();
                    if (group != null) foreach (object t in group) { var tag = t as Dictionary<string, object>; if (tag != null) chips.Add(Chip(tag)); }
                    if (only.Length > 0) chips.Add(new Run("〔" + only + "〕", fJpSmall, pal.Red));
                    if (n > 1) y += 5 * u;
                    y = Flow(g, chips, pad, right, pad, y, 20 * u, draw) + 1 * u;
                }
                if (draw) g.DrawString(SenseNumber(n), fNum, muted, pad, y + Baseline(fBody, lineH) - Ascent(fNum), sfLine); // on the gloss's baseline
                var line = new List<Run>();
                object[] own = Dict.Arr(s, "tags");
                if (own != null) foreach (object t in own) { var tag = t as Dictionary<string, object>; if (tag != null) line.Add(Chip(tag)); }
                line.Add(new Run(Join(Dict.Arr(s, "glosses"), "; "), fBody, pal.Ink2));
                y = Flow(g, line, tx, right, tx, y, lineH, draw) + 1 * u;
                y = PaintExtras(g, s, tx, right, y, small, draw);
            }
        }
        if (forms != null) y = PaintForms(g, forms, y, pad, inner, draw);
        return y;
    }

    /// <summary>The boxes under one sense, in Jitendex's order: explanations, notes, origin, cross-references, examples.</summary>
    float PaintExtras(Graphics g, Dictionary<string, object> s, float left, float right, float y, float small, bool draw)
    {
        foreach (var info in Dicts(s, "info"))
            y = Box(g, Label(Dict.Str(info, "label"), pal.BoxInfo, new Run(Dict.Str(info, "text"), fSmall, pal.Ink2)), pal.BoxInfo, left, right, y, small, draw);
        object[] notes = Dict.Arr(s, "notes");
        if (notes != null)
            foreach (object o in notes) y = Box(g, Label("Note", pal.BoxNote, new Run(o == null ? "" : o.ToString(), fSmall, pal.Ink2)), pal.BoxNote, left, right, y, small, draw);
        foreach (var origin in Dicts(s, "origin"))
        {
            var runs = Label("From", pal.BoxOrigin, new Run(Dict.Str(origin, "text"), fSmall, pal.Ink2));
            object wasei;
            if (origin.TryGetValue("wasei", out wasei) && wasei is bool && (bool)wasei) runs.Add(Chip("wasei", Palette.TagWasei, Palette.OnTagWasei));
            y = Box(g, runs, pal.BoxOrigin, left, right, y, small, draw);
        }
        foreach (var r in Dicts(s, "refs"))
        {
            bool antonym = Dict.Str(r, "kind") == "antonym";
            Color c = antonym ? pal.BoxAntonym : pal.BoxSee;
            string term = Dict.Str(r, "term"), reading = Dict.Str(r, "reading"), gloss = Dict.Str(r, "gloss");
            var runs = Label(antonym ? "Antonym" : "See also", c, new Run(term, fRef, c) { Link = true, Term = term, Reading = reading });
            if (reading.Length > 0 && reading != term) runs.Add(new Run(" " + reading, fJpSmall, pal.Muted));
            if (gloss.Length > 0) runs.Add(new Run("  " + gloss, fSmall, pal.Muted));
            y = Box(g, runs, c, left, right, y, Math.Max(small, fRef.GetHeight(g) + 3 * u), draw);
        }
        foreach (var ex in Dicts(s, "examples"))
        {
            // The Japanese with the looked-up word under the highlighter (no furigana here), then the English.
            var ja = new List<Run>();
            foreach (var run in Dicts(ex, "ja"))
            {
                object k;
                ja.Add(new Run(Dict.Str(run, "t"), fExample, pal.Ink) { Mark = run.TryGetValue("k", out k) && k is bool && (bool)k });
            }
            float top = y + 2 * u, x = left + 9 * u;
            float mid = Flow(g, ja, x, right, x, top, fExample.GetHeight(g) + 4 * u, draw);
            float bottom = Flow(g, new List<Run> { new Run(Dict.Str(ex, "en"), fSmall, pal.Muted) }, x, right, x, mid, small, draw);
            if (draw) using (var b = new SolidBrush(pal.Line)) g.FillRectangle(b, left, top + 1 * u, 2 * u, bottom - top - 2 * u);
            y = bottom + 2 * u;
        }
        return y;
    }

    /// <summary>A box's italic label in its colour, then its content.</summary>
    List<Run> Label(string label, Color c, Run content)
    {
        return new List<Run> { new Run(label + "  ", fSmallItalic, c), content };
    }

    /// <summary>The objects in an array field (a missing field gives none).</summary>
    static IEnumerable<Dictionary<string, object>> Dicts(Dictionary<string, object> d, string key)
    {
        object[] arr = Dict.Arr(d, key);
        if (arr == null) yield break;
        foreach (object o in arr) { var x = o as Dictionary<string, object>; if (x != null) yield return x; }
    }

    static string Join(object[] arr, string sep)
    {
        if (arr == null) return "";
        var parts = new List<string>();
        foreach (object o in arr) if (o != null) parts.Add(o.ToString());
        return string.Join(sep, parts.ToArray());
    }

    /// <summary>The mark for a spelling/reading pair in the forms table: its glyph and colour (Jitendex's).</summary>
    static bool FormMark(string mark, Palette pal, out string glyph, out Color fill, out Color text)
    {
        text = Palette.OnTag;
        switch (mark)
        {
            case "pri": glyph = "△"; fill = Palette.TagDialect; return true;
            case "irr": glyph = "×"; fill = Palette.TagKana; return true;
            case "rare": glyph = "▽"; fill = Palette.TagField; return true;
            case "out": glyph = "古"; fill = Palette.TagOld; return true;
            case "old": glyph = "旧"; fill = Palette.TagOld; return true;
            case "valid": glyph = "◇"; fill = pal.Ink; text = pal.Page; return true;
        }
        glyph = ""; fill = Color.Empty;
        return false;
    }

    /// <summary>
    /// Jitendex's forms: a list of spellings, or the table of spellings (columns) by readings (rows) with a stamp per pair. A
    /// table too wide for the card becomes one line per reading ("やなぎ  柳△ 楊◇").
    /// </summary>
    float PaintForms(Graphics g, Dictionary<string, object> f, float y, float pad, float inner, bool draw)
    {
        y += 6 * u;
        if (draw) using (var rule = new Pen(pal.Hair, 1)) g.DrawLine(rule, pad, y, pad + inner, y);
        y += 7 * u;
        float right = pad + inner, lineH = fBody.GetHeight(g) + 1 * u;
        var label = Chip("forms", Palette.TagPos, Palette.OnTag);
        object[] list = Dict.Arr(f, "list");
        if (list != null && list.Length > 0)
            return Flow(g, new List<Run> { label, new Run(Join(list, "、"), fBody, pal.Ink2) }, pad, right, pad, y, lineH, draw);
        object[] kanji = Dict.Arr(f, "kanji");
        var rows = new List<Dictionary<string, object>>(Dicts(f, "rows"));
        if (kanji == null || kanji.Length == 0 || rows.Count == 0) return y;
        y = Flow(g, new List<Run> { label }, pad, right, pad, y, 20 * u, draw) + 3 * u;

        float cellPad = 7 * u, rowH = 24 * u;
        bool hasSenses = false;
        float sensesW = 0, readW = 0;
        foreach (var r in rows)
        {
            string sn = Dict.Str(r, "senses");
            if (sn.Length > 0) { hasSenses = true; sensesW = Math.Max(sensesW, TextW(g, sn, fJpSmall)); }
            readW = Math.Max(readW, TextW(g, Dict.Str(r, "reading"), fBody));
        }
        sensesW = hasSenses ? sensesW + 2 * cellPad : 0;
        readW += 2 * cellPad;
        var colW = new float[kanji.Length];
        float total = sensesW + readW;
        for (int i = 0; i < kanji.Length; i++)
        {
            colW[i] = Math.Max(TextW(g, kanji[i] == null ? "" : kanji[i].ToString(), fHead), 18 * u) + 2 * cellPad;
            total += colW[i];
        }

        if (total > inner)
        {
            // Too wide: each reading with the spellings it goes with, each followed by its stamp.
            foreach (var r in rows)
            {
                var runs = new List<Run> { new Run(Dict.Str(r, "reading") + "  ", fBody, pal.Ink2) };
                object[] cells = Dict.Arr(r, "cells");
                for (int i = 0; cells != null && i < cells.Length && i < kanji.Length; i++)
                {
                    string glyph; Color fill, text;
                    if (!FormMark(cells[i] == null ? "" : cells[i].ToString(), pal, out glyph, out fill, out text)) continue;
                    runs.Add(new Run(kanji[i] + " ", fBody, pal.Ink));
                    runs.Add(new Run(glyph, fMark, text) { Fill = fill });
                }
                y = Flow(g, runs, pad, right, pad, y, lineH + 2 * u, draw);
            }
            return y;
        }

        if (draw)
        {
            using (var ink = new SolidBrush(pal.Ink)) using (var ink2 = new SolidBrush(pal.Ink2)) using (var muted = new SolidBrush(pal.Muted))
            using (var grid = new Pen(pal.Hair, 1))
            {
                float x0 = pad, height = rowH * (rows.Count + 1);
                // header: the spellings
                float cx = x0 + sensesW + readW;
                for (int i = 0; i < kanji.Length; i++)
                {
                    string k = kanji[i] == null ? "" : kanji[i].ToString();
                    g.DrawString(k, fHead, ink, cx + (colW[i] - TextW(g, k, fHead)) / 2, y + (rowH - fHead.GetHeight(g)) / 2, sfLine);
                    cx += colW[i];
                }
                for (int ri = 0; ri < rows.Count; ri++)
                {
                    var r = rows[ri];
                    float ry = y + rowH * (ri + 1);
                    string sn = Dict.Str(r, "senses"), reading = Dict.Str(r, "reading");
                    if (hasSenses) g.DrawString(sn, fJpSmall, muted, x0 + (sensesW - TextW(g, sn, fJpSmall)) / 2, ry + (rowH - fJpSmall.GetHeight(g)) / 2, sfLine);
                    g.DrawString(reading, fBody, ink2, x0 + sensesW + cellPad, ry + (rowH - fBody.GetHeight(g)) / 2, sfLine);
                    object[] cells = Dict.Arr(r, "cells");
                    cx = x0 + sensesW + readW;
                    for (int i = 0; i < kanji.Length; i++)
                    {
                        string glyph; Color fill, text;
                        if (cells != null && i < cells.Length && FormMark(cells[i] == null ? "" : cells[i].ToString(), pal, out glyph, out fill, out text))
                        {
                            float s = 18 * u, mx = cx + (colW[i] - s) / 2, my = ry + (rowH - s) / 2;
                            Gfx.FillRounded(g, fill, new RectangleF(mx, my, s, s), 2 * u);
                            using (var b = new SolidBrush(text)) g.DrawString(glyph, fMark, b, mx + (s - TextW(g, glyph, fMark)) / 2, my + (s - fMark.GetHeight(g)) / 2, sfLine);
                        }
                        cx += colW[i];
                    }
                }
                // the grid: a hairline round every cell
                float gx = x0, tableW = sensesW + readW;
                foreach (float w in colW) tableW += w;
                for (int ri = 0; ri <= rows.Count + 1; ri++) g.DrawLine(grid, x0, y + rowH * ri, x0 + tableW, y + rowH * ri);
                var edges = new List<float> { gx };
                if (hasSenses) edges.Add(gx + sensesW);
                edges.Add(gx + sensesW + readW);
                float ex = gx + sensesW + readW;
                foreach (float w in colW) { ex += w; edges.Add(ex); }
                foreach (float e in edges) g.DrawLine(grid, e, y, e, y + height);
            }
        }
        return y + rowH * (rows.Count + 1) + 4 * u;
    }

    // ---- the headword's line: its tags, how it was reached, how often it was looked up ----

    /// <summary>One item after the headword. Kind: 0 a tag (outlined), 1 a "★ common" tag (highlighter), 2 an italic note, 3 the count.</summary>
    class Piece
    {
        public string Text;
        public int Kind, Count;
        public float W;
    }

    List<Piece> MetaPieces(Graphics g, Dictionary<string, object> en)
    {
        var list = new List<Piece>();
        foreach (var b in Dicts(en, "badges"))
        {
            string label = Dict.Str(b, "label");
            if (label == "★") label = "★ common";
            list.Add(new Piece { Text = label, Kind = Dict.Str(b, "cat") == "popular" ? 1 : 0, W = TextW(g, label, fBadge) + 10 * u });
        }
        string how = Reasons(en);
        if (how.Length > 0) list.Add(new Piece { Text = how, Kind = 2, W = TextW(g, how, fSmallItalic) });
        object viaObj;
        var via = en.TryGetValue("via", out viaObj) ? viaObj as Dictionary<string, object> : null;
        if (via != null)
        {
            string tags = Join(Dict.Arr(via, "tags"), ", ");
            string text = "from " + Dict.Str(via, "form") + (tags.Length > 0 ? " · " + tags : "");
            list.Add(new Piece { Text = text, Kind = 2, W = TextW(g, text, fSmallItalic) });
        }
        int seen = Dict.Num(en, "seen");
        if (seen > 0) list.Add(new Piece { Kind = 3, Count = seen, W = TextW(g, "Looked up", fSmall) + 5 * u + TextW(g, seen + "×", fSmallBold) });
        return list;
    }

    float PiecesWidth(List<Piece> list)
    {
        float w = 0;
        for (int i = 0; i < list.Count; i++) w += list[i].W + (i == 0 ? 0 : Gap(list[i - 1], list[i]));
        return w;
    }

    float Gap(Piece a, Piece b) { return a.Kind <= 1 && b.Kind <= 1 ? 4 * u : 12 * u; }

    /// <summary>Draw the pieces from (x, y), wrapping to `left` below when one would pass `right`. Returns the y below them.</summary>
    float DrawPieces(Graphics g, List<Piece> list, float left, float right, float x, float y, bool draw)
    {
        float cx = x, lineH = 20 * u;
        using (var muted = new SolidBrush(pal.Muted)) using (var ink = new SolidBrush(pal.Ink)) using (var ink2 = new SolidBrush(pal.Ink2))
        {
            for (int i = 0; i < list.Count; i++)
            {
                var p = list[i];
                if (i > 0) cx += Gap(list[i - 1], p);
                if (cx > left && cx + p.W > right) { cx = left; y += lineH; }
                if (draw)
                {
                    if (p.Kind <= 1)
                    {
                        var r = new RectangleF(cx, y + 1 * u, p.W, 16 * u);
                        if (p.Kind == 1) Gfx.FillRounded(g, pal.Hl, r, 2 * u);
                        else Gfx.DrawRounded(g, pal.Line, new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1, r.Height - 1), 2 * u);
                        using (var b = new SolidBrush(p.Kind == 1 ? pal.OnHl : pal.Ink2)) g.DrawString(p.Text, fBadge, b, cx + 5 * u, y + 2 * u, sfLine);
                    }
                    else if (p.Kind == 2) g.DrawString(p.Text, fSmallItalic, muted, cx, y + 2 * u, sfLine);
                    else
                    {
                        g.DrawString("Looked up", fSmall, muted, cx, y + 2 * u, sfLine);
                        g.DrawString(p.Count + "×", fSmallBold, ink, cx + TextW(g, "Looked up", fSmall) + 5 * u, y + 1 * u, sfLine);
                    }
                }
                cx += p.W;
            }
        }
        return y + lineH;
    }
}
