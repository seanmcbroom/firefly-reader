using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/// <summary>
/// The lookup popup and the toasts. Drawn with GDI+ into a per-pixel-alpha window, styled like the page (static/style.css):
/// square 2px corners, a hairline ink border and a hard offset shadow. The popup is interactive (wheel scrolling, the add-to-Anki
/// buttons) and stays until a click outside it.
/// </summary>
class PopupWindow : LayeredForm
{
    static readonly string JpFont = Gfx.Family("Yu Mincho", "MS Mincho", "Yu Gothic UI"), UiFont = Gfx.Family("Segoe UI", "Yu Gothic UI", "Arial");

    Palette P = Palette.Light;
    readonly System.Windows.Forms.Timer toastTimer = new System.Windows.Forms.Timer();

    // A lookup popup stays until you click outside it. The mouse hook that watches for that click is installed only while a
    // popup is up.
    readonly Native.HookProc clickProc;
    IntPtr clickHook = IntPtr.Zero;
    Rectangle pinned;

    // Content: measured once per lookup, painted on every scroll / hover change.
    List<Dictionary<string, object>> entries = new List<Dictionary<string, object>>();
    float u = 1f;
    int cardW, viewH, contentH, scrollY, shadow;
    Point cardOrigin;
    Rectangle[] buttons = new Rectangle[0]; // content coordinates, one per entry
    int hoverButton = -1;
    Font fTerm, fReading, fBody, fSmall, fSmallBold, fSmallItalic, fTag;
    readonly StringFormat sfLine = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip };
    readonly StringFormat sfWrap = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoClip };

    /// <summary>Show an add-to-Anki button on each entry. AddState: 0 can add, 1 already in Anki, 2 adding, 3 failed.</summary>
    public bool AddEnabled;
    public int[] AddState = new int[0];
    public string[] AddError = new string[0];
    int popupMaxH;
    bool placedAbove; // the popup sits above the word (not enough room below); anchorEdge is then its bottom, else its top
    int anchorEdge;
    public Action<int> OnAdd;

    public PopupWindow() : base(false)
    {
        clickProc = ClickHook;
        toastTimer.Tick += delegate { toastTimer.Stop(); HideWindow(); };
        MouseMove += delegate (object s, MouseEventArgs e) { HoverAt(e.X - shadow, e.Y - shadow + scrollY); };
        MouseLeave += delegate { if (hoverButton >= 0) { hoverButton = -1; Cursor = Cursors.Default; Compose(); } };
        MouseDown += delegate (object s, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            int i = ButtonAt(e.X - shadow, e.Y - shadow + scrollY);
            if (i >= 0 && i < AddState.Length && AddState[i] == 0 && OnAdd != null) OnAdd(i);
        };
        MouseWheel += delegate (object s, MouseEventArgs e) { ScrollBy(-e.Delta / 120.0f * 48 * u); };
    }

    // ---- click-off ----
    IntPtr ClickHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        int msg = (int)wParam;
        if (nCode >= 0 && (msg == 0x201 || msg == 0x204 || msg == 0x207)) // WM_LBUTTONDOWN / RBUTTONDOWN / MBUTTONDOWN
        {
            var info = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
            if (!pinned.Contains(info.pt.x, info.pt.y)) BeginInvoke(new Action(delegate { HideWindow(); }));
        }
        return Native.CallNextHookEx(clickHook, nCode, wParam, lParam);
    }

    void Pin(Rectangle bounds)
    {
        pinned = bounds;
        if (clickHook == IntPtr.Zero) clickHook = Native.SetWindowsHookEx(14, clickProc, Native.GetModuleHandle(null), 0); // WH_MOUSE_LL
    }

    void Unpin()
    {
        if (clickHook != IntPtr.Zero) { Native.UnhookWindowsHookEx(clickHook); clickHook = IntPtr.Zero; }
    }

    /// <summary>True while a lookup popup is up and this screen point is on it (the hover layer ignores boxes under it).</summary>
    public bool Covers(Point p) { return clickHook != IntPtr.Zero && pinned.Contains(p); }

    /// <summary>True while a lookup popup is up.</summary>
    public bool Showing { get { return clickHook != IntPtr.Zero; } }
    /// <summary>Raised when a lookup popup is dismissed (a click outside it, or a new read).</summary>
    public Action OnDismissed;

    /// <summary>Hides the popup and stops watching for clicks.</summary>
    public new void HideWindow()
    {
        bool was = clickHook != IntPtr.Zero;
        Unpin();
        base.HideWindow();
        if (was && OnDismissed != null) OnDismissed();
    }

    // ---- toast ----
    public void ShowToast(string msg, Point at)
    {
        Unpin(); // a toast replaces any popup and goes away by itself
        P = Theme.Current();
        float k = Gfx.Ui();
        using (var font = new Font(UiFont, 13 * k, FontStyle.Regular, GraphicsUnit.Pixel))
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp))
        {
            var size = g.MeasureString(msg, font, 100000, sfLine);
            int off = (int)(3 * k), w = (int)(size.Width + 32 * k) + off, h = (int)(size.Height + 16 * k) + off;
            using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb))
            using (var gg = Graphics.FromImage(bmp))
            {
                gg.SmoothingMode = SmoothingMode.AntiAlias;
                gg.Clear(Color.Transparent);
                var box = new RectangleF(0, 0, w - off, h - off);
                using (var sh = new SolidBrush(P.Shadow)) using (var p = Gfx.Rounded(new RectangleF(off, off, box.Width, box.Height), 2 * k)) gg.FillPath(sh, p);
                using (var bg = new SolidBrush(P.ToastBg)) using (var p = Gfx.Rounded(box, 2 * k)) gg.FillPath(bg, p);
                using (var edge = new Pen(P.Line, 1)) using (var p = Gfx.Rounded(new RectangleF(0.5f, 0.5f, box.Width - 1, box.Height - 1), 2 * k)) gg.DrawPath(edge, p);
                gg.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                using (var fg = new SolidBrush(P.ToastFg)) gg.DrawString(msg, font, fg, 16 * k, 8 * k, sfLine);
                Present(bmp, at.X, at.Y);
            }
        }
        toastTimer.Interval = 1800;
        toastTimer.Stop();
        toastTimer.Start();
    }

    // ---- lookup popup ----
    public void ShowEntries(List<Dictionary<string, object>> list, Rectangle anchor, Rectangle screen)
    {
        toastTimer.Stop();
        P = Theme.Current();
        entries = list;
        u = Gfx.Ui();
        shadow = (int)(8 * u);
        cardW = (int)(Math.Max(400, Math.Min(560, screen.Width / u * 0.28)) * u);
        MakeFonts();
        AddState = new int[entries.Count]; // a fresh lookup: every button starts as "can add"
        AddError = new string[entries.Count];
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp)) contentH = PaintContent(g, false);
        int maxH = (int)(screen.Height * 0.6);
        string capH = Environment.GetEnvironmentVariable("BLUEBERRY_DEBUG_MAXH"); // test only: force a short popup so scrolling can be exercised
        if (capH != null) maxH = (int)(int.Parse(capH) * u);
        // Below the word whenever a useful amount fits there (it scrolls), so the line being read stays visible and the popup
        // does not jump from below to above as you scan; above only when the space below is too small and there is more above.
        int gap = (int)(6 * u);
        int below = screen.Bottom - 8 - (anchor.Bottom + gap), above = anchor.Top - gap - (screen.Top + 8);
        int useful = Math.Min(Math.Min(contentH, maxH), (int)(200 * u));
        placedAbove = below < useful && above > below;
        anchorEdge = placedAbove ? anchor.Top - gap : anchor.Bottom + gap;
        popupMaxH = Math.Max((int)(60 * u), Math.Min(maxH, placedAbove ? above : below));
        viewH = Math.Min(contentH, popupMaxH);
        scrollY = 0; hoverButton = -1; Cursor = Cursors.Default;
        int x = Math.Max(screen.Left + 8, Math.Min(anchor.Left, screen.Right - cardW - 8));
        cardOrigin = new Point(x, placedAbove ? anchorEdge - viewH : anchorEdge);
        int y = cardOrigin.Y;
        Compose();
        Pin(new Rectangle(x, y, cardW, viewH));
        if (Environment.GetEnvironmentVariable("BLUEBERRY_DEBUG_CAPTURE") != null)
            Console.Error.WriteLine("popup: " + entries.Count + " entries, card " + cardW + "x" + viewH + " (content " + contentH + ") at " + x + "," + y + ", ui " + u);
    }

    /// <summary>Change one entry's add button (adding, added, failed) and redraw. A failure message takes a line under the entry.</summary>
    public void SetAddState(int i, int state, string error)
    {
        if (i < 0 || i >= AddState.Length) return;
        AddState[i] = state;
        AddError[i] = error;
        Relayout();
    }

    /// <summary>A lookup was just counted: show the new count on every entry for that word (the line may appear, so re-lay out).</summary>
    public void SetSeen(string term, string reading, int count)
    {
        bool changed = false;
        foreach (var en in entries)
            if (Str(en, "term") == term && Str(en, "reading") == reading) { en["seen"] = count; changed = true; }
        if (changed) Relayout();
    }

    /// <summary>Re-measure the content after a change and redraw the visible popup (no-op when it is not up).</summary>
    void Relayout()
    {
        if (clickHook == IntPtr.Zero) return;
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp)) contentH = PaintContent(g, false);
        viewH = Math.Min(contentH, popupMaxH);
        scrollY = Math.Min(scrollY, Math.Max(0, contentH - viewH));
        if (placedAbove) cardOrigin = new Point(cardOrigin.X, anchorEdge - viewH); // grow upwards, away from the word
        pinned = new Rectangle(cardOrigin.X, cardOrigin.Y, cardW, viewH);
        Compose();
    }

    void MakeFonts()
    {
        if (fTerm != null) { fTerm.Dispose(); fReading.Dispose(); fBody.Dispose(); fSmall.Dispose(); fSmallBold.Dispose(); fSmallItalic.Dispose(); fTag.Dispose(); }
        fTerm = new Font(JpFont, 24 * u, FontStyle.Bold, GraphicsUnit.Pixel);
        fReading = new Font(JpFont, 13 * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fBody = new Font(UiFont, 13.5f * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fSmall = new Font(UiFont, 11.5f * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fSmallItalic = new Font(UiFont, 11.5f * u, FontStyle.Italic, GraphicsUnit.Pixel);
        fSmallBold = new Font(UiFont, 12.5f * u, FontStyle.Bold, GraphicsUnit.Pixel);
        fTag = new Font(UiFont, 11.5f * u, FontStyle.Bold, GraphicsUnit.Pixel);
    }

    void ScrollBy(float dy)
    {
        int max = Math.Max(0, contentH - viewH);
        int next = Math.Max(0, Math.Min(max, (int)(scrollY + dy)));
        if (next == scrollY || clickHook == IntPtr.Zero) return;
        scrollY = next;
        Compose();
    }

    int ButtonAt(int cx, int cy)
    {
        if (!AddEnabled) return -1;
        for (int i = 0; i < buttons.Length; i++) if (buttons[i].Contains(cx, cy)) return i;
        return -1;
    }

    void HoverAt(int cx, int cy)
    {
        int i = ButtonAt(cx, cy);
        Cursor = i >= 0 && i < AddState.Length && AddState[i] == 0 ? Cursors.Hand : Cursors.Default;
        if (i == hoverButton) return;
        hoverButton = i;
        Compose();
    }

    /// <summary>Draw the card (offset shadow, square body, the visible slice of the content, scrollbar) and show it.</summary>
    void Compose()
    {
        int W = cardW + 2 * shadow, H = viewH + 2 * shadow;
        using (var bmp = new Bitmap(W, H, PixelFormat.Format32bppPArgb))
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            float off = 3 * u, rad = 2 * u;
            var card = new RectangleF(shadow, shadow, cardW, viewH);
            using (var sh = new SolidBrush(P.Shadow)) using (var p = Gfx.Rounded(new RectangleF(card.X + off, card.Y + off, card.Width, card.Height), rad)) g.FillPath(sh, p);
            using (var body = Gfx.Rounded(card, rad))
            using (var page = new SolidBrush(P.Page))
            {
                g.FillPath(page, body);
                g.SetClip(body);
                g.TranslateTransform(shadow, shadow - scrollY);
                PaintContent(g, true);
                g.ResetTransform();
                g.ResetClip();
                using (var edge = new Pen(P.Line, 1)) g.DrawPath(edge, body);
            }
            if (contentH > viewH)
            {
                float th = Math.Max(24 * u, viewH * (float)viewH / contentH);
                float ty = shadow + scrollY * (viewH - th - 8 * u) / (contentH - viewH) + 4 * u;
                using (var b = new SolidBrush(Color.FromArgb(150, P.Muted))) g.FillRectangle(b, shadow + cardW - 7 * u, ty, 3 * u, th);
            }
            Present(bmp, cardOrigin.X - shadow, cardOrigin.Y - shadow);
        }
    }

    /// <summary>Lay the entries out top to bottom, drawing as it goes when asked. Returns the content height.</summary>
    int PaintContent(Graphics g, bool draw)
    {
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        float pad = 16 * u, inner = cardW - 2 * pad, y = pad - 4 * u;
        if (buttons.Length != entries.Count) buttons = new Rectangle[entries.Count];
        using (var ink = new SolidBrush(P.Ink)) using (var ink2 = new SolidBrush(P.Ink2)) using (var muted = new SolidBrush(P.Muted))
        using (var red = new SolidBrush(P.Red)) using (var rule = new Pen(P.Hair, 1))
        {
            for (int e = 0; e < entries.Count; e++)
            {
                var en = entries[e];
                if (e > 0)
                {
                    y += 8 * u;
                    if (draw) g.DrawLine(rule, pad, y, cardW - pad, y);
                    y += 10 * u;
                }
                // The headword: its reading tucked close above it (like furigana) when the two differ, and on the term's own line,
                // to its right, how it was inflected and how often it was looked up. A single dictionary's name sits top right.
                string term = Str(en, "term"), reading = Str(en, "reading");
                bool hasReading = reading.Length > 0 && reading != term;
                var ts = g.MeasureString(term, fTerm, 100000, sfLine);
                float termW = ts.Width, termH = ts.Height, readingW = 0, readingH = 0;
                if (hasReading)
                {
                    var rs = g.MeasureString(reading, fReading, 100000, sfLine);
                    readingW = rs.Width; readingH = rs.Height;
                }
                float headW = Math.Max(termW, readingW);
                float termY = hasReading ? y + readingH - 4 * u : y;
                if (draw)
                {
                    if (hasReading) g.DrawString(reading, fReading, ink2, pad + (headW - readingW) / 2, y, sfLine);
                    g.DrawString(term, fTerm, ink, pad + (headW - termW) / 2, termY, sfLine);
                }
                float right = cardW - pad;
                if (AddEnabled)
                {
                    buttons[e] = new Rectangle((int)(right - 26 * u), (int)(y + 2 * u), (int)(26 * u), (int)(26 * u));
                    if (draw) DrawAddButton(g, buttons[e], e);
                    right = buttons[e].Left - 8 * u;
                }
                object secsObj;
                object[] sections = en.TryGetValue("sections", out secsObj) ? secsObj as object[] : null;
                bool merged = sections != null && sections.Length > 1; // one headword from several dictionaries
                string dict = Str(en, "dict");
                float dictLeft = right;
                if (!merged && dict.Length > 0)
                {
                    var ds = g.MeasureString(dict, fSmall, 100000, sfLine);
                    if (pad + headW + 16 * u + ds.Width < right)
                    {
                        dictLeft = right - ds.Width;
                        if (draw) g.DrawString(dict, fSmall, muted, dictLeft, y + 4 * u, sfLine);
                    }
                }

                string how = Reasons(en);
                int seen = Num(en, "seen");
                float metaW = MetaWidth(g, how, seen);
                float metaX = pad + headW + 12 * u;
                // Without a reading the term row is also the dictionary label's row, so keep clear of the label.
                float metaLimit = hasReading ? right : dictLeft - 12 * u;
                bool metaInline = metaW > 0 && metaX + metaW <= metaLimit;
                if (metaInline && draw) DrawMeta(g, how, seen, metaX, termY + termH - 22 * u, muted, ink);
                y = termY + termH - 6 * u; // Yu Mincho's line box has a deep descent: pull the next row up
                if (metaW > 0 && !metaInline)
                {
                    if (draw) DrawMeta(g, how, seen, pad, y + 2 * u, muted, ink);
                    y += 20 * u;
                }
                if (e < AddState.Length && AddState[e] == 3 && !string.IsNullOrEmpty(AddError[e]))
                {
                    var es = g.MeasureString(AddError[e], fSmall, (int)(inner - 34 * u), sfWrap);
                    if (draw) g.DrawString(AddError[e], fSmall, red, new RectangleF(pad, y + 2 * u, inner - 34 * u, es.Height + 4), sfWrap);
                    y += es.Height + 4 * u;
                }
                y += 2 * u;

                if (merged)
                {
                    // Each dictionary under its own labelled band, its senses numbered from 1.
                    foreach (object so in sections)
                    {
                        var sec = so as Dictionary<string, object>;
                        if (sec == null) continue;
                        y = PaintSectionLabel(g, Str(sec, "dict"), y, pad, inner, draw);
                        object sg;
                        if (sec.TryGetValue("glosses", out sg) && sg is object[]) y = PaintSenses(g, (object[])sg, y, pad, inner, draw, muted, ink2);
                    }
                }
                else
                {
                    object gl;
                    if (en.TryGetValue("glosses", out gl) && gl is object[]) y = PaintSenses(g, (object[])gl, y, pad, inner, draw, muted, ink2);
                }
                y += 4 * u;
            }
        }
        return (int)(y + pad - 4 * u);
    }

    /// <summary>Width of the "past ← polite   Looked up 3×" line (0 when there is neither).</summary>
    float MetaWidth(Graphics g, string how, int seen)
    {
        float w = 0;
        if (how.Length > 0) w += g.MeasureString(how, fSmallItalic, 100000, sfLine).Width;
        if (seen > 0)
        {
            if (w > 0) w += 14 * u;
            w += g.MeasureString("Looked up", fSmall, 100000, sfLine).Width + 5 * u + g.MeasureString(seen + "×", fSmallBold, 100000, sfLine).Width;
        }
        return w;
    }

    void DrawMeta(Graphics g, string how, int seen, float x, float y, Brush muted, Brush ink)
    {
        if (how.Length > 0)
        {
            g.DrawString(how, fSmallItalic, muted, x, y, sfLine);
            x += g.MeasureString(how, fSmallItalic, 100000, sfLine).Width + 14 * u;
        }
        if (seen > 0)
        {
            g.DrawString("Looked up", fSmall, muted, x, y, sfLine);
            x += g.MeasureString("Looked up", fSmall, 100000, sfLine).Width + 5 * u;
            g.DrawString(seen + "×", fSmallBold, ink, x, y - 1 * u, sfLine);
        }
    }

    /// <summary>The band that opens one dictionary's part of a merged entry: a tinted strip with an ink bar and the dictionary's name.</summary>
    float PaintSectionLabel(Graphics g, string name, float y, float pad, float inner, bool draw)
    {
        y += 6 * u;
        float h = 20 * u;
        if (draw)
        {
            using (var band = new SolidBrush(Color.FromArgb(P == Palette.Dark ? 24 : 16, P.Ink))) g.FillRectangle(band, pad - 6 * u, y, inner + 12 * u, h);
            using (var bar = new SolidBrush(P.Line)) g.FillRectangle(bar, pad - 6 * u, y, 2 * u, h);
            using (var text = new SolidBrush(P.Ink2)) g.DrawString(name, fSmallBold, text, pad + 2 * u, y + 3 * u, sfLine);
        }
        return y + h + 4 * u;
    }

    /// <summary>Numbered senses, each with its tag chips on a row above it. Returns the y below them.</summary>
    float PaintSenses(Graphics g, object[] glosses, float y, float pad, float inner, bool draw, Brush muted, Brush ink2)
    {
        int n = 0;
        foreach (object o in glosses)
        {
            n++;
            string gloss = o == null ? "" : o.ToString(), tags = "", text = gloss;
            if (gloss.StartsWith("["))
            {
                int close = gloss.IndexOf(']');
                if (close > 0) { tags = gloss.Substring(1, close - 1); text = gloss.Substring(close + 1).TrimStart(); }
            }
            float tx = pad + 24 * u;
            if (tags.Length > 0)
            {
                // Tag chips in Jitendex's colours (part of speech, misc, field, dialect): flush left with the sense
                // numbers, filled, white bold labels, wrapping when they run out of room.
                float cx = pad;
                foreach (string raw in tags.Split(new string[] { ", " }, StringSplitOptions.RemoveEmptyEntries))
                {
                    string tag;
                    Color c = Palette.TagKind(raw, out tag);
                    var tsz = g.MeasureString(tag, fTag, 100000, sfLine);
                    float chipW = tsz.Width + 10 * u;
                    if (cx > pad && cx + chipW > pad + inner) { cx = pad; y += 20 * u; }
                    if (draw)
                    {
                        using (var p = Gfx.Rounded(new RectangleF(cx, y + 2 * u, chipW, 16 * u), 2 * u))
                        using (var fill = new SolidBrush(c))
                        using (var label = new SolidBrush(Palette.OnTag))
                        {
                            g.FillPath(fill, p);
                            g.DrawString(tag, fTag, label, cx + 5 * u, y + 3 * u, sfLine);
                        }
                    }
                    cx += chipW + 6 * u;
                }
                y += 20 * u;
            }
            var size = g.MeasureString(text, fBody, (int)(inner - 24 * u), sfWrap);
            if (draw)
            {
                g.DrawString(n + ".", fBody, muted, pad, y, sfLine);
                g.DrawString(text, fBody, ink2, new RectangleF(tx, y, inner - 24 * u, size.Height + 4 * u), sfWrap);
            }
            y += size.Height + 3 * u;
        }
        return y;
    }

    /// <summary>A square key: "+" to add, a spinner while adding, a tick once it is in Anki, a cross if it failed.</summary>
    void DrawAddButton(Graphics g, Rectangle r, int i)
    {
        int state = i < AddState.Length ? AddState[i] : 0;
        bool hover = i == hoverButton && state == 0;
        Color edge = state == 1 ? P.Ok : state == 3 ? P.Red : P.Line;
        Color glyph = state == 1 ? P.Ok : state == 3 ? P.Red : hover ? P.Page : P.Ink;
        using (var p = Gfx.Rounded(new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1, r.Height - 1), 2 * u))
        {
            using (var b = new SolidBrush(hover ? P.Ink : P.Page)) g.FillPath(b, p);
            using (var pen = new Pen(edge, 1)) g.DrawPath(pen, p);
        }
        using (var pen = new Pen(glyph, Math.Max(1.5f, 1.8f * u)) { StartCap = LineCap.Square, EndCap = LineCap.Square, LineJoin = LineJoin.Miter })
        {
            float cx = r.X + r.Width / 2f, cy = r.Y + r.Height / 2f, k = 5.5f * u;
            if (state == 1) { g.DrawLines(pen, new PointF[] { new PointF(cx - k * 0.8f, cy), new PointF(cx - k * 0.2f, cy + k * 0.6f), new PointF(cx + k * 0.9f, cy - k * 0.6f) }); }
            else if (state == 2) { g.DrawArc(pen, cx - k * 0.8f, cy - k * 0.8f, k * 1.6f, k * 1.6f, 0, 270); }
            else if (state == 3) { g.DrawLine(pen, cx - k * 0.6f, cy - k * 0.6f, cx + k * 0.6f, cy + k * 0.6f); g.DrawLine(pen, cx + k * 0.6f, cy - k * 0.6f, cx - k * 0.6f, cy + k * 0.6f); }
            else { g.DrawLine(pen, cx - k, cy, cx + k, cy); g.DrawLine(pen, cx, cy - k, cx, cy + k); }
        }
    }

    static string Reasons(Dictionary<string, object> e)
    {
        object v;
        if (!e.TryGetValue("reasons", out v) || !(v is object[])) return "";
        var parts = new List<string>();
        foreach (object o in (object[])v) parts.Add(o == null ? "" : o.ToString());
        return string.Join(" ← ", parts.ToArray());
    }

    static int Num(Dictionary<string, object> d, string k)
    {
        object v;
        if (!d.TryGetValue(k, out v) || v == null) return 0;
        try { return Convert.ToInt32(v); } catch (Exception) { return 0; }
    }

    static string Str(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }
}
