// Blueberry desktop overlay helper (compiled with the .NET Framework csc.exe that ships with Windows).
//
// Hold the overlay key: the screen under the cursor is read, and a transparent, click-through, always-on-top window gets
// invisible hover boxes exactly over the recognized characters. Pointing at one asks the server for a dictionary lookup
// and shows a popup, which stays until you click outside it. Also owns the global hotkeys and screen capture. Event driven:
// the only timers are a short poll for the key release (while held) and a one-shot dwell timer (while hovering a word);
// the only mouse hooks are the hover one (while held) and the click-off one (while a popup is up).
//
// Protocol: one JSON object per line on stdin/stdout (see src/server/overlay.ts for the other side).
//   -> server: {type:"ocr",img,scale,seq} {type:"describe",jpeg} {type:"lookup",id,q} {type:"seen",term,reading,gloss} {type:"log",msg}
//              {type:"ankiCheck",id,items:[{term,reading}]} {type:"anki",id,card:{entry,sentence,start,len,image}}
//   <- server: {type:"hotkeys",hotkeys:{...}} (the helper uses describe and toggleOverlay)
//              {type:"boxes",scale,seq,lines:[{chars:[{c,x,y,w,h}]}]} {type:"lookupResult",id,length,entries:[…]}
//              {type:"toast",msg} {type:"theme",mode:"light|dark|auto"} {type:"freeCursor",mode:"auto|always|off"} {type:"readHeight",px} {type:"ankiConfig",enabled} {type:"ankiChecked",id,canAdd:[bool]} {type:"ankiResult",id,ok,error}
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class Native
{
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
    public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
    [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hook, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] public static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT pptDst, ref SIZE psize,
        IntPtr src, ref POINT pptSrc, int key, ref BLENDFUNCTION blend, int flags);
    [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential)] public struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] public struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize, flags; public IntPtr hCursor; public POINT pt; }
    [DllImport("user32.dll")] public static extern bool ClipCursor(IntPtr rect);
    [DllImport("user32.dll")] public static extern bool GetClipCursor(out RECT r);
    [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO ci);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
}

/// <summary>Per-pixel-alpha window that never takes focus. Pixels with alpha 0 let clicks through to the game.</summary>
class LayeredForm : Form
{
    readonly bool clickThrough;
    public bool Excluded; // hidden from screen capture when Windows allows it (best effort; not required)

    public LayeredForm(bool clickThrough)
    {
        this.clickThrough = clickThrough;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        var unused = Handle; // force handle creation now
        // BLUEBERRY_DEBUG_CAPTURE=1 keeps the overlay visible to screenshots (for testing it).
        Excluded = Environment.GetEnvironmentVariable("BLUEBERRY_DEBUG_CAPTURE") == null && Native.SetWindowDisplayAffinity(Handle, 0x11);
        using (var blank = new Bitmap(1, 1, PixelFormat.Format32bppPArgb)) Present(blank, -32000, -32000, false);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x00080000 | 0x00000008 | 0x00000080 | 0x08000000; // LAYERED | TOPMOST | TOOLWINDOW | NOACTIVATE
            if (clickThrough) cp.ExStyle |= 0x00000020; // TRANSPARENT
            return cp;
        }
    }

    public void Present(Bitmap bmp, int x, int y) { Present(bmp, x, y, true); }

    void Present(Bitmap bmp, int x, int y, bool show)
    {
        IntPtr screenDc = Native.GetDC(IntPtr.Zero);
        IntPtr memDc = Native.CreateCompatibleDC(screenDc);
        IntPtr hBmp = bmp.GetHbitmap(Color.FromArgb(0));
        IntPtr old = Native.SelectObject(memDc, hBmp);
        var size = new Native.SIZE { cx = bmp.Width, cy = bmp.Height };
        var src = new Native.POINT();
        var dst = new Native.POINT { x = x, y = y };
        var blend = new Native.BLENDFUNCTION { BlendOp = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
        Native.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, 2);
        Native.SelectObject(memDc, old);
        Native.DeleteObject(hBmp);
        Native.DeleteDC(memDc);
        Native.ReleaseDC(IntPtr.Zero, screenDc);
        if (!show) return;
        Native.ShowWindow(Handle, 4); // SW_SHOWNOACTIVATE
        Native.SetWindowPos(Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // NOSIZE|NOMOVE|NOACTIVATE
    }

    public void HideWindow() { Native.ShowWindow(Handle, 0); }
}

class Box { public string C; public int X, Y, W, H, Line; }

/// <summary>The invisible hover layer over the game's text.</summary>
class TextLayer : LayeredForm
{
    public readonly List<Box> Flat = new List<Box>();
    public Rectangle Area;
    public int Hover = -1, HoverLen = 0;
    public Action<int> OnHover;
    /// <summary>Screen points where hover is ignored (the lookup popup sits over the text, and the mouse has to cross it).</summary>
    public Func<Point, bool> Ignore;
    /// <summary>True only while the overlay key is held. Boxes are kept while hidden, so the next hold shows them.</summary>
    public bool Held;

    // The window itself is click-through (WS_EX_TRANSPARENT); hover is detected with a low-level mouse hook that is
    // installed only while boxes are on screen. The callback just hit-tests and posts to the UI thread.
    readonly Native.HookProc hookProc;
    IntPtr hook = IntPtr.Zero;
    int lastHit = -1;

    public TextLayer() : base(true) { hookProc = MouseHook; }

    public bool HasBoxes { get { return Flat.Count > 0; } }

    public void SetBoxes(Rectangle area, List<Box> boxes)
    {
        Area = area;
        Flat.Clear();
        Flat.AddRange(boxes);
        Hover = -1; HoverLen = 0; lastHit = -1;
        Redraw();
        if (Held) HoverUnderCursor();
    }

    IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && (int)wParam == 0x200) // WM_MOUSEMOVE
        {
            var info = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
            if (Ignore != null && Ignore(new Point(info.pt.x, info.pt.y))) return Native.CallNextHookEx(hook, nCode, wParam, lParam);
            int i = HitTest(info.pt.x - Area.X, info.pt.y - Area.Y);
            if (i != lastHit)
            {
                lastHit = i;
                BeginInvoke(new Action(delegate { if (OnHover != null) OnHover(i); }));
            }
        }
        return Native.CallNextHookEx(hook, nCode, wParam, lParam);
    }

    void SetHook(bool on)
    {
        if (on && hook == IntPtr.Zero)
            hook = Native.SetWindowsHookEx(14, hookProc, Native.GetModuleHandle(null), 0); // WH_MOUSE_LL
        else if (!on && hook != IntPtr.Zero) { Native.UnhookWindowsHookEx(hook); hook = IntPtr.Zero; }
    }

    /// <summary>Only the highlighted word is drawn, into a small bitmap at its own position: the area is a whole screen.</summary>
    public void Redraw()
    {
        if (!Held || Flat.Count == 0 || Area.Width <= 0) { SetHook(false); HideWindow(); return; }
        SetHook(true);
        int end = Math.Min(Hover + HoverLen, Flat.Count);
        if (Hover < 0 || HoverLen <= 0) { HideWindow(); return; }
        var u = new Rectangle(Flat[Hover].X, Flat[Hover].Y, Flat[Hover].W, Flat[Hover].H);
        for (int i = Hover + 1; i < end; i++) u = Rectangle.Union(u, new Rectangle(Flat[i].X, Flat[i].Y, Flat[i].W, Flat[i].H));
        using (var bmp = new Bitmap(u.Width, u.Height, PixelFormat.Format32bppPArgb))
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            using (var hl = new SolidBrush(Color.FromArgb(125, 255, 225, 77))) // the highlighter
            using (var line = new Pen(Color.FromArgb(235, 232, 176, 0), 2))
            {
                for (int i = Hover; i < end; i++)
                {
                    var r = new RectangleF(Flat[i].X - u.X, Flat[i].Y - u.Y, Flat[i].W, Flat[i].H);
                    g.FillRectangle(hl, r);
                    g.DrawLine(line, r.Left, r.Bottom - 1, r.Right, r.Bottom - 1);
                }
            }
            Present(bmp, Area.X + u.X, Area.Y + u.Y);
        }
    }

    int HitTest(int x, int y)
    {
        for (int i = 0; i < Flat.Count; i++)
        {
            var b = Flat[i];
            if (x >= b.X && x < b.X + b.W && y >= b.Y && y < b.Y + b.H) return i;
        }
        return -1;
    }

    /// <summary>Hide the boxes and stop watching the mouse.</summary>
    public void Clear()
    {
        Flat.Clear(); Hover = -1; HoverLen = 0; lastHit = -1;
        SetHook(false);
        HideWindow();
    }

    /// <summary>The mouse may already be resting on a box, and no WM_MOUSEMOVE will announce it.</summary>
    public void HoverUnderCursor()
    {
        var p = Cursor.Position;
        int i = HitTest(p.X - Area.X, p.Y - Area.Y);
        if (i >= 0 && i != lastHit) { lastHit = i; if (OnHover != null) OnHover(i); }
    }

    public void Conceal()
    {
        Held = false;
        Hover = -1; HoverLen = 0; lastHit = -1;
        SetHook(false);
        HideWindow();
    }
}

static class Gfx
{
    /// <summary>System DPI as a multiplier (1.0 at 96 DPI). The helper is system-DPI aware, so this matches physical pixels.</summary>
    public static float Ui()
    {
        try { return Native.GetDpiForSystem() / 96f; } catch (EntryPointNotFoundException) { return 1f; }
    }

    public static GraphicsPath Rounded(RectangleF r, float rad)
    {
        var p = new GraphicsPath();
        float d = Math.Max(0.01f, rad * 2);
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    /// <summary>First installed family from the list, so a missing font falls back to the next instead of GDI+'s default.</summary>
    public static string Family(params string[] names)
    {
        foreach (var n in names)
            foreach (var f in FontFamily.Families)
                if (string.Equals(f.Name, n, StringComparison.OrdinalIgnoreCase)) return f.Name;
        return names[names.Length - 1];
    }

    /// <summary>
    /// Tally marks for n (gates of five: four strokes crossed by a diagonal; from ten up a single gate, with the number drawn by the
    /// caller). Returns the width used; draws only when asked, so it can be used to measure.
    /// </summary>
    public static float Tally(Graphics g, int n, float x, float y, float h, Color c, float lw, bool draw)
    {
        int gates = n >= 10 ? 1 : n / 5, rem = n >= 10 ? 0 : n % 5;
        float s = Math.Max(3f, h * 0.3f), cx = x;
        using (var pen = new Pen(c, lw))
        {
            pen.StartCap = LineCap.Flat; pen.EndCap = LineCap.Flat;
            for (int k = 0; k < gates; k++)
            {
                if (draw)
                {
                    for (int i = 0; i < 4; i++) g.DrawLine(pen, cx + i * s, y, cx + i * s, y + h);
                    g.DrawLine(pen, cx - s * 0.5f, y + h * 0.78f, cx + 3 * s + s * 0.5f, y + h * 0.22f);
                }
                cx += 3 * s + s * 1.7f;
            }
            for (int i = 0; i < rem; i++)
            {
                if (draw) g.DrawLine(pen, cx, y, cx, y + h);
                cx += s;
            }
        }
        return cx - x;
    }
}

/// <summary>Colours of the popup and toasts: the same values as the CSS tokens in static/style.css (keep them in step).</summary>
class Palette
{
    public Color Page, Ink, Ink2, Muted, Line, Hair, Red, Hl, Ok, ToastBg, ToastFg, Shadow;

    public static readonly Palette Light = new Palette
    {
        Page = Color.FromArgb(247, 239, 225), Ink = Color.FromArgb(58, 40, 30), Ink2 = Color.FromArgb(92, 69, 53), Muted = Color.FromArgb(125, 102, 83),
        Line = Color.FromArgb(58, 40, 30), Hair = Color.FromArgb(217, 200, 174), Red = Color.FromArgb(168, 57, 43), Hl = Color.FromArgb(240, 195, 106),
        Ok = Color.FromArgb(74, 122, 53), ToastBg = Color.FromArgb(58, 40, 30), ToastFg = Color.FromArgb(247, 239, 225), Shadow = Color.FromArgb(46, 58, 40, 30)
    };

    public static readonly Palette Dark = new Palette
    {
        Page = Color.FromArgb(42, 30, 24), Ink = Color.FromArgb(241, 229, 211), Ink2 = Color.FromArgb(207, 191, 168), Muted = Color.FromArgb(163, 144, 120),
        Line = Color.FromArgb(140, 119, 99), Hair = Color.FromArgb(67, 52, 41), Red = Color.FromArgb(232, 138, 120), Hl = Color.FromArgb(229, 180, 90),
        Ok = Color.FromArgb(155, 194, 122), ToastBg = Color.FromArgb(58, 43, 34), ToastFg = Color.FromArgb(241, 229, 211), Shadow = Color.FromArgb(150, 0, 0, 0)
    };
}

/// <summary>Light or dark, as chosen in the page (light / dark / auto). Auto follows Windows' "app mode" setting, read when a popup is shown.</summary>
static class Theme
{
    public static string Mode = "auto";

    public static Palette Current() { return IsLight() ? Palette.Light : Palette.Dark; }

    static bool IsLight()
    {
        if (Mode == "light") return true;
        if (Mode == "dark") return false;
        try
        {
            object v = Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
            return v == null || Convert.ToInt32(v) != 0;
        }
        catch (Exception) { return true; }
    }
}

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
    Font fTerm, fReading, fBody, fSmall, fSmallItalic;
    readonly StringFormat sfLine = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip };
    readonly StringFormat sfWrap = new StringFormat(StringFormat.GenericTypographic) { FormatFlags = StringFormatFlags.NoClip };

    /// <summary>Show an add-to-Anki button on each entry. AddState: 0 can add, 1 already in Anki, 2 adding, 3 failed.</summary>
    public bool AddEnabled;
    public int[] AddState = new int[0];
    public string[] AddError = new string[0];
    int popupMaxH;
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
        popupMaxH = maxH;
        viewH = Math.Min(contentH, maxH);
        scrollY = 0; hoverButton = -1; Cursor = Cursors.Default;
        int x = Math.Max(screen.Left + 8, Math.Min(anchor.Left, screen.Right - cardW - 8));
        int y = anchor.Bottom + (int)(6 * u);
        if (y + viewH > screen.Bottom - 8) y = Math.Max(screen.Top + 8, anchor.Top - viewH - (int)(6 * u));
        cardOrigin = new Point(x, y);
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
        if (clickHook == IntPtr.Zero) return;
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp)) contentH = PaintContent(g, false);
        viewH = Math.Min(contentH, popupMaxH);
        scrollY = Math.Min(scrollY, Math.Max(0, contentH - viewH));
        pinned = new Rectangle(cardOrigin.X, cardOrigin.Y, cardW, viewH);
        Compose();
    }

    void MakeFonts()
    {
        if (fTerm != null) { fTerm.Dispose(); fReading.Dispose(); fBody.Dispose(); fSmall.Dispose(); fSmallItalic.Dispose(); }
        fTerm = new Font(JpFont, 26 * u, FontStyle.Bold, GraphicsUnit.Pixel);
        fReading = new Font(JpFont, 15 * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fBody = new Font(UiFont, 13.5f * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fSmall = new Font(UiFont, 11.5f * u, FontStyle.Regular, GraphicsUnit.Pixel);
        fSmallItalic = new Font(UiFont, 11.5f * u, FontStyle.Italic, GraphicsUnit.Pixel);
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
        using (var red = new SolidBrush(P.Red)) using (var rule = new Pen(P.Hair, 1)) using (var tagEdge = new Pen(P.Hair, 1))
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
                string term = Str(en, "term"), reading = Str(en, "reading");
                var ts = g.MeasureString(term, fTerm, 100000, sfLine);
                float termW = ts.Width, termH = ts.Height;
                if (draw) g.DrawString(term, fTerm, ink, pad, y, sfLine);
                float right = cardW - pad;
                if (AddEnabled)
                {
                    buttons[e] = new Rectangle((int)(right - 26 * u), (int)(y + 2 * u), (int)(26 * u), (int)(26 * u));
                    if (draw) DrawAddButton(g, buttons[e], e);
                    right = buttons[e].Left - 8 * u;
                }
                float readingW = 0;
                if (reading.Length > 0 && reading != term)
                {
                    var rs = g.MeasureString(reading, fReading, 100000, sfLine);
                    readingW = rs.Width;
                    if (draw) g.DrawString(reading, fReading, red, pad + termW + 10 * u, y + termH - rs.Height - 3 * u, sfLine); // furigana in red pen
                }
                string dict = Str(en, "dict");
                if (dict.Length > 0)
                {
                    var ds = g.MeasureString(dict, fSmall, 100000, sfLine);
                    if (pad + termW + 10 * u + readingW + 16 * u + ds.Width < right && draw) g.DrawString(dict, fSmall, muted, right - ds.Width, y + 8 * u, sfLine);
                }
                y += termH;
                if (e < AddState.Length && AddState[e] == 3 && !string.IsNullOrEmpty(AddError[e]))
                {
                    var es = g.MeasureString(AddError[e], fSmall, (int)(inner - 34 * u), sfWrap);
                    if (draw) g.DrawString(AddError[e], fSmall, red, new RectangleF(pad, y + 2 * u, inner - 34 * u, es.Height + 4), sfWrap);
                    y += es.Height + 4 * u;
                }

                string how = Reasons(en);
                int seen = Num(en, "seen");
                if (how.Length > 0 || seen > 0)
                {
                    y += 2 * u;
                    float x = pad;
                    if (how.Length > 0)
                    {
                        var hs = g.MeasureString(how, fSmallItalic, 100000, sfLine);
                        if (draw) g.DrawString(how, fSmallItalic, muted, x, y + 2 * u, sfLine);
                        x += hs.Width + 14 * u;
                    }
                    if (seen > 0)
                    {
                        var cs = g.MeasureString("Looked up", fSmall, 100000, sfLine);
                        if (draw) g.DrawString("Looked up", fSmall, muted, x, y + 2 * u, sfLine);
                        x += cs.Width + 8 * u;
                        float tw = Gfx.Tally(g, seen, x, y + 1 * u, 15 * u, P.Ink, Math.Max(1f, 1.5f * u), draw);
                        if (seen >= 10 && draw) g.DrawString("×" + seen, fSmall, ink, x + tw + 4 * u, y + 2 * u, sfLine);
                    }
                    y += 22 * u;
                }

                object gl;
                int n = 0;
                if (en.TryGetValue("glosses", out gl) && gl is object[])
                    foreach (object o in (object[])gl)
                    {
                        n++;
                        string raw = o == null ? "" : o.ToString(), tags = "", text = raw;
                        if (raw.StartsWith("["))
                        {
                            int close = raw.IndexOf(']');
                            if (close > 0) { tags = raw.Substring(1, close - 1); text = raw.Substring(close + 1).TrimStart(); }
                        }
                        float tx = pad + 24 * u;
                        if (tags.Length > 0)
                        {
                            float cx = tx;
                            foreach (string tag in tags.Split(new string[] { ", " }, StringSplitOptions.RemoveEmptyEntries))
                            {
                                var tsz = g.MeasureString(tag, fSmall, 100000, sfLine);
                                if (draw)
                                {
                                    using (var p = Gfx.Rounded(new RectangleF(cx + 0.5f, y + 2 * u + 0.5f, tsz.Width + 12 * u, 16 * u), 2 * u)) g.DrawPath(tagEdge, p);
                                    g.DrawString(tag, fSmall, ink2, cx + 6 * u, y + 3 * u, sfLine);
                                }
                                cx += tsz.Width + 18 * u;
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
                y += 4 * u;
            }
        }
        return (int)(y + pad - 4 * u);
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

/// <summary>
/// A free cursor for games that capture the mouse (hidden, clipped, re-centred every frame). While you read, this almost invisible
/// window covers the screen and takes focus: the game stops getting mouse input (so the camera does not spin), the game's cursor
/// clipping is released, and the system arrow shows. Focus goes back to the game afterwards.
/// </summary>
class InputShield : Form
{
    public InputShield()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        BackColor = Color.Black;
        Opacity = 0.01; // see-through, but not click-through: it has to receive the mouse
        Cursor = Cursors.Arrow;
    }

    protected override CreateParams CreateParams
    {
        get { var cp = base.CreateParams; cp.ExStyle |= 0x00000080; return cp; } // TOOLWINDOW: no taskbar button, no Alt+Tab entry
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x20) { Cursor.Current = Cursors.Arrow; m.Result = (IntPtr)1; return; } // WM_SETCURSOR: always the arrow
        base.WndProc(ref m);
    }
}

class HotkeyWindow : NativeWindow
{
    public Action<int> OnHotkey;
    public HotkeyWindow() { var cp = new CreateParams(); cp.Parent = new IntPtr(-3); CreateHandle(cp); } // HWND_MESSAGE
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x312 && OnHotkey != null) OnHotkey((int)m.WParam);
        base.WndProc(ref m);
    }
}

static class Program
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };
    static readonly object OutLock = new object();
    static StreamWriter stdout;
    static Control sync;
    static HotkeyWindow hotkeys;
    static TextLayer layer;
    static PopupWindow popup;
    static Rectangle area = Rectangle.Empty; // the screen that was read; box coordinates are relative to it
    static int lookupId = 0;
    static System.Windows.Forms.Timer holdTimer;
    static uint holdVk;
    static string overlayCombo = "";
    static readonly string[] Actions = { "describe", "toggleOverlay" };
    static System.Windows.Forms.Timer seenTimer; // popup stayed up long enough to count as a lookup
    static Dictionary<string, object> seenEntry;

    // Anki: the popup's entries and the sentence they came from, so a click can build a card; the last screen read is the screenshot.
    static bool ankiOn;
    static int ankiId, popupLookupId;
    static readonly Dictionary<int, int[]> ankiPending = new Dictionary<int, int[]>(); // request id -> { entry index, lookup id }
    static List<Dictionary<string, object>> popupEntries = new List<Dictionary<string, object>>();
    static string sentenceText = "";
    static int sentenceStart, sentenceLen;
    static Bitmap lastShot;

    // Free cursor for games that capture the mouse: "auto" (only when the cursor is hidden or clipped), "always" or "off".
    static InputShield shield;
    static string freeCursor = "auto";
    // Height in pixels of the strip read around the cursor (full width); 0 reads the whole screen.
    static int readHeight = 0;
    static IntPtr gameWindow = IntPtr.Zero;
    static int ocrSeq; // each read gets a number; a result from an earlier press is ignored

    [STAThread]
    static void Main()
    {
        Native.SetProcessDPIAware();
        Application.EnableVisualStyles();
        stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        sync = new Control(); var h = sync.Handle;
        hotkeys = new HotkeyWindow { OnHotkey = OnHotkey };
        layer = new TextLayer { OnHover = OnHover };
        popup = new PopupWindow();
        layer.Ignore = delegate (Point p) { return popup.Covers(p); };
        popup.OnAdd = AddToAnki;
        shield = new InputShield();
        popup.OnDismissed = delegate { if (!layer.Held) ReleaseFreeCursor(); }; // the click that dismissed it also gives the game back
        holdTimer = new System.Windows.Forms.Timer { Interval = 30 };
        holdTimer.Tick += delegate
        {
            if (shield.Visible) Native.ClipCursor(IntPtr.Zero); // some games re-clip on a timer
            if ((Native.GetAsyncKeyState((int)holdVk) & 0x8000) == 0) EndHold();
        };
        seenTimer = new System.Windows.Forms.Timer { Interval = 700 };
        seenTimer.Tick += delegate { seenTimer.Stop(); ReportSeen(); };
        Send("ready");

        var reader = new Thread(ReadLoop) { IsBackground = true };
        reader.Start();
        Application.Run();
    }

    // ---- protocol ----
    static void Send(string type, params object[] kv)
    {
        var d = new Dictionary<string, object> { { "type", type } };
        for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
        lock (OutLock) stdout.WriteLine(Json.Serialize(d));
    }

    static void ReadLoop()
    {
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            Dictionary<string, object> msg;
            try { msg = (Dictionary<string, object>)Json.DeserializeObject(line); } catch { continue; }
            sync.BeginInvoke(new Action(delegate { try { Handle(msg); } catch (Exception e) { Send("log", "msg", e.ToString()); } }));
        }
        Application.Exit(); // server closed our stdin
    }

    static void Handle(Dictionary<string, object> m)
    {
        switch ((string)m["type"])
        {
            case "hotkeys": RegisterHotkeys((Dictionary<string, object>)m["hotkeys"]); break;
            case "boxes": ShowBoxes(m); break;
            case "lookupResult": OnLookupResult(m); break;
            case "toast": Toast((string)m["msg"]); break;
            case "theme": Theme.Mode = (string)m["mode"]; break;
            case "freeCursor": freeCursor = (string)m["mode"]; break;
            case "readHeight": readHeight = Math.Max(0, Math.Min(2000, I(m["px"]))); break;
            case "ankiConfig": ankiOn = (bool)m["enabled"]; popup.AddEnabled = ankiOn; break;
            case "ankiChecked": OnAnkiChecked(m); break;
            case "ankiResult": OnAnkiResult(m); break;
        }
    }

    static int I(object o) { return (int)Math.Round(Convert.ToDouble(o)); }

    // ---- hotkeys ----
    static void RegisterHotkeys(Dictionary<string, object> map)
    {
        for (int i = 0; i < Actions.Length; i++)
        {
            Native.UnregisterHotKey(hotkeys.Handle, i + 1);
            object combo;
            if (!map.TryGetValue(Actions[i], out combo)) continue;
            uint mods, vk;
            if (!ParseCombo((string)combo, out mods, out vk) || !Native.RegisterHotKey(hotkeys.Handle, i + 1, mods | 0x4000, vk))
            {
                Send("log", "msg", "could not register hotkey " + combo + " for " + Actions[i] + " (already in use?)");
                Toast("Hotkey " + combo + " is unavailable");
            }
            else if (Actions[i] == "toggleOverlay") { holdVk = vk; overlayCombo = (string)combo; }
        }
    }

    static bool ParseCombo(string combo, out uint mods, out uint vk)
    {
        mods = 0; vk = 0;
        var parts = combo.Split('+');
        for (int i = 0; i < parts.Length; i++)
        {
            string p = parts[i];
            if (i < parts.Length - 1)
            {
                if (p == "Ctrl") mods |= 2; else if (p == "Alt") mods |= 1; else if (p == "Shift") mods |= 4; else return false;
                continue;
            }
            if (p.Length == 1 && char.IsLetterOrDigit(p[0])) { vk = (uint)char.ToUpper(p[0]); return true; }
            if (p.Length >= 2 && p[0] == 'F' && char.IsDigit(p[1])) { int n = int.Parse(p.Substring(1)); if (n >= 1 && n <= 24) { vk = (uint)(0x6F + n); return true; } }
            if (p.StartsWith("Numpad") && p.Length == 7) { vk = (uint)(0x60 + (p[6] - '0')); return true; }
            switch (p)
            {
                case "Space": vk = 0x20; return true; case "Enter": vk = 0x0D; return true; case "Tab": vk = 0x09; return true;
                case "Backquote": vk = 0xC0; return true; case "Minus": vk = 0xBD; return true; case "Equal": vk = 0xBB; return true;
                case "BracketLeft": vk = 0xDB; return true; case "BracketRight": vk = 0xDD; return true; case "Backslash": vk = 0xDC; return true;
                case "Semicolon": vk = 0xBA; return true; case "Quote": vk = 0xDE; return true; case "Comma": vk = 0xBC; return true;
                case "Period": vk = 0xBE; return true; case "Slash": vk = 0xBF; return true;
                case "ArrowLeft": vk = 0x25; return true; case "ArrowUp": vk = 0x26; return true; case "ArrowRight": vk = 0x27; return true; case "ArrowDown": vk = 0x28; return true;
                case "Insert": vk = 0x2D; return true; case "Delete": vk = 0x2E; return true; case "Home": vk = 0x24; return true;
                case "End": vk = 0x23; return true; case "PageUp": vk = 0x21; return true; case "PageDown": vk = 0x22; return true;
            }
            return false;
        }
        return false;
    }

    static void OnHotkey(int id)
    {
        switch (Actions[id - 1])
        {
            case "describe": DoDescribe(); break;
            case "toggleOverlay": BeginHold(); break; // the action keeps its old name; it is a hold key now
        }
    }

    // ---- hold to read and look up ----
    // Pressing the key reads the screen under the cursor right away and shows the boxes when the text is back; releasing hides them.
    // RegisterHotKey only reports presses, so release is found by polling the key, and only while it is held (no idle cost).
    static void BeginHold()
    {
        if (layer.Held) return;
        layer.Clear(); // the screen has moved on since the last read
        StopSeen();
        popup.HideWindow();
        layer.Held = true;
        holdTimer.Start();
        DoOcr(); // the screen is captured before the shield appears
        EngageFreeCursor();
    }

    static void EndHold()
    {
        holdTimer.Stop();
        StopSeen();
        layer.Conceal(); // the popup stays: it goes away on a click outside it
        if (!popup.Showing) ReleaseFreeCursor(); // with a popup up the cursor stays free, so its buttons can be clicked
    }

    // ---- free cursor ----
    /// <summary>Has a game taken the mouse? Its cursor is hidden, or clipped to less than the screen it is on.</summary>
    static bool CursorCaptured()
    {
        var ci = new Native.CURSORINFO { cbSize = Marshal.SizeOf(typeof(Native.CURSORINFO)) };
        if (Native.GetCursorInfo(ref ci) && (ci.flags & 1) == 0) return true; // CURSOR_SHOWING is off
        Native.RECT clip;
        var scr = ScreenUnderCursor();
        if (Native.GetClipCursor(out clip) && (clip.right - clip.left < scr.Width || clip.bottom - clip.top < scr.Height)) return true;
        return false;
    }

    static void EngageFreeCursor()
    {
        if (freeCursor == "off" || shield.Visible) return;
        if (freeCursor != "always" && !CursorCaptured()) return;
        gameWindow = Native.GetForegroundWindow();
        shield.Bounds = ScreenUnderCursor();
        shield.Show();
        Native.ClipCursor(IntPtr.Zero);
        FocusWindow(shield.Handle);
    }

    static void ReleaseFreeCursor()
    {
        if (!shield.Visible) return;
        shield.Hide();
        IntPtr game = gameWindow;
        gameWindow = IntPtr.Zero;
        if (game != IntPtr.Zero && Native.IsWindow(game)) FocusWindow(game); // the game takes its mouse back
    }

    /// <summary>Windows only lets the process that has the input focus take it; sharing the input queue with the current owner works around that.</summary>
    static void FocusWindow(IntPtr h)
    {
        IntPtr fg = Native.GetForegroundWindow();
        if (fg == h) return;
        uint pid, me = Native.GetCurrentThreadId();
        uint fgThread = fg == IntPtr.Zero ? 0 : Native.GetWindowThreadProcessId(fg, out pid);
        bool attached = fgThread != 0 && fgThread != me && Native.AttachThreadInput(me, fgThread, true);
        Native.BringWindowToTop(h);
        Native.SetForegroundWindow(h);
        if (attached) Native.AttachThreadInput(me, fgThread, false);
    }

    // ---- actions ----
    static Rectangle ScreenUnderCursor() { return Screen.FromPoint(Cursor.Position).Bounds; }

    static void Toast(string msg)
    {
        Send("log", "msg", "toast: " + msg);
        var p = Cursor.Position;
        var scr = Screen.FromPoint(p).Bounds;
        popup.ShowToast(msg, new Point(Math.Max(scr.Left, Math.Min(p.X + 16, scr.Right - 380)), Math.Min(p.Y + 24, scr.Bottom - 60)));
    }

    static void HideForCapture()
    {
        popup.HideWindow();
        if (!layer.Excluded) layer.HideWindow();
    }

    /// <summary>
    /// Read the whole screen under the cursor. Sent as an 8-bit grayscale BMP: recognition does not need colour, it is far quicker to
    /// write than a PNG is to compress, and it is a third of the size of a 24-bit BMP, which matters on a 2560x1440 screen.
    /// </summary>
    static void DoOcr()
    {
        HideForCapture();
        var sw = System.Diagnostics.Stopwatch.StartNew();
        Rectangle scr = ScreenUnderCursor();
        // A strip around the cursor reads far faster than the whole screen: recognition time grows with the pixels.
        area = scr;
        if (readHeight > 0 && readHeight < scr.Height)
        {
            int top = Math.Max(scr.Top, Math.Min(Cursor.Position.Y - readHeight / 2, scr.Bottom - readHeight));
            area = new Rectangle(scr.Left, top, scr.Width, readHeight);
        }
        using (var shot = new Bitmap(scr.Width, scr.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(scr.Location, Point.Empty, scr.Size);
            long captured = sw.ElapsedMilliseconds;
            if (lastShot != null) lastShot.Dispose();
            lastShot = new Bitmap(shot); // the card screenshot: the whole screen as it was when the key was pressed
            using (var part = area == scr ? null : shot.Clone(new Rectangle(0, area.Top - scr.Top, area.Width, area.Height), PixelFormat.Format24bppRgb))
            using (var gray = ToGray(part ?? shot))
            using (var ms = new MemoryStream(area.Width * area.Height + 2048))
            {
                gray.Save(ms, ImageFormat.Bmp);
                string b64 = Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
                Send("log", "msg", "read " + area.Width + "x" + area.Height + ": capture " + captured + " ms, encode " + (sw.ElapsedMilliseconds - captured) + " ms");
                Send("ocr", "img", b64, "scale", 1, "seq", ++ocrSeq);
            }
        }
    }

    static string JpegBase64(Bitmap src, double maxLong, long quality)
    {
        double k = Math.Min(1.0, maxLong / Math.Max(src.Width, src.Height));
        using (var small = new Bitmap(src, (int)(src.Width * k), (int)(src.Height * k)))
        using (var ms = new MemoryStream())
        {
            var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
            var ps = new EncoderParameters(1);
            ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            small.Save(ms, enc, ps);
            return Convert.ToBase64String(ms.ToArray());
        }
    }

    static Bitmap ToGray(Bitmap src)
    {
        int w = src.Width, h = src.Height;
        var gray = new Bitmap(w, h, PixelFormat.Format8bppIndexed);
        var pal = gray.Palette;
        for (int i = 0; i < 256; i++) pal.Entries[i] = Color.FromArgb(i, i, i);
        gray.Palette = pal;
        var sd = src.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        var gd = gray.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format8bppIndexed);
        try
        {
            var srow = new byte[sd.Stride]; var grow = new byte[gd.Stride];
            for (int y = 0; y < h; y++)
            {
                Marshal.Copy(new IntPtr(sd.Scan0.ToInt64() + (long)y * sd.Stride), srow, 0, sd.Stride);
                for (int x = 0; x < w; x++) grow[x] = (byte)((srow[x * 3] + srow[x * 3 + 1] * 6 + srow[x * 3 + 2] * 3) / 10); // B, G, R
                Marshal.Copy(grow, 0, new IntPtr(gd.Scan0.ToInt64() + (long)y * gd.Stride), gd.Stride);
            }
        }
        finally { src.UnlockBits(sd); gray.UnlockBits(gd); }
        return gray;
    }

    static void DoDescribe()
    {
        var scr = Screen.FromPoint(Cursor.Position).Bounds;
        HideForCapture();
        using (var shot = new Bitmap(scr.Width, scr.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(scr.Location, Point.Empty, scr.Size);
            Send("describe", "jpeg", JpegBase64(shot, 1568, 85));
        }
        Toast("Asking Claude…");
    }

    // ---- overlay ----
    static void ShowBoxes(Dictionary<string, object> m)
    {
        if (m.ContainsKey("seq") && I(m["seq"]) != ocrSeq) return; // answer to an earlier press
        double k = Convert.ToDouble(m["scale"]);
        var boxes = new List<Box>();
        int lineNo = 0;
        foreach (Dictionary<string, object> line in (object[])m["lines"])
        {
            foreach (Dictionary<string, object> c in (object[])line["chars"])
            {
                boxes.Add(new Box
                {
                    C = (string)c["c"], Line = lineNo,
                    X = (int)Math.Floor(Convert.ToDouble(c["x"]) / k), Y = (int)Math.Floor(Convert.ToDouble(c["y"]) / k),
                    W = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["w"]) / k)), H = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["h"]) / k))
                });
            }
            lineNo++;
        }
        popup.HideWindow();
        layer.SetBoxes(area, boxes); // shown only while the overlay key is held
        if (boxes.Count == 0) Toast(readHeight > 0 ? "No text found in the strip around the cursor" : "No text found");
    }

    static void OnHover(int i)
    {
        StopSeen();
        layer.Hover = i; layer.HoverLen = 0;
        lookupId++;
        if (i < 0) { layer.Redraw(); return; } // moved off the text: the popup stays
        Send("lookup", "id", lookupId, "q", QueryFrom(i));
    }

    /// <summary>
    /// Text from box i onward. It runs on into the next line only when that line sits directly below and starts at about the same
    /// x (wrapped dialogue), so on a busy screen one UI label does not run into an unrelated one.
    /// </summary>
    /// <summary>Is `below` (the first box of a line) directly under `above` (the last box of the line before) and starting at about the same x?</summary>
    static bool Stacked(Box above, int aboveStartX, Box below)
    {
        bool directlyBelow = below.Y >= above.Y && below.Y - (above.Y + above.H) < above.H;
        return directlyBelow && Math.Abs(below.X - aboveStartX) <= above.H * 2;
    }

    static int LineFirst(int idx) { var f = layer.Flat; int k = idx; while (k > 0 && f[k - 1].Line == f[idx].Line) k--; return k; }
    static int LineLast(int idx) { var f = layer.Flat; int k = idx; while (k + 1 < f.Count && f[k + 1].Line == f[idx].Line) k++; return k; }

    /// <summary>
    /// The sentence around box i for a card: the hovered line plus lines stacked directly above and below it (wrapped dialogue),
    /// cut at the nearest 。！？ on either side. `start` is where the match begins inside the returned text.
    /// </summary>
    static string SentenceAround(int i, int len, out int start)
    {
        var f = layer.Flat;
        int lo = LineFirst(i), hi = LineLast(i);
        while (lo > 0) { int pl = LineFirst(lo - 1); if (Stacked(f[lo - 1], f[pl].X, f[lo])) lo = pl; else break; }
        while (hi + 1 < f.Count) { if (Stacked(f[hi], f[LineFirst(hi)].X, f[hi + 1])) hi = LineLast(hi + 1); else break; }
        var sb = new StringBuilder();
        for (int k = lo; k <= hi; k++) sb.Append(f[k].C);
        string text = sb.ToString();
        int mStart = i - lo, mEnd = Math.Min(text.Length, mStart + len);
        const string stops = "\u3002\uFF01\uFF1F!?";
        int s0 = 0;
        for (int k = mStart - 1; k >= 0; k--) if (stops.IndexOf(text[k]) >= 0) { s0 = k + 1; break; }
        int e0 = text.Length;
        for (int k = mEnd; k < text.Length; k++) if (stops.IndexOf(text[k]) >= 0) { e0 = k + 1; break; }
        start = mStart - s0;
        return text.Substring(s0, e0 - s0);
    }

    static string QueryFrom(int i)
    {
        var flat = layer.Flat;
        int startX = flat[i].X;
        for (int k = i; k > 0 && flat[k - 1].Line == flat[i].Line; k--) startX = flat[k - 1].X;
        var sb = new StringBuilder(flat[i].C);
        for (int j = i + 1; j < flat.Count && sb.Length < 16; j++)
        {
            var prev = flat[j - 1]; var b = flat[j];
            if (b.Line != prev.Line)
            {
                if (!Stacked(prev, startX, b)) break;
                startX = b.X;
            }
            sb.Append(b.C);
        }
        return sb.ToString();
    }

    static void OnLookupResult(Dictionary<string, object> m)
    {
        if (I(m["id"]) != lookupId || layer.Hover < 0) return; // mouse moved on
        var entries = new List<Dictionary<string, object>>();
        foreach (Dictionary<string, object> e in (object[])m["entries"]) entries.Add(e);
        if (entries.Count == 0) { layer.Redraw(); return; } // not a word: leave the current popup alone
        layer.HoverLen = I(m["length"]);
        layer.Redraw();
        var b = layer.Flat[layer.Hover];
        var anchor = new Rectangle(area.X + b.X, area.Y + b.Y, b.W, b.H);
        popup.ShowEntries(entries, anchor, Screen.FromRectangle(anchor).Bounds); // every entry; long ones scroll
        seenEntry = entries[0]; // counts as a lookup if the popup stays up
        seenTimer.Stop(); seenTimer.Start();

        popupLookupId = lookupId;
        popupEntries = entries;
        sentenceLen = I(m["length"]);
        sentenceText = SentenceAround(layer.Hover, sentenceLen, out sentenceStart);
        if (ankiOn)
        {
            var items = new List<object>();
            foreach (var e in entries) items.Add(new Dictionary<string, object> { { "term", Field(e, "term") }, { "reading", Field(e, "reading") } });
            Send("ankiCheck", "id", lookupId, "items", items);
        }
    }

    // ---- Anki ----
    static void OnAnkiChecked(Dictionary<string, object> m)
    {
        if (I(m["id"]) != popupLookupId) return; // a different popup by now
        var can = (object[])m["canAdd"];
        for (int i = 0; i < can.Length; i++) if (!(bool)can[i]) popup.SetAddState(i, 1, null); // already in Anki
    }

    static void AddToAnki(int i)
    {
        if (i < 0 || i >= popupEntries.Count) return;
        var e = popupEntries[i];
        var entry = new Dictionary<string, object>();
        entry["term"] = Field(e, "term"); entry["reading"] = Field(e, "reading"); entry["dict"] = Field(e, "dict");
        object gl, rs;
        entry["glosses"] = e.TryGetValue("glosses", out gl) ? gl : new object[0];
        if (e.TryGetValue("reasons", out rs)) entry["reasons"] = rs;
        var card = new Dictionary<string, object>();
        card["entry"] = entry; card["sentence"] = sentenceText; card["start"] = sentenceStart; card["len"] = sentenceLen;
        if (lastShot != null) card["image"] = JpegBase64(lastShot, 1280, 82);
        popup.SetAddState(i, 2, null);
        int id = ++ankiId;
        ankiPending[id] = new int[] { i, popupLookupId };
        Send("anki", "id", id, "card", card);
    }

    static void OnAnkiResult(Dictionary<string, object> m)
    {
        int id = I(m["id"]);
        int[] p;
        if (!ankiPending.TryGetValue(id, out p)) return;
        ankiPending.Remove(id);
        if (p[1] != popupLookupId) return; // the popup moved on to another word
        if ((bool)m["ok"]) popup.SetAddState(p[0], 1, null);
        else popup.SetAddState(p[0], 3, "Anki: " + Field(m, "error"));
    }

    // ---- lookup history ----
    static void StopSeen() { seenTimer.Stop(); seenEntry = null; }

    static string Field(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }

    static void ReportSeen()
    {
        if (seenEntry == null || !layer.Held) return;
        string gloss = "";
        object g;
        if (seenEntry.TryGetValue("glosses", out g) && g is object[] && ((object[])g).Length > 0) gloss = ((object[])g)[0].ToString();
        Send("seen", "term", Field(seenEntry, "term"), "reading", Field(seenEntry, "reading"), "gloss", gloss);
        seenEntry = null;
    }
}
