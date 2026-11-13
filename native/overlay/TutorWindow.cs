// The tutor's answer beside the game (Desktop mode), drawn like the lookup popup.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Windows.Forms;

/// <summary>
/// A panel against the right edge of the screen the question was asked on, filled in as the answer streams. Drawn with GDI+
/// into a per-pixel-alpha window like the lookup popup (paper, hairline ink border, hard offset shadow, the reading face for the
/// text), scaled with the popup's text size. It stays until the tutor key is pressed again or its × is clicked, and scrolls
/// with the wheel. It is not hidden or excluded while a hold-to-read captures the screen, so the Japanese in it can be looked
/// up like any other text.
/// </summary>
class TutorWindow : LayeredForm
{
    /// <summary>The × was clicked.</summary>
    public Action OnClose;

    Palette pal = Palette.Light;
    float u = 1f, sizeK = 1f;
    Rectangle screen;
    int cardW, headH, bodyH, viewH, scrollY, shadow;
    Point origin;
    string title = "Tutor", text = "", error = "", closeKey = "";
    bool thinking, hotClose, up;
    RectangleF closeBox; // in card coordinates
    Font fTitle, fBody, fNote;
    readonly StringFormat sfLine = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip };
    readonly StringFormat sfWrap = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoClip };
    readonly StringFormat sfTitle = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap, Trimming = StringTrimming.EllipsisCharacter };

    public TutorWindow() : base(false, false)
    {
        MouseMove += delegate (object s, MouseEventArgs e)
        {
            bool hot = closeBox.Contains(e.X - shadow, e.Y - shadow);
            Cursor = hot ? Cursors.Hand : Cursors.Default;
            if (hot != hotClose) { hotClose = hot; Compose(); }
        };
        MouseLeave += delegate { if (hotClose) { hotClose = false; Cursor = Cursors.Default; Compose(); } };
        MouseDown += delegate (object s, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && closeBox.Contains(e.X - shadow, e.Y - shadow) && OnClose != null) OnClose();
        };
        MouseWheel += delegate (object s, MouseEventArgs e) { ScrollBy(-e.Delta / 120.0f * 48 * u); };
    }

    /// <summary>True while the panel is up.</summary>
    public bool Showing { get { return up; } }

    /// <summary>The popup's text size in percent (Settings > Dictionary popup): the panel scales with it.</summary>
    public void SetTextSize(int sizePct) { sizeK = Math.Max(50, Math.Min(200, sizePct)) / 100f; }

    /// <summary>Open on `scr`, thinking, for a new question. `key` is the tutor key, named in the corner as the way to close.</summary>
    public void Open(Rectangle scr, string key)
    {
        screen = scr;
        closeKey = key;
        title = "Tutor"; text = ""; error = "";
        thinking = true;
        scrollY = 0;
        hotClose = false;
        up = true;
        pal = Theme.Current();
        u = Gfx.Ui() * sizeK;
        shadow = (int)(8 * u);
        cardW = (int)Math.Min(scr.Width * 0.28f, 460 * u);
        cardW = Math.Max(cardW, (int)Math.Min(300 * u, scr.Width - 32));
        MakeFonts();
        origin = new Point(scr.Right - cardW - (int)(16 * u), scr.Top + (int)(scr.Height * 0.08f));
        Relayout();
    }

    /// <summary>The answer so far (`done` once finished): its prompt's name, its text and why it stopped short, if it did.</summary>
    public void Update(string name, string answer, string why, bool done)
    {
        if (!up) return;
        title = name.Length > 0 ? name : "Tutor";
        text = answer;
        error = why;
        thinking = !done && answer.Length == 0;
        pal = Theme.Current();
        Relayout();
    }

    /// <summary>Hide the panel (the form itself stays, for the next question).</summary>
    public void Dismiss()
    {
        up = false;
        HideWindow();
    }

    /// <summary>Back on top (another topmost window, the free cursor's shield, was just shown over it).</summary>
    public void Raise()
    {
        if (up) Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // NOSIZE|NOMOVE|NOACTIVATE
    }

    void MakeFonts()
    {
        foreach (var f in new[] { fTitle, fBody, fNote }) if (f != null) f.Dispose();
        fTitle = new Font(PopupWindow.UiFont, 12.5f * u, FontStyle.Bold, GraphicsUnit.Pixel);
        fNote = new Font(PopupWindow.UiFont, 12.5f * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fBody = PopupWindow.ReadFont != null
            ? new Font(PopupWindow.ReadFont, 14.5f * u, FontStyle.Regular, GraphicsUnit.Pixel)
            : new Font(PopupWindow.JpFont, 14.5f * u, FontStyle.Regular, GraphicsUnit.Pixel);
    }

    /// <summary>Measure the body, size the card to it (up to 80% of the screen; it scrolls past that) and draw it.</summary>
    void Relayout()
    {
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp))
        {
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            headH = (int)(32 * u);
            bodyH = PaintBody(g, false);
        }
        int maxH = (int)(screen.Height * 0.8f);
        viewH = Math.Min(headH + bodyH, maxH);
        scrollY = Math.Max(0, Math.Min(scrollY, bodyH - (viewH - headH)));
        Compose();
    }

    void ScrollBy(float dy)
    {
        int max = Math.Max(0, bodyH - (viewH - headH));
        int next = Math.Max(0, Math.Min(max, (int)(scrollY + dy)));
        if (next == scrollY || !up) return;
        scrollY = next;
        Compose();
    }

    /// <summary>The answer under the title bar, top to bottom, drawn when asked. Returns its height.</summary>
    int PaintBody(Graphics g, bool draw)
    {
        float pad = 14 * u, inner = cardW - 2 * pad, y = 10 * u;
        if (thinking)
        {
            if (draw) using (var b = new SolidBrush(pal.Muted)) g.DrawString("Thinking…", fNote, b, pad, y, sfLine);
            y += fNote.GetHeight(g) + 2 * u;
        }
        if (text.Length > 0)
        {
            var size = g.MeasureString(text, fBody, (int)inner, sfWrap);
            if (draw) using (var b = new SolidBrush(pal.Ink2)) g.DrawString(text, fBody, b, new RectangleF(pad, y, inner, size.Height + 4 * u), sfWrap);
            y += size.Height + 4 * u;
        }
        if (error.Length > 0)
        {
            if (text.Length > 0) y += 6 * u;
            var size = g.MeasureString(error, fNote, (int)inner, sfWrap);
            if (draw) using (var b = new SolidBrush(pal.Red)) g.DrawString(error, fNote, b, new RectangleF(pad, y, inner, size.Height + 4 * u), sfWrap);
            y += size.Height + 4 * u;
        }
        return (int)(y + 10 * u);
    }

    /// <summary>Draw the card (offset shadow, title bar with the × and the key that closes it, the visible slice of the answer, scrollbar).</summary>
    void Compose()
    {
        if (!up) return;
        int W = cardW + 2 * shadow, H = viewH + 2 * shadow;
        using (var bmp = new Bitmap(W, H, PixelFormat.Format32bppPArgb))
        using (var g = Gfx.Canvas(bmp))
        {
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            float off = 3 * u, rad = 2 * u;
            var card = new RectangleF(shadow, shadow, cardW, viewH);
            Gfx.FillRounded(g, pal.Shadow, new RectangleF(card.X + off, card.Y + off, card.Width, card.Height), rad);
            using (var body = Gfx.Rounded(card, rad))
            using (var page = new SolidBrush(pal.Page))
            {
                g.FillPath(page, body);
                g.SetClip(body);
                g.TranslateTransform(shadow, shadow);
                PaintTitle(g);
                g.SetClip(new RectangleF(0, headH, cardW, viewH - headH), CombineMode.Intersect); // card coordinates (transformed)
                g.TranslateTransform(0, headH - scrollY);
                PaintBody(g, true);
                g.ResetTransform();
                g.ResetClip();
                using (var edge = new Pen(pal.Line, 1)) g.DrawPath(edge, body);
            }
            int view = viewH - headH;
            if (bodyH > view)
            {
                float th = Math.Max(24 * u, view * (float)view / bodyH);
                float ty = shadow + headH + scrollY * (view - th - 8 * u) / (bodyH - view) + 4 * u;
                using (var b = new SolidBrush(Color.FromArgb(150, pal.Muted))) g.FillRectangle(b, shadow + cardW - 7 * u, ty, 3 * u, th);
            }
            Present(bmp, origin.X - shadow, origin.Y - shadow);
        }
    }

    /// <summary>The title bar, in card coordinates: the prompt's name, the key that closes the panel, the ×, a hairline under them.</summary>
    void PaintTitle(Graphics g)
    {
        float pad = 14 * u, s = 24 * u;
        closeBox = new RectangleF(cardW - 4 * u - s, (headH - s) / 2, s, s);
        if (hotClose) using (var b = new SolidBrush(pal.HlSoft)) g.FillRectangle(b, closeBox);
        using (var pen = new Pen(hotClose ? pal.Ink : pal.Muted, Math.Max(1.2f, 1.4f * u)))
        {
            float cx = closeBox.X + s / 2, cy = closeBox.Y + s / 2, k = 4.5f * u;
            g.DrawLine(pen, cx - k, cy - k, cx + k, cy + k);
            g.DrawLine(pen, cx + k, cy - k, cx - k, cy + k);
        }
        float right = closeBox.X - 6 * u;
        if (closeKey.Length > 0)
        {
            string hint = closeKey + " closes";
            float w = g.MeasureString(hint, fNote, 10000, sfLine).Width;
            if (pad + 80 * u + w < right)
            {
                using (var b = new SolidBrush(pal.Muted)) g.DrawString(hint, fNote, b, right - w, (headH - fNote.GetHeight(g)) / 2, sfLine);
                right -= w + 10 * u;
            }
        }
        using (var b = new SolidBrush(pal.Ink))
            g.DrawString(title, fTitle, b, new RectangleF(pad, (headH - fTitle.GetHeight(g)) / 2, Math.Max(0, right - pad), fTitle.GetHeight(g) + 2 * u), sfTitle);
        using (var rule = new Pen(pal.Hair, 1)) g.DrawLine(rule, 0, headH - 0.5f, cardW, headH - 0.5f);
    }
}
