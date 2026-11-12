// Text selection in the lookup popup. The popup is painted, so there is no text to select: every string it draws goes through
// Txt(), which records it (its text and where it sits, in content coordinates). Dragging picks a caret in a recorded string at
// each end, in drawing order (top to bottom, left to right); the span between is highlighted and copied on release. The window
// never takes focus, so Ctrl+C can't reach it: releasing the button copies, as a terminal does.
using System;
using System.Collections.Generic;
using System.Drawing;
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
    }

    readonly List<TextRun> textRuns = new List<TextRun>();
    bool recording; // the current PaintContent pass is a drawing one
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
        if (recording && s.Length > 0)
        {
            var run = new TextRun { Text = s, F = f, R = r, Sf = sf };
            textRuns.Add(run);
            int a, z;
            if (SelectedPart(textRuns.Count - 1, out a, out z))
            {
                RectangleF[] cr = CharRects(g, run);
                using (var hl = new SolidBrush(pal.HlSoft))
                    for (int i = a; i < z && i < cr.Length; i++) g.FillRectangle(hl, cr[i].X, cr[i].Y, cr[i].Width + 0.5f, cr[i].Height);
            }
        }
        if (boxed) g.DrawString(s, f, b, r, sf);
        else g.DrawString(s, f, b, r.X, r.Y, sf);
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
