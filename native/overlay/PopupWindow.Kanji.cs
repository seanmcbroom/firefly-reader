// A kanji from a kanji dictionary (KANJIDIC), and the headword's kanji that open it. The page popup draws the same
// (src/shared/kanji.ts, its linkKanji for the headword); keep the two in step.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;

partial class PopupWindow
{
    /// <summary>A kanji dictionary is loaded: the headword's kanji are links to their kanji view.</summary>
    public bool KanjiLinks;
    /// <summary>A headword's kanji was clicked: show it.</summary>
    public Action<string> OnKanji;
    /// <summary>The kanji shown instead of entries (one per kanji dictionary), or null for words.</summary>
    List<Dictionary<string, object>> kanjiList;
    Font fGlyph, fKanjiText, fCaps;

    const int HitKanji = 4;

    readonly StringFormat sfTrim = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap, Trimming = StringTrimming.EllipsisCharacter };

    void MakeKanjiFonts()
    {
        fGlyph = Read(FsGlyph, FontStyle.Bold, JpFont);
        fKanjiText = Read(FsM, FontStyle.Regular, JpFont);
        fCaps = Make(UiFont, FsXs, FontStyle.Bold);
    }

    /// <summary>A character a kanji dictionary may have: a CJK ideograph, not 々 or 〆 (kanji.ts KANJI_CHAR).</summary>
    static bool IsKanji(string c)
    {
        int cp = char.ConvertToUtf32(c, 0);
        return (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x20000 && cp <= 0x3134f);
    }

    /// <summary>
    /// The kanji of headword text drawn at (x, termY), as links: a hit each and, when drawing, a dotted line under each (red
    /// under the mouse), as the page's .kj.
    /// </summary>
    void KanjiHits(Graphics g, string text, float x, float termY, float termH, bool draw)
    {
        if (!KanjiLinks || OnKanji == null) return;
        for (int i = 0; i < text.Length; i++)
        {
            int n = char.IsHighSurrogate(text[i]) && i + 1 < text.Length ? 2 : 1;
            string c = text.Substring(i, n);
            if (IsKanji(c))
            {
                float x0 = x + (i > 0 ? TextW(g, text.Substring(0, i), fTerm) : 0), w = TextW(g, c, fTerm);
                var r = new RectangleF(x0, termY, w, termH);
                hits.Add(new Hit { R = r, Kind = HitKanji, Entry = -1, Term = c });
                if (draw)
                {
                    bool hot = hover != null && hover.Kind == HitKanji && hover.R == r;
                    using (var pen = new Pen(hot ? pal.Red : pal.Muted, Math.Max(1, u)) { DashStyle = DashStyle.Dot })
                        g.DrawLine(pen, x0 + u, termY + termH - 3 * u, x0 + w - u, termY + termH - 3 * u);
                }
            }
            i += n - 1;
        }
    }

    /// <summary>The kanji view: each dictionary's entry for the character, its sections stacked. Returns the y below it.</summary>
    float PaintKanji(Graphics g, float y, float pad, float inner, bool draw)
    {
        using (var ink = new SolidBrush(pal.Ink)) using (var muted = new SolidBrush(pal.Muted)) using (var rule = new Pen(pal.Hair, 1))
        {
            for (int e = 0; e < kanjiList.Count; e++)
            {
                var k = kanjiList[e];
                if (e > 0)
                {
                    y += 8 * u;
                    if (draw) g.DrawLine(rule, pad, y, pad + inner, y);
                    y += 10 * u;
                }
                string dict = Dict.Str(k, "dict");
                if (draw && dict.Length > 0) Txt(g, dict, fDict, muted, pad + inner - TextW(g, dict, fDict), y + 4 * u, sfLine);
                // The character, its tags beside it.
                string c = Dict.Str(k, "char");
                var gs = LineSize(g, c, fGlyph);
                if (draw) Txt(g, c, fGlyph, ink, pad, y, sfLine);
                var tags = new List<Piece>();
                foreach (var t in Dict.Objects(k, "tags"))
                {
                    string label = Dict.Str(t, "label");
                    tags.Add(new Piece { Text = label, Kind = 0, W = TextW(g, label, fBadge) + 10 * u });
                }
                if (tags.Count > 0) DrawPieces(g, tags, pad + gs.Width + 12 * u, pad + inner, pad + gs.Width + 12 * u, y + gs.Height / 2 - 10 * u, draw);
                y += gs.Height - 4 * u;

                object[] meanings = Dict.Arr(k, "meanings");
                if (meanings != null && meanings.Length > 0)
                {
                    y = Heading(g, "Meaning", y, pad, inner, draw, muted, rule);
                    y = Para(g, Dict.Join(meanings, "; "), y, pad, inner, draw, ink);
                }
                string on = Dict.Join(Dict.Arr(k, "onyomi"), "　"), kun = Dict.Join(Dict.Arr(k, "kunyomi"), "　");
                if (on.Length > 0 || kun.Length > 0)
                {
                    y = Heading(g, "Readings", y, pad, inner, draw, muted, rule);
                    if (on.Length > 0) y = Para(g, on, y, pad, inner, draw, ink);
                    if (kun.Length > 0) y = Para(g, kun, y, pad, inner, draw, ink);
                }
                object statsObj;
                var stats = k.TryGetValue("stats", out statsObj) ? statsObj as Dictionary<string, object> : null;
                if (stats == null) continue;
                string[][] groups = { new[] { "statistics", "Statistics" }, new[] { "classifications", "Classifications" }, new[] { "codepoints", "Codepoints" }, new[] { "indices", "Dictionary indices" } };
                foreach (string[] grp in groups)
                {
                    var list = new List<Dictionary<string, object>>(Dict.Objects(stats, grp[0]));
                    if (list.Count == 0) continue;
                    y = Heading(g, grp[1], y, pad, inner, draw, muted, rule);
                    y = Stats(g, list, y, pad, inner, draw, ink, muted);
                }
            }
        }
        return y;
    }

    /// <summary>A section's heading in small capitals over a hairline.</summary>
    float Heading(Graphics g, string title, float y, float pad, float inner, bool draw, Brush muted, Pen rule)
    {
        y += 10 * u;
        if (draw)
        {
            g.DrawString(title.ToUpperInvariant(), fCaps, muted, pad, y, sfLine);
            g.DrawLine(rule, pad, y + 17 * u, pad + inner, y + 17 * u);
        }
        return y + 21 * u;
    }

    /// <summary>A wrapped line of text in the kanji view's face.</summary>
    float Para(Graphics g, string text, float y, float pad, float inner, bool draw, Brush ink)
    {
        var size = g.MeasureString(text, fKanjiText, (int)inner, sfWrap);
        if (draw) Txt(g, text, fKanjiText, ink, new RectangleF(pad, y, inner, size.Height + 4 * u), sfWrap);
        return y + size.Height + 2 * u;
    }

    /// <summary>Name and value pairs in two columns, filled row by row; a long name is cut with an ellipsis.</summary>
    float Stats(Graphics g, List<Dictionary<string, object>> list, float y, float pad, float inner, bool draw, Brush ink, Brush muted)
    {
        float gap = 16 * u, colW = (inner - gap) / 2, rowH = 19 * u;
        for (int i = 0; i < list.Count; i++)
        {
            float x = pad + (i % 2) * (colW + gap), ry = y + (i / 2) * rowH;
            if (!draw) continue;
            string label = Dict.Str(list[i], "label"), value = Dict.Str(list[i], "value");
            float vw = TextW(g, value, fSmall);
            Txt(g, value, fSmall, ink, x + colW - vw, ry + 2 * u, sfLine);
            g.DrawString(label, fSmall, muted, new RectangleF(x, ry + 2 * u, Math.Max(0, colW - vw - 8 * u), rowH), sfTrim);
        }
        return y + (list.Count + 1) / 2 * rowH;
    }
}
