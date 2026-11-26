// Text selection in the lookup popup. The popup is painted, so there is no text to select: every string it draws goes through
// Txt(), which records it (its text and where it sits, in content coordinates). Dragging picks a caret in a recorded string at
// each end, in drawing order (top to bottom, left to right); the span between is highlighted and copied on release. The window
// never takes focus, so Ctrl+C can't reach it: releasing the button copies, as a terminal does.
// The same records serve nested lookups: while the hold key is down, the Japanese character under the mouse and the text after
// it are looked up (OnScan), and the word a nested popup shows is painted under the highlighter here (MarkScanned). The
// headword and its reading are recorded too (they can be selected) but never looked up: the popup already shows that word.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Text;
using System.Windows.Forms;

partial class PopupWindow
{
    /// <summary>One drawn string: its text and bounds. `Chars` (one rectangle per character) is worked out when first needed.</summary>
    class TextRun
    {
        public string Text;
        public Font F;
        public RectangleF R;
        public StringFormat Sf;
        public RectangleF[] Chars;
        /// <summary>Part of the headword or its reading: selectable, but a nested lookup never starts on it.</summary>
        public bool NoScan;
    }

    readonly List<TextRun> textRuns = new List<TextRun>();
    bool recording; // the current PaintContent pass is a drawing one
    bool drawingHeadword; // the strings Txt() draws now are the headword and its reading (TextRun.NoScan)
    bool selecting; // the button is down on text
    int anchorRun = -1, anchorCaret, focusRun = -1, focusCaret; // the selection's two ends; caret n sits before character n

    /// <summary>Draws a string, recording it for selection and painting the selected part's highlight under it.</summary>
    void Txt(Graphics g, string s, Font f, Brush b, float x, float y, StringFormat sf)
    {
        SizeF size = g.MeasureString(s, f, 100000, sf);
        Txt(g, s, f, b, new RectangleF(x, y, size.Width, size.Height), sf, false);
    }

    void Txt(Graphics g, string s, Font f, Brush b, RectangleF r, StringFormat sf) { Txt(g, s, f, b, r, sf, true); }

    void Txt(Graphics g, string s, Font f, Brush b, RectangleF r, StringFormat sf, bool boxed)
    {
        Region marked = null; // the characters of the word a nested popup shows: on the highlighter, in its ink
        if (recording && s.Length > 0)
        {
            var run = new TextRun { Text = s, F = f, R = r, Sf = sf, NoScan = drawingHeadword };
            textRuns.Add(run);
            int a, z;
            if (SelectedPart(textRuns.Count - 1, out a, out z))
            {
                RectangleF[] cr = CharRects(g, run);
                using (var hl = new SolidBrush(pal.HlSoft))
                    for (int i = a; i < z && i < cr.Length; i++) g.FillRectangle(hl, cr[i].X, cr[i].Y, cr[i].Width + 0.5f, cr[i].Height);
            }
            if (MarkedPart(textRuns.Count - 1, out a, out z))
            {
                RectangleF[] cr = CharRects(g, run);
                marked = new Region();
                marked.MakeEmpty();
                using (var hl = new SolidBrush(pal.Hl))
                    for (int i = a; i < z && i < cr.Length; i++)
                    {
                        var box = new RectangleF(cr[i].X, cr[i].Y, cr[i].Width + 0.5f, cr[i].Height);
                        g.FillRectangle(hl, box);
                        marked.Union(box);
                    }
            }
        }
        if (boxed) g.DrawString(s, f, b, r, sf);
        else g.DrawString(s, f, b, r.X, r.Y, sf);
        if (marked == null) return;
        GraphicsState st = g.Save();
        g.SetClip(marked, CombineMode.Intersect);
        using (var on = new SolidBrush(pal.OnHl))
        {
            if (boxed) g.DrawString(s, f, on, r, sf);
            else g.DrawString(s, f, on, r.X, r.Y, sf);
        }
        g.Restore(st);
        marked.Dispose();
    }

    /// <summary>One rectangle per character of a run (content coordinates).</summary>
    RectangleF[] CharRects(Graphics g, TextRun run)
    {
        if (run.Chars != null) return run.Chars;
        string s = run.Text;
        var res = new RectangleF[s.Length];
        // MeasureCharacterRanges takes 32 ranges at a time.
        for (int start = 0; start < s.Length; start += 32)
        {
            int n = Math.Min(32, s.Length - start);
            var ranges = new CharacterRange[n];
            for (int i = 0; i < n; i++) ranges[i] = new CharacterRange(start + i, 1);
            using (var sf = new StringFormat(run.Sf))
            {
                sf.SetMeasurableCharacterRanges(ranges);
                var box = run.Sf == sfLine ? new RectangleF(run.R.X, run.R.Y, 100000, 100000) : run.R;
                Region[] regions = g.MeasureCharacterRanges(s, run.F, box, sf);
                for (int i = 0; i < n; i++) { res[start + i] = regions[i].GetBounds(g); regions[i].Dispose(); }
            }
        }
        run.Chars = res;
        return res;
    }

    // ---- selection state ----
    bool HasSelection { get { return anchorRun >= 0 && (anchorRun != focusRun || anchorCaret != focusCaret); } }

    void ClearSelection()
    {
        selecting = false;
        anchorRun = focusRun = -1;
        textRuns.Clear(); // the layout is about to change; the next paint records afresh
    }

    /// <summary>The selection's start and end, in drawing order.</summary>
    void Ends(out int r0, out int c0, out int r1, out int c1)
    {
        if (anchorRun < focusRun || (anchorRun == focusRun && anchorCaret <= focusCaret)) { r0 = anchorRun; c0 = anchorCaret; r1 = focusRun; c1 = focusCaret; }
        else { r0 = focusRun; c0 = focusCaret; r1 = anchorRun; c1 = anchorCaret; }
    }

    /// <summary>The selected characters [a, z) of run `i`, if any.</summary>
    bool SelectedPart(int i, out int a, out int z)
    {
        a = z = 0;
        if (!HasSelection) return false;
        int r0, c0, r1, c1;
        Ends(out r0, out c0, out r1, out c1);
        if (i < r0 || i > r1 || i >= textRuns.Count) return false;
        a = i == r0 ? c0 : 0;
        z = i == r1 ? c1 : textRuns[i].Text.Length;
        return z > a;
    }

    /// <summary>The run and caret nearest a point in content coordinates.</summary>
    bool Locate(PointF p, out int run, out int caret)
    {
        run = -1; caret = 0;
        float best = float.MaxValue;
        for (int i = 0; i < textRuns.Count; i++)
        {
            RectangleF r = textRuns[i].R;
            float dx = p.X < r.Left ? r.Left - p.X : p.X > r.Right ? p.X - r.Right : 0;
            float dy = p.Y < r.Top ? r.Top - p.Y : p.Y > r.Bottom ? p.Y - r.Bottom : 0;
            float d = dy * 4 + dx; // a line above or below is further than one beside
            if (d < best) { best = d; run = i; }
        }
        if (run < 0) return false;
        TextRun t = textRuns[run];
        RectangleF[] cr;
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp)) cr = CharRects(g, t);
        float bd = float.MaxValue;
        for (int i = 0; i < cr.Length; i++)
        {
            float dx = p.X < cr[i].Left ? cr[i].Left - p.X : p.X > cr[i].Right ? p.X - cr[i].Right : 0;
            float dy = p.Y < cr[i].Top ? cr[i].Top - p.Y : p.Y > cr[i].Bottom ? p.Y - cr[i].Bottom : 0;
            float d = dy * 4 + dx;
            if (d < bd) { bd = d; caret = p.X > cr[i].Left + cr[i].Width / 2 ? i + 1 : i; }
        }
        return true;
    }

    bool OverText(PointF p)
    {
        foreach (TextRun t in textRuns) if (t.R.Contains(p)) return true;
        return false;
    }

    string SelectedText()
    {
        var sb = new StringBuilder();
        TextRun prev = null;
        for (int i = 0; i < textRuns.Count; i++)
        {
            int a, z;
            if (!SelectedPart(i, out a, out z)) continue;
            string part = textRuns[i].Text.Substring(a, z - a);
            if (prev != null)
            {
                if (textRuns[i].R.Top >= prev.R.Bottom - prev.R.Height / 2) sb.Append('\n');
                else if (!char.IsWhiteSpace(sb[sb.Length - 1]) && !char.IsWhiteSpace(part[0]) && !IsCjk(sb[sb.Length - 1]) && !IsCjk(part[0])) sb.Append(' ');
            }
            sb.Append(part);
            prev = textRuns[i];
        }
        return sb.ToString();
    }

    static bool IsCjk(char c) { return c >= 0x3000 && c <= 0x9fff || c >= 0xff00 && c <= 0xffef; }

    // ---- nested lookups ----
    /// <summary>True while the hold key is down: pointing at Japanese in this popup looks the word there up.</summary>
    public Func<bool> Scanning;
    /// <summary>
    /// Raised with this popup, the text from the character pointed at on, that character's bounds on screen, the sentence around
    /// it and where the character is in that sentence.
    /// </summary>
    public Action<PopupWindow, string, Rectangle, string, int> OnScan;
    readonly List<int[]> scanned = new List<int[]>(); // where the last scan's text came from: { run, from, to }
    int scanRun = -1, scanChar = -1;
    List<int[]> mark; // the word the popup above this one shows: { run, from, to }

    /// <summary>Kana, kanji and half-width katakana, as the page's popup scans (JP_CHAR in popup.ts).</summary>
    static bool IsJapanese(char c)
    {
        return c >= 0x3041 && c <= 0x30ff || c >= 0x3400 && c <= 0x9fff || c >= 0xf900 && c <= 0xfaff || c >= 0xff66 && c <= 0xff9f
            || c == '\u3005' || c == '\u3006';
    }

    /// <summary>The next scan asks again even for the character it last asked about (the key went down or up).</summary>
    public void ResetScan() { scanRun = scanChar = -1; }

    public void ClearMark()
    {
        if (mark == null) return;
        mark = null;
        if (Showing) Compose();
    }

    /// <summary>The first `len` characters of the last scan are the word the popup above shows: put them under the highlighter.</summary>
    public void MarkScanned(int len)
    {
        var m = new List<int[]>();
        foreach (int[] p in scanned)
        {
            if (len <= 0) break;
            int n = Math.Min(len, p[2] - p[1]);
            m.Add(new int[] { p[0], p[1], p[1] + n });
            len -= n;
        }
        mark = m;
        if (Showing) Compose();
    }

    bool MarkedPart(int run, out int a, out int z)
    {
        a = z = 0;
        if (mark == null) return false;
        foreach (int[] m in mark) if (m[0] == run) { a = m[1]; z = m[2]; return z > a; }
        return false;
    }

    /// <summary>Scan the character under a screen point (the key went down while the mouse rested on this popup).</summary>
    public void ScanAtScreen(Point p) { ScanAt(p.X - cardOrigin.X, p.Y - cardOrigin.Y + scrollY); }

    /// <summary>If (cx, cy) is on a Japanese character, ask (OnScan) for the word starting there, unless that was the last one asked.</summary>
    void ScanAt(int cx, int cy)
    {
        if (Level >= PopupStack.MaxLevels - 1 || OnScan == null || cy < scrollY || cy > scrollY + viewH) return;
        int run, ch;
        if (!CharAt(new PointF(cx, cy), out run, out ch) || (run == scanRun && ch == scanChar)) return;
        scanRun = run; scanChar = ch;

        // The text: this run from the character on, then the runs that carry its line on.
        var q = new StringBuilder();
        scanned.Clear();
        for (int r = run, from = ch; r >= 0 && q.Length < Sentence.MaxQuery; r = NextOnLine(r), from = 0)
        {
            string t = textRuns[r].Text;
            int to = Math.Min(t.Length, from + Sentence.MaxQuery - q.Length);
            q.Append(t, from, to - from);
            scanned.Add(new int[] { r, from, to });
        }

        // The sentence for a card: the paragraph around it, cut at the nearest sentence end on either side.
        int first = run;
        for (int r = PrevOnLine(first); r >= 0; r = PrevOnLine(r)) first = r;
        var para = new StringBuilder();
        int at = 0;
        for (int r = first; r >= 0; r = NextOnLine(r))
        {
            if (r == run) at = para.Length + ch;
            para.Append(textRuns[r].Text);
        }
        int start;
        string sentence = Sentence.Cut(para.ToString(), at, at, out start);

        RectangleF c = Chars(textRuns[run])[ch];
        var onScreen = new Rectangle(cardOrigin.X + (int)c.X, cardOrigin.Y + (int)c.Y - scrollY,
            Math.Max(1, (int)Math.Ceiling(c.Width)), Math.Max(1, (int)Math.Ceiling(c.Height)));
        OnScan(this, q.ToString(), onScreen, sentence, start);
    }

    /// <summary>The Japanese character exactly under a point (content coordinates), not merely the nearest one.</summary>
    bool CharAt(PointF p, out int run, out int ch)
    {
        run = ch = -1;
        for (int r = textRuns.Count - 1; r >= 0; r--)
        {
            TextRun t = textRuns[r];
            if (t.NoScan || !t.R.Contains(p)) continue;
            RectangleF[] cr = Chars(t);
            for (int i = 0; i < cr.Length; i++)
                if (cr[i].Contains(p) && IsJapanese(t.Text[i])) { run = r; ch = i; return true; }
        }
        return false;
    }

    RectangleF[] Chars(TextRun t)
    {
        if (t.Chars != null) return t.Chars;
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp)) return CharRects(g, t);
    }

    /// <summary>
    /// The run that carries run r's text on: the next one in its font that starts right after it on the same line or at the start
    /// of the next. Runs in other fonts beside or above it (furigana, a dictionary's name) are stepped over; one below ends the
    /// line. -1 when there is none.
    /// </summary>
    int NextOnLine(int r)
    {
        TextRun a = textRuns[r];
        for (int k = r + 1; k < textRuns.Count && k <= r + 4; k++)
        {
            TextRun b = textRuns[k];
            if (b.F != a.F) { if (b.R.Top >= a.R.Bottom - 1) return -1; continue; }
            return Follows(a, b) ? k : -1;
        }
        return -1;
    }

    /// <summary>The run whose text run r carries on (NextOnLine backwards), or -1.</summary>
    int PrevOnLine(int r)
    {
        TextRun b = textRuns[r];
        for (int k = r - 1; k >= 0 && k >= r - 4; k--)
        {
            TextRun a = textRuns[k];
            if (a.F != b.F) continue;
            return Follows(a, b) ? k : -1;
        }
        return -1;
    }

    /// <summary>Does b (in the same font) carry on where a ends: further along a's line, or on the line right below it?</summary>
    static bool Follows(TextRun a, TextRun b)
    {
        float h = a.R.Height;
        bool sameLine = Math.Abs(b.R.Top - a.R.Top) < h * 0.5f && b.R.Left >= a.R.Right - h * 0.5f;
        bool nextLine = b.R.Top > a.R.Top + h * 0.5f && b.R.Top - a.R.Bottom < h * 0.75f;
        return sameLine || nextLine;
    }

    // ---- mouse ----
    void BeginSelect(int cx, int cy)
    {
        int r, c;
        selecting = Locate(new PointF(cx, cy), out r, out c);
        if (!selecting) return;
        bool had = anchorRun >= 0;
        anchorRun = focusRun = r;
        anchorCaret = focusCaret = c;
        if (had) Compose(); // a click drops the old highlight
    }

    void DragSelect(int cx, int cy)
    {
        int r, c;
        if (!Locate(new PointF(cx, cy), out r, out c) || (r == focusRun && c == focusCaret)) return;
        focusRun = r; focusCaret = c;
        Compose();
    }

    void EndSelect()
    {
        if (!selecting) return;
        selecting = false;
        if (!HasSelection) { anchorRun = focusRun = -1; return; }
        try { Clipboard.SetText(SelectedText()); }
        catch (Exception) { /* the clipboard is busy: the highlight stays, a new selection tries again */ }
    }
}
