// The lookup popup and the toasts, drawn with GDI+ into one per-pixel-alpha window.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

/// <summary>
/// The lookup popup and the toasts. Drawn with GDI+ into a per-pixel-alpha window, styled like the page (static/style.css):
/// square 2px corners, a hairline ink border and a hard offset shadow. The popup is interactive (wheel scrolling, the add-to-Anki
/// buttons, cross-references) and stays until a click outside it (PopupStack watches for that click, and opens nested
/// popups from Japanese inside this one: PopupWindow.Select.cs). Jitendex's structured entries are drawn in PopupWindow.Senses.cs.
/// </summary>
partial class PopupWindow : LayeredForm
{
    static readonly string JpFont = Gfx.Family("Yu Mincho", "MS Mincho", "Yu Gothic UI"), UiFont = Gfx.Family("Segoe UI", "Yu Gothic UI", "Arial"),
        MarkFont = Gfx.Family("Yu Gothic UI", "Yu Gothic", "Meiryo", "MS Gothic");
    // The entry itself (headword, reading, glosses) is in the page's reading face, Noto Serif JP, from static TTFs next to the
    // page's woff2 (scripts/make-popup-fonts.py; the exe is in bin/, beside static/). Labels and chips stay Segoe UI.
    static readonly FontFamily ReadFont = Gfx.PrivateFamily(
        Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "static", "fonts"), "NotoSerifJP-Regular.ttf", "NotoSerifJP-Bold.ttf");

    Palette pal = Palette.Light;
    readonly Timer toastTimer = new Timer { Interval = 1800 }; // how long a toast stays

    // A lookup popup stays until you click outside it. PopupStack watches for that click with raw mouse input, only while a
    // popup is up (OnPinChanged tells it).
    bool up; // a lookup popup is showing (a toast is not one)
    Rectangle pinned;
    /// <summary>Where this popup is in the stack: 0 for a word on screen, n + 1 for a word looked up in popup n.</summary>
    public int Level;
    public Action OnPinChanged;

    // Content: measured once per lookup, painted on every scroll / hover change.
    List<Dictionary<string, object>> entries = new List<Dictionary<string, object>>();
    float u = 1f;
    int cardW, viewH, contentH, scrollY, shadow;
    Point cardOrigin;
    readonly List<Hit> hits = new List<Hit>(); // what can be clicked, in content coordinates; rebuilt by every layout pass
    Hit hover; // the hit under the mouse
    readonly List<Font> fonts = new List<Font>();
    // The popup's type scale, the page's --fs-* tokens (style.css): every font below is one of these sizes.
    const float FsXs = 10.5f, FsS = 12, FsM = 13.5f, FsL = 15, FsXl = 26, FsGlyph = 64;
    Font fTerm, fReading, fBody, fSmall, fSmallBold, fSmallItalic, fLabel, fDict, fTag;
    // Jitendex's parts: sense numbers (①, in Yu Mincho: the Noto subset lacks them), small Japanese, cross-reference terms,
    // example sentences, the forms table's headings and stamps, headword tags.
    Font fNum, fJpSmall, fRef, fExample, fHead, fMark, fBadge;
    readonly StringFormat sfLine = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip };
    readonly StringFormat sfWrap = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoClip };

    /// <summary>The states of an entry's Anki button. CanAdd: a click adds the card; InAnki: a click opens it in Anki.</summary>
    public const int CanAdd = 0, InAnki = 1, Adding = 2, AddFailed = 3;
    /// <summary>Show an add-to-Anki button on each entry.</summary>
    public bool AddEnabled;
    int[] addState = new int[0];
    HashSet<int> openBlocks = new HashSet<int>(); // the drop-downs that are open, by their order in the content
    int blockSeq; // numbers the drop-downs as a pass paints them
    string[] addError = new string[0];
    int popupMaxH;
    // Settings > Dictionary popup: the whole popup scaled (text size), its width, and how much of the screen it may take.
    float sizeK = 1f, widthK = 1f, maxHeightK = 0.6f;
    bool placedAbove; // the popup sits above the word (not enough room below); anchorEdge is then its bottom, else its top
    int anchorEdge;
    public Action<int> OnAdd;
    /// <summary>An entry's card is in Anki and its button was clicked: show it there.</summary>
    public Action<int> OnOpen;

    public PopupWindow() : base(false)
    {
        toastTimer.Tick += delegate { toastTimer.Stop(); HideWindow(); };
        MouseMove += delegate (object s, MouseEventArgs e)
        {
            if (selecting) { DragSelect(e.X - shadow, e.Y - shadow + scrollY); return; }
            HoverAt(e.X - shadow, e.Y - shadow + scrollY);
            if (Scanning != null && Scanning()) ScanAt(e.X - shadow, e.Y - shadow + scrollY);
        };
        MouseUp += delegate { EndSelect(); };
        MouseLeave += delegate { if (hover != null) { hover = null; Cursor = Cursors.Default; Compose(); } };
        MouseDown += delegate (object s, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            Hit h = HitAt(e.X - shadow, e.Y - shadow + scrollY);
            if (h == null) { BeginSelect(e.X - shadow, e.Y - shadow + scrollY); return; }
            if (h.Kind == HitAdd) { int state = AddState(h.Entry); if (state == CanAdd && OnAdd != null) OnAdd(h.Entry); else if (state == InAnki && OnOpen != null) OnOpen(h.Entry); }
            else if (h.Kind == HitRef && OnRef != null) OnRef(h.Term, h.Reading ?? "");
            else if (h.Kind == HitBack && OnBack != null) OnBack();
            else if (h.Kind == HitKanji && OnKanji != null) OnKanji(h.Term);
            else if (h.Kind == HitToggle) { if (!openBlocks.Remove(h.Entry)) openBlocks.Add(h.Entry); Relayout(); }
        };
        MouseWheel += delegate (object s, MouseEventArgs e) { ScrollBy(-e.Delta / 120.0f * 48 * u); };
    }

    // ---- click-off ----
    void Pin(Rectangle bounds)
    {
        pinned = bounds;
        bool was = up;
        up = true;
        if (!was && OnPinChanged != null) OnPinChanged();
    }

    /// <summary>Stop being a lookup popup (no more click-off). Returns whether it was one.</summary>
    bool Unpin()
    {
        bool was = up;
        up = false;
        if (was && OnPinChanged != null) OnPinChanged();
        return was;
    }

    /// <summary>True while a lookup popup is up and this screen point is on it (the hover layer ignores boxes under it).</summary>
    public bool Covers(Point p) { return Showing && pinned.Contains(p); }

    /// <summary>True while a lookup popup is up.</summary>
    public bool Showing { get { return up; } }
    /// <summary>Raised when a lookup popup is dismissed (a click outside it, or a new read).</summary>
    public Action OnDismissed;

    /// <summary>Hides the popup and stops watching for clicks.</summary>
    public override void HideWindow()
    {
        bool was = Unpin();
        base.HideWindow();
        if (was && OnDismissed != null) OnDismissed();
    }

    /// <summary>The popup's size from Settings: text size and max height in percent, width "narrow", "normal" or "wide".</summary>
    public void SetStyle(int sizePct, string width, int maxHeightPct)
    {
        sizeK = Math.Max(50, Math.Min(200, sizePct)) / 100f;
        widthK = width == "narrow" ? 0.8f : width == "wide" ? 1.3f : 1f;
        maxHeightK = Math.Max(20, Math.Min(95, maxHeightPct)) / 100f;
    }

    // ---- toast ----
    /// <summary>A short message by the cursor (`at`), kept on its screen. It replaces any popup and goes away by itself.</summary>
    public void ShowToast(string msg, Point at)
    {
        if (Unpin() && OnDismissed != null) OnDismissed(); // as when a popup is hidden: the free cursor must not stay up
        pal = Theme.Current();
        float k = Gfx.Ui();
        using (var font = new Font(UiFont, 13 * k, FontStyle.Regular, GraphicsUnit.Pixel))
        {
            SizeF size = Gfx.Measure(g => LineSize(g, msg, font));
            int off = (int)(3 * k), w = (int)(size.Width + 32 * k) + off, h = (int)(size.Height + 16 * k) + off;
            using (var bmp = Gfx.TextCanvas(w, h, g =>
            {
                var box = new RectangleF(0, 0, w - off, h - off);
                Gfx.FillRounded(g, pal.Shadow, new RectangleF(off, off, box.Width, box.Height), 2 * k);
                Gfx.FillRounded(g, pal.ToastBg, box, 2 * k);
                Gfx.DrawRounded(g, pal.Line, new RectangleF(0.5f, 0.5f, box.Width - 1, box.Height - 1), 2 * k);
                using (var fg = new SolidBrush(pal.ToastFg)) g.DrawString(msg, font, fg, 16 * k, 8 * k, sfLine);
            }))
            {
                var scr = Screen.FromPoint(at).Bounds;
                Present(bmp, Math.Max(scr.Left, Math.Min(at.X + 16, scr.Right - w)), Math.Min(at.Y + 24, scr.Bottom - h));
            }
        }
        toastTimer.Stop();
        toastTimer.Start();
    }

    // ---- lookup popup ----
    /// <summary>Show words, or (`kanji` not null) a kanji view: the character from each kanji dictionary (PopupWindow.Kanji.cs).</summary>
    public void ShowEntries(List<Dictionary<string, object>> list, List<Dictionary<string, object>> kanji, Rectangle anchor, Rectangle screen)
    {
        toastTimer.Stop();
        pal = Theme.Current();
        entries = kanji != null ? new List<Dictionary<string, object>>() : list;
        kanjiList = kanji;
        u = Gfx.Ui() * sizeK; // every size below goes through u, so the text size scales the whole popup
        shadow = (int)(8 * u);
        cardW = (int)Math.Min(screen.Width - 16, Math.Max(400, Math.Min(560, screen.Width / u * 0.28)) * u * widthK);
        MakeFonts();
        addState = new int[entries.Count]; // a fresh lookup: every button starts as CanAdd
        openBlocks.Clear();
        addError = new string[entries.Count];
        ClearSelection();
        mark = null; // a new word: nothing in it has a popup open above it yet
        ResetScan();
        contentH = MeasureContent();
        int maxH = (int)(screen.Height * maxHeightK);
        string capH = Environment.GetEnvironmentVariable("FIREFLY_DEBUG_MAXH"); // test only: force a short popup so scrolling can be exercised
        if (capH != null) maxH = (int)(int.Parse(capH) * u);
        // Below the word whenever a useful amount fits there (it scrolls), so the line being read stays visible and the popup
        // does not jump from below to above as you scan; above only when the space below is too small and there is more above.
        int gap = (int)(6 * u);
        int below = screen.Bottom - 8 - (anchor.Bottom + gap), above = anchor.Top - gap - (screen.Top + 8);
        int useful = Math.Min(Math.Min(contentH, maxH), (int)(200 * u));
        placedAbove = below < useful && above > below;
        anchorEdge = placedAbove ? anchor.Top - gap : anchor.Bottom + gap;
        popupMaxH = Math.Max((int)(60 * u), Math.Min(maxH, placedAbove ? above : below));
        scrollY = 0; hover = null; Cursor = Cursors.Default;
        cardOrigin = new Point(Math.Max(screen.Left + 8, Math.Min(anchor.Left, screen.Right - cardW - 8)), anchorEdge);
        Place();
        if (Environment.GetEnvironmentVariable("FIREFLY_DEBUG_CAPTURE") != null)
            Console.Error.WriteLine("popup: " + entries.Count + " entries, card " + cardW + "x" + viewH + " (content " + contentH + ") at " + cardOrigin.X + "," + cardOrigin.Y + ", ui " + u);
    }

    /// <summary>Change one entry's Anki button (adding, in Anki, failed) and redraw. A message takes a line under the entry.</summary>
    public void SetAddState(int i, int state, string error)
    {
        if (i < 0 || i >= addState.Length) return;
        addState[i] = state;
        addError[i] = error;
        Relayout();
    }

    /// <summary>The state of entry i's Anki button (CanAdd when there is no such entry).</summary>
    int AddState(int i) { return i >= 0 && i < addState.Length ? addState[i] : CanAdd; }

    /// <summary>Re-measure the content after a change and redraw the visible popup (no-op when it is not up).</summary>
    void Relayout()
    {
        if (!Showing) return;
        ClearSelection();
        contentH = MeasureContent();
        Place();
    }

    /// <summary>
    /// Size the card to its content (up to popupMaxH; it scrolls past that), keep it against the word (above it, it grows
    /// upwards, away from the word), watch for the click that dismisses it, and draw it.
    /// </summary>
    void Place()
    {
        viewH = Math.Min(contentH, popupMaxH);
        scrollY = Math.Min(scrollY, Math.Max(0, contentH - viewH));
        cardOrigin = new Point(cardOrigin.X, placedAbove ? anchorEdge - viewH : anchorEdge);
        Pin(new Rectangle(cardOrigin, new Size(cardW, viewH)));
        Compose();
    }

    int MeasureContent() { return Gfx.Measure(g => PaintContent(g, false)); }

    /// <summary>The size of one unwrapped line of text.</summary>
    SizeF LineSize(Graphics g, string s, Font f) { return g.MeasureString(s, f, 100000, sfLine); }

    void MakeFonts()
    {
        foreach (var f in fonts) f.Dispose();
        fonts.Clear();
        widths.Clear(); // measured with the old fonts
        fTerm = Read(FsXl, FontStyle.Bold, JpFont);
        fReading = Read(FsM, FontStyle.Regular, JpFont);
        fBody = Read(FsM, FontStyle.Regular, UiFont);
        fSmall = Make(UiFont, FsS, FontStyle.Regular);
        fSmallItalic = Make(UiFont, FsS, FontStyle.Italic); // how the word was reached (.infl)
        fLabel = Make(UiFont, FsXs, FontStyle.Italic); // a sense box's label (.xl)
        fDict = Make(UiFont, FsXs, FontStyle.Regular); // the dictionary's name (.dict)
        fSmallBold = Make(UiFont, FsS, FontStyle.Bold);
        fTag = Make(UiFont, FsS, FontStyle.Bold);
        fNum = Make(JpFont, FsM, FontStyle.Regular);
        fJpSmall = Read(FsS, FontStyle.Regular, JpFont);
        fRef = Read(FsL, FontStyle.Bold, JpFont);
        fExample = Read(FsM, FontStyle.Regular, JpFont); // a step under the gloss it illustrates
        fHead = Read(FsL, FontStyle.Regular, JpFont);
        fMark = Make(MarkFont, FsXs, FontStyle.Bold);
        fBadge = Make(UiFont, FsS, FontStyle.Bold);
        MakeKanjiFonts();
    }

    Font Make(string family, float px, FontStyle style)
    {
        var f = new Font(family, px * u, style, GraphicsUnit.Pixel);
        fonts.Add(f);
        return f;
    }

    /// <summary>The reading face (Noto Serif JP) at `px`, or `fallback` when its files are missing.</summary>
    Font Read(float px, FontStyle style, string fallback)
    {
        if (ReadFont == null) return Make(fallback, px, style);
        var f = new Font(ReadFont, px * u, style, GraphicsUnit.Pixel);
        fonts.Add(f);
        return f;
    }

    void ScrollBy(float dy)
    {
        int max = Math.Max(0, contentH - viewH);
        int next = Math.Max(0, Math.Min(max, (int)(scrollY + dy)));
        if (next == scrollY || !Showing) return;
        scrollY = next;
        Compose();
    }

    Hit HitAt(int cx, int cy)
    {
        foreach (var h in hits) if (h.R.Contains(cx, cy)) return h;
        return null;
    }

    void HoverAt(int cx, int cy)
    {
        Hit h = HitAt(cx, cy);
        bool clickable = h != null && (h.Kind != HitAdd || AddState(h.Entry) == CanAdd || AddState(h.Entry) == InAnki);
        Cursor = clickable ? Cursors.Hand : h == null && OverText(new PointF(cx, cy)) ? Cursors.IBeam : Cursors.Default;
        if (h == null ? hover == null : h.Same(hover)) return;
        hover = h;
        Compose();
    }

    /// <summary>Draw the card (offset shadow, square body, the visible slice of the content, scrollbar) and show it.</summary>
    void Compose()
    {
        int W = cardW + 2 * shadow, H = viewH + 2 * shadow;
        using (var bmp = Gfx.TextCanvas(W, H, g =>
        {
            float off = 3 * u, rad = 2 * u;
            var card = new RectangleF(shadow, shadow, cardW, viewH);
            Gfx.FillRounded(g, pal.Shadow, new RectangleF(card.X + off, card.Y + off, card.Width, card.Height), rad);
            using (var body = Gfx.Rounded(card, rad))
            using (var page = new SolidBrush(pal.Page))
            {
                g.FillPath(page, body);
                g.SetClip(body);
                g.TranslateTransform(shadow, shadow - scrollY);
                PaintContent(g, true);
                g.ResetTransform();
                g.ResetClip();
                using (var edge = new Pen(pal.Line, 1)) g.DrawPath(edge, body);
            }
            if (contentH > viewH)
            {
                float th = Math.Max(24 * u, viewH * (float)viewH / contentH);
                float ty = shadow + scrollY * (viewH - th - 8 * u) / (contentH - viewH) + 4 * u;
                using (var b = new SolidBrush(pal.Thumb)) g.FillRectangle(b, shadow + cardW - 7 * u, ty, 3 * u, th);
            }
        })) Present(bmp, cardOrigin.X - shadow, cardOrigin.Y - shadow);
    }

    /// <summary>Lay the entries out top to bottom, drawing as it goes when asked. Returns the content height.</summary>
    int PaintContent(Graphics g, bool draw)
    {
        float pad = 16 * u, inner = cardW - 2 * pad, y = pad - 7 * u;
        hits.Clear();
        blockSeq = 0;
        recording = draw;
        if (draw) textRuns.Clear();
        using (var ink = new SolidBrush(pal.Ink)) using (var ink2 = new SolidBrush(pal.Ink2)) using (var muted = new SolidBrush(pal.Muted))
        using (var rule = new Pen(pal.Hair, 1))
        {
            if (BackTo != null) y = PaintBackRow(g, y, pad, draw);
            if (kanjiList != null) y = PaintKanji(g, y, pad, inner, draw) + 4 * u;
            for (int e = 0; e < entries.Count; e++)
            {
                var en = entries[e];
                if (e > 0)
                {
                    y += 8 * u;
                    if (draw) g.DrawLine(rule, pad, y, cardW - pad, y);
                    y += 10 * u;
                }
                object[] sections = Dict.Arr(en, "sections");
                bool merged = sections != null && sections.Length > 1; // one headword from several dictionaries
                y = PaintHeadword(g, en, e, merged ? "" : Dict.Str(en, "dict"), y, pad, inner, draw);
                if (merged)
                {
                    // Each dictionary under its own labelled band, its senses numbered from 1.
                    foreach (object so in sections)
                    {
                        var sec = so as Dictionary<string, object>;
                        if (sec == null) continue;
                        y = PaintSectionLabel(g, Dict.Str(sec, "dict"), y, pad, inner, draw);
                        y = PaintBody(g, sec, y, pad, inner, draw, muted, ink, ink2);
                    }
                }
                else y = PaintBody(g, en, y, pad, inner, draw, muted, ink, ink2);
                y += 4 * u;
            }
        }
        return (int)(y + pad - 4 * u);
    }

    /// <summary>Reached through a cross-reference or a headword's kanji: a row back to the view before. Returns the y below it.</summary>
    float PaintBackRow(Graphics g, float y, float pad, bool draw)
    {
        using (var ink = new SolidBrush(pal.Ink)) using (var ink2 = new SolidBrush(pal.Ink2))
        {
            string back = "← " + BackTo;
            var r = new RectangleF(pad, y, TextW(g, back, fSmallBold) + 4 * u, 20 * u);
            bool hot = hover != null && hover.Kind == HitBack;
            if (draw)
            {
                g.DrawString(back, fSmallBold, hot ? ink : ink2, pad, y + 2 * u, sfLine);
                if (hot) using (var pen = new Pen(pal.Ink, 1)) g.DrawLine(pen, pad, y + 18 * u, pad + r.Width - 4 * u, y + 18 * u);
            }
            hits.Add(new Hit { R = r, Kind = HitBack, Entry = -1 });
            return y + 26 * u;
        }
    }

    /// <summary>
    /// Entry `e`'s headword: its reading tucked close above it (like furigana) when the two differ, its pitch accent to its right
    /// when that fits, `dict` (a single dictionary's name; empty for a merged entry) and the Anki button top right, its tags below,
    /// and an Anki error under those. Returns the y below it.
    /// </summary>
    float PaintHeadword(Graphics g, Dictionary<string, object> en, int e, string dict, float y, float pad, float inner, bool draw)
    {
        using (var ink = new SolidBrush(pal.Ink)) using (var ink2 = new SolidBrush(pal.Ink2)) using (var muted = new SolidBrush(pal.Muted))
        using (var red = new SolidBrush(pal.Red)) using (var penPitch = new Pen(pal.Red, 1.5f * u))
        {
            string term = Dict.Str(en, "term"), reading = Dict.Str(en, "reading");
            bool hasReading = reading.Length > 0 && reading != term;
            var runs = hasReading ? FuriganaRuns(en) : null; // a reading over each kanji run instead of over the whole word
            var ts = LineSize(g, term, fTerm);
            float termW = ts.Width, termH = ts.Height, readingW = 0, readingH = 0;
            if (hasReading)
            {
                var rs = LineSize(g, reading, fReading);
                readingW = rs.Width; readingH = rs.Height;
            }
            float headW = Math.Max(termW, readingW);
            if (runs != null)
            {
                headW = 0;
                foreach (string[] run in runs) headW += RunWidth(g, run);
            }
            float termY = hasReading ? y + readingH - 4 * u : y;
            if (draw)
            {
                drawingHeadword = true;
                if (runs != null) DrawFurigana(g, runs, pad, y, termY, ink, ink2);
                else
                {
                    if (hasReading) Txt(g, reading, fReading, ink2, pad + (headW - readingW) / 2, y, sfLine);
                    Txt(g, term, fTerm, ink, pad + (headW - termW) / 2, termY, sfLine);
                }
                drawingHeadword = false;
            }
            // Its kanji as links to their kanji view, where each was drawn (DrawFurigana centres a run's text in its run).
            if (runs != null)
            {
                float rx = pad;
                foreach (string[] run in runs)
                {
                    float w = RunWidth(g, run);
                    KanjiHits(g, run[0], rx + (w - TextW(g, run[0], fTerm)) / 2, termY, termH, draw);
                    rx += w;
                }
            }
            else KanjiHits(g, term, pad + (headW - termW) / 2, termY, termH, draw);
            float right = cardW - pad;
            if (AddEnabled)
            {
                var button = new Rectangle((int)(right - 26 * u), (int)(y + 2 * u), (int)(26 * u), (int)(26 * u));
                hits.Add(new Hit { R = button, Kind = HitAdd, Entry = e });
                if (draw) DrawAddButton(g, button, e);
                right = button.Left - 8 * u;
            }
            float dictLeft = right;
            if (dict.Length > 0)
            {
                var ds = LineSize(g, dict, fDict);
                if (pad + headW + 16 * u + ds.Width < right)
                {
                    dictLeft = right - ds.Width;
                    if (draw) Txt(g, dict, fDict, muted, dictLeft, y + 4 * u, sfLine);
                }
            }

            // After the headword: its tags (★ common, rarely used form…) and how it was reached (inflections, an old spelling),
            // on a row of their own under the headword.
            var pieces = MetaPieces(g, en);
            float metaX = pad + headW + 12 * u;
            // Pitch accent sits right after the headword on its line when it fits, else on a line of its own below.
            var pitchPos = PitchPositions(en);
            var pitchMorae = Morae(reading.Length > 0 ? reading : term);
            float pitchW = pitchPos.Count > 0 ? PitchWidth(g, pitchMorae, pitchPos.Count) : 0;
            bool pitchInline = pitchW > 0 && metaX + pitchW <= (hasReading ? right : dictLeft - 12 * u);
            if (pitchInline && draw) DrawPitch(g, pitchMorae, pitchPos, metaX, termY + termH - 24 * u + 3 * u, ink, penPitch);
            y = termY + termH - (ReadFont != null ? 2 : 6) * u; // a little of the line box's descent (deep in Yu Mincho) is spare
            if (pieces.Count > 0) y = DrawPieces(g, pieces, pad, pad + inner, pad, y + 4 * u, draw);
            if (pitchW > 0 && !pitchInline)
            {
                if (draw) DrawPitch(g, pitchMorae, pitchPos, pad, y + 3 * u, ink, penPitch);
                y += PitchHeight(g) + 6 * u;
            }
            if (e < addError.Length && !string.IsNullOrEmpty(addError[e])) // adding failed, or opening the card did
            {
                var es = g.MeasureString(addError[e], fSmall, (int)(inner - 34 * u), sfWrap);
                if (draw) Txt(g, addError[e], fSmall, red, new RectangleF(pad, y + 2 * u, inner - 34 * u, es.Height + 4 * u), sfWrap);
                y += es.Height + 4 * u;
            }
            return y + 2 * u;
        }
    }

    /// <summary>An entry's (or one dictionary's section's) senses: Jitendex's structure when it has one, else numbered glosses.</summary>
    float PaintBody(Graphics g, Dictionary<string, object> part, float y, float pad, float inner, bool draw, Brush muted, Brush ink, Brush ink2)
    {
        object[] senses = Dict.Arr(part, "senses");
        if (senses != null && senses.Length > 0)
        {
            object forms;
            part.TryGetValue("forms", out forms);
            return PaintRichSenses(g, senses, forms as Dictionary<string, object>, y, pad, inner, draw);
        }
        object[] gl = Dict.Arr(part, "glosses");
        if (gl != null) y = PaintSenses(g, gl, y, pad, inner, draw, muted, ink);
        object[] blocks = Dict.Arr(part, "blocks");
        return blocks != null ? PaintBlocks(g, blocks, y, pad, inner, draw, ink2) : y;
    }

    /// <summary>Drop-downs (a dictionary's collapsible cards, e.g. Bunpro): a titled row that opens to its lines when clicked.</summary>
    float PaintBlocks(Graphics g, object[] blocks, float y, float pad, float inner, bool draw, Brush ink2)
    {
        foreach (object bo in blocks)
        {
            var b = bo as Dictionary<string, object>;
            if (b == null) continue;
            int id = blockSeq++;
            bool open = openBlocks.Contains(id);
            bool hot = hover != null && hover.Kind == HitToggle && hover.Entry == id;
            float rowH = 22 * u;
            y += 5 * u;
            var row = new RectangleF(pad, y, inner, rowH);
            hits.Add(new Hit { R = row, Kind = HitToggle, Entry = id });
            float bodyH = 0;
            var lines = new List<string>();
            var heights = new List<float>();
            if (open)
            {
                object[] ls = Dict.Arr(b, "lines");
                if (ls != null)
                    foreach (object lo in ls)
                    {
                        string line = Dict.Text(lo);
                        float h = g.MeasureString(line, fSmall, (int)(inner - 16 * u), sfWrap).Height + 3 * u;
                        lines.Add(line);
                        heights.Add(h);
                        bodyH += h;
                    }
                bodyH += 6 * u;
            }
            if (draw)
            {
                using (var edge = new Pen(pal.Hair, 1)) g.DrawRectangle(edge, row.X, row.Y, row.Width, rowH + bodyH);
                using (var bar = new SolidBrush(pal.BoxInfo)) g.FillRectangle(bar, row.X, row.Y, 2 * u, rowH + bodyH);
                if (hot) using (var tint = new SolidBrush(pal.HlSoft)) g.FillRectangle(tint, row.X + 2 * u, row.Y + 1, row.Width - 2 * u - 1, rowH - 1);
                using (var label = new SolidBrush(pal.BoxInfo))
                {
                    g.DrawString(open ? "▾" : "▸", fSmall, label, row.X + 8 * u, row.Y + 3 * u, sfLine);
                    Txt(g, Dict.Str(b, "summary"), fSmallBold, label, row.X + 24 * u, row.Y + 3 * u, sfLine);
                }
            }
            float by = row.Y + rowH + 3 * u;
            for (int i = 0; i < lines.Count; i++)
            {
                if (draw) Txt(g, lines[i], fSmall, ink2, new RectangleF(pad + 8 * u, by, inner - 16 * u, heights[i]), sfWrap);
                by += heights[i];
            }
            y += rowH + bodyH;
        }
        return y + 2 * u;
    }

    /// <summary>The band that opens one dictionary's part of a merged entry: a tinted strip with an ink bar and the dictionary's name.</summary>
    float PaintSectionLabel(Graphics g, string name, float y, float pad, float inner, bool draw)
    {
        y += 6 * u;
        float h = 20 * u;
        if (draw)
        {
            using (var band = new SolidBrush(pal.Band)) g.FillRectangle(band, pad - 6 * u, y, inner + 12 * u, h);
            using (var bar = new SolidBrush(pal.Line)) g.FillRectangle(bar, pad - 6 * u, y, 2 * u, h);
            using (var text = new SolidBrush(pal.Ink2)) Txt(g, name, fSmallBold, text, pad + 2 * u, y + 3 * u, sfLine);
        }
        return y + h + 4 * u;
    }

    /// <summary>Numbered senses, each with its tag chips on a row above it. Returns the y below them.</summary>
    float PaintSenses(Graphics g, object[] glosses, float y, float pad, float inner, bool draw, Brush muted, Brush ink)
    {
        int n = 0;
        foreach (object o in glosses)
        {
            n++;
            string gloss = Dict.Text(o), tags = "", text = gloss;
            if (gloss.StartsWith("["))
            {
                int close = gloss.IndexOf(']');
                if (close > 0) { tags = gloss.Substring(1, close - 1); text = gloss.Substring(close + 1).TrimStart(); }
            }
            float tx = pad + 24 * u;
            if (tags.Length > 0)
            {
                // Tag chips in Jitendex's colours (part of speech, misc, field, dialect) on a row of their own, flush left with
                // the sense numbers.
                var chips = new List<Run>();
                foreach (string raw in tags.Split(new string[] { ", " }, StringSplitOptions.RemoveEmptyEntries))
                {
                    string tag;
                    Color c = Palette.TagKind(raw, out tag);
                    chips.Add(Chip(tag, c, Palette.OnTag));
                }
                y = Flow(g, chips, pad, pad + inner, pad, y, 20 * u, draw);
            }
            var size = g.MeasureString(text, fBody, (int)(inner - 24 * u), sfWrap);
            if (draw)
            {
                g.DrawString(SenseNumber(n), fNum, muted, pad, y + Ascent(fBody) - Ascent(fNum), sfLine); // on the gloss's first baseline
                Txt(g, text, fBody, ink, new RectangleF(tx, y, inner - 24 * u, size.Height + 4 * u), sfWrap);
            }
            y += size.Height + 3 * u;
        }
        return y;
    }

    /// <summary>A square key: "+" to add, a spinner while adding, an arrow that opens the card once it is in Anki, a cross if
    /// adding failed.</summary>
    void DrawAddButton(Graphics g, Rectangle r, int i)
    {
        int state = AddState(i);
        bool hot = (state == CanAdd || state == InAnki) && hover != null && hover.Kind == HitAdd && hover.Entry == i;
        // As the page's .anki-add: outlined; "+" filled with --primary under the mouse; the arrow green, filled green (its
        // colours swapped) under the mouse; red, on a wash, if it failed.
        Color fill = !hot ? pal.Page : state == InAnki ? pal.Ok : pal.Primary;
        Color edge = state == InAnki ? pal.Ok : state == AddFailed ? pal.Red : hot ? pal.Primary : pal.Line;
        Color glyph = state == InAnki ? (hot ? pal.Page : pal.Ok) : state == AddFailed ? pal.Red : hot ? pal.OnPrimary : pal.Ink;
        var key = new RectangleF(r.X + 0.5f, r.Y + 0.5f, r.Width - 1, r.Height - 1);
        Gfx.FillRounded(g, fill, key, 2 * u);
        if (state == AddFailed) Gfx.FillRounded(g, pal.RedWash, key, 2 * u);
        Gfx.DrawRounded(g, edge, key, 2 * u);
        using (var pen = new Pen(glyph, Math.Max(1.5f, 1.8f * u)) { StartCap = LineCap.Square, EndCap = LineCap.Square, LineJoin = LineJoin.Miter })
        {
            float cx = r.X + r.Width / 2f, cy = r.Y + r.Height / 2f, k = 5.5f * u;
            if (state == InAnki) // an arrow up and to the right, as the page's OPEN_ICON
            {
                g.DrawLine(pen, cx - k * 0.7f, cy + k * 0.7f, cx + k * 0.7f, cy - k * 0.7f);
                g.DrawLines(pen, new PointF[] { new PointF(cx - k * 0.1f, cy - k * 0.7f), new PointF(cx + k * 0.7f, cy - k * 0.7f), new PointF(cx + k * 0.7f, cy + k * 0.1f) });
            }
            else if (state == Adding) { g.DrawArc(pen, cx - k * 0.8f, cy - k * 0.8f, k * 1.6f, k * 1.6f, 0, 270); }
            else if (state == AddFailed) { g.DrawLine(pen, cx - k * 0.6f, cy - k * 0.6f, cx + k * 0.6f, cy + k * 0.6f); g.DrawLine(pen, cx + k * 0.6f, cy - k * 0.6f, cx - k * 0.6f, cy + k * 0.6f); }
            else { g.DrawLine(pen, cx - k, cy, cx + k, cy); g.DrawLine(pen, cx, cy - k, cx, cy + k); }
        }
    }
}
