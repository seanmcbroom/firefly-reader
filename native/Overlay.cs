// Blueberry desktop overlay helper (compiled with the .NET Framework csc.exe that ships with Windows).
//
// A transparent, click-through, always-on-top window laid over a game running on this PC. OCR'd characters get
// invisible hover boxes exactly over the original text; hovering one asks the server for a dictionary lookup and
// shows a popup. Also owns the global hotkeys and screen capture. Everything is event driven: no timers, no polling.
//
// Protocol: one JSON object per line on stdin/stdout (see src/server/overlay.ts for the other side).
//   -> server: {type:"ocr",png,scale} {type:"describe",jpeg} {type:"lookup",id,q} {type:"region",x,y,w,h} {type:"log",msg}
//   <- server: {type:"hotkeys",hotkeys:{ocr,describe,toggleOverlay,selectRegion}} {type:"region",x,y,w,h}
//              {type:"boxes",scale,lines:[{chars:[{c,x,y,w,h}]}]} {type:"lookupResult",id,length,entries:[…]}
//              {type:"toast",msg}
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

class Box { public string C; public int X, Y, W, H; }

/// <summary>The invisible hover layer over the game's text.</summary>
class TextLayer : LayeredForm
{
    public readonly List<Box> Flat = new List<Box>();
    public Rectangle Area;
    public int Hover = -1, HoverLen = 0;
    public Action<int> OnHover;

    // The window itself is click-through (WS_EX_TRANSPARENT); hover is detected with a low-level mouse hook that is
    // installed only while boxes are on screen. The callback just hit-tests and posts to the UI thread.
    readonly Native.HookProc hookProc;
    IntPtr hook = IntPtr.Zero;
    int lastHit = -1;

    public TextLayer() : base(true) { hookProc = MouseHook; }

    public bool HasBoxes { get { return Flat.Count > 0; } }

    public void SetBoxes(Rectangle region, List<Box> boxes)
    {
        Area = region;
        Flat.Clear();
        Flat.AddRange(boxes);
        Hover = -1; HoverLen = 0; lastHit = -1;
        Redraw();
    }

    IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && (int)wParam == 0x200) // WM_MOUSEMOVE
        {
            var info = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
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

    public void Redraw()
    {
        if (Flat.Count == 0 || Area.Width <= 0) { SetHook(false); HideWindow(); return; }
        SetHook(true);
        using (var bmp = new Bitmap(Area.Width, Area.Height, PixelFormat.Format32bppPArgb))
        using (var g = Graphics.FromImage(bmp))
        {
            g.CompositingMode = CompositingMode.SourceCopy;
            g.Clear(Color.Transparent);
            using (var hl = new SolidBrush(Color.FromArgb(80, 110, 130, 255)))
            {
                for (int i = Hover; Hover >= 0 && i < Hover + HoverLen && i < Flat.Count; i++)
                    g.FillRectangle(hl, Flat[i].X, Flat[i].Y, Flat[i].W, Flat[i].H);
            }
            Present(bmp, Area.X, Area.Y);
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

    public void Suspend() { SetHook(false); HideWindow(); }
}

class PopupWindow : LayeredForm
{
    static readonly Font TermFont = new Font("Yu Gothic UI", 15f), ReadFont = new Font("Yu Gothic UI", 10f),
        BodyFont = new Font("Yu Gothic UI", 10f), SmallFont = new Font("Yu Gothic UI", 8f);
    readonly System.Windows.Forms.Timer toastTimer = new System.Windows.Forms.Timer();

    public PopupWindow() : base(true)
    {
        toastTimer.Tick += delegate { toastTimer.Stop(); HideWindow(); };
    }

    public void ShowToast(string msg, Point at)
    {
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp))
        {
            var size = g.MeasureString(msg, BodyFont);
            using (var bmp = new Bitmap((int)size.Width + 20, (int)size.Height + 12, PixelFormat.Format32bppPArgb))
            using (var gg = Graphics.FromImage(bmp))
            {
                gg.Clear(Color.FromArgb(255, 35, 39, 53));
                gg.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
                gg.DrawString(msg, BodyFont, Brushes.White, 10, 6);
                Present(bmp, at.X, at.Y);
            }
        }
        toastTimer.Interval = 1800;
        toastTimer.Stop();
        toastTimer.Start();
    }

    public void ShowEntries(List<Dictionary<string, object>> entries, Rectangle anchor, Rectangle screen)
    {
        toastTimer.Stop();
        const int W = 460, PAD = 10, MAXH = 520;
        var rows = new List<KeyValuePair<string, Dictionary<string, object>>>();
        int count = Math.Min(entries.Count, 6);
        using (var tmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(tmp))
        {
            int h = PAD;
            var heights = new List<int>();
            for (int i = 0; i < count; i++)
            {
                int eh = 30 + (int)g.MeasureString(Glosses(entries[i]), BodyFont, W - 2 * PAD).Height + 8;
                if (h + eh > MAXH && i > 0) { count = i; break; }
                heights.Add(eh); h += eh;
            }
            h += PAD - 8;
            using (var bmp = new Bitmap(W, h, PixelFormat.Format32bppPArgb))
            using (var gg = Graphics.FromImage(bmp))
            {
                gg.Clear(Color.FromArgb(255, 35, 39, 53));
                gg.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
                using (var border = new Pen(Color.FromArgb(255, 123, 140, 255)))
                    gg.DrawRectangle(border, 0, 0, W - 1, h - 1);
                int y = PAD;
                for (int i = 0; i < count; i++)
                {
                    var e = entries[i];
                    string term = Str(e, "term"), reading = Str(e, "reading");
                    gg.DrawString(term, TermFont, Brushes.White, PAD, y);
                    float tw = gg.MeasureString(term, TermFont).Width - 8;
                    if (reading.Length > 0 && reading != term) gg.DrawString(reading, ReadFont, Brushes.LightSkyBlue, PAD + tw + 6, y + 6);
                    gg.DrawString(Str(e, "dict"), SmallFont, Brushes.Gray, W - PAD - 100, y + 4, new StringFormat { Alignment = StringAlignment.Far, FormatFlags = StringFormatFlags.NoWrap });
                    gg.DrawString(Glosses(e), BodyFont, Brushes.Gainsboro, new RectangleF(PAD, y + 30, W - 2 * PAD, heights[i]));
                    y += heights[i];
                }
                int x = Math.Max(screen.Left + 8, Math.Min(anchor.Left, screen.Right - W - 8));
                int py = anchor.Bottom + 6;
                if (py + h > screen.Bottom - 8) py = Math.Max(screen.Top + 8, anchor.Top - h - 6);
                Present(bmp, x, py);
            }
        }
    }

    static string Str(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }

    static string Glosses(Dictionary<string, object> e)
    {
        object v; var sb = new StringBuilder();
        if (e.TryGetValue("glosses", out v) && v is object[])
        {
            int n = 1;
            foreach (var gl in (object[])v) { sb.Append(n++).Append(". ").Append(gl).Append('\n'); }
        }
        return sb.ToString().TrimEnd();
    }
}

/// <summary>Full-screen dim layer for dragging out the text region.</summary>
class SelectForm : Form
{
    Point start, cur; bool dragging;
    public Rectangle Result = Rectangle.Empty;

    public SelectForm(Rectangle bounds)
    {
        FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual; Bounds = bounds;
        TopMost = true; ShowInTaskbar = false; BackColor = Color.Black; Opacity = 0.35; Cursor = Cursors.Cross;
        DoubleBuffered = true; KeyPreview = true;
        KeyDown += delegate (object s, KeyEventArgs e) { if (e.KeyCode == Keys.Escape) Close(); };
        MouseDown += delegate (object s, MouseEventArgs e) { start = cur = e.Location; dragging = true; };
        MouseMove += delegate (object s, MouseEventArgs e) { if (dragging) { cur = e.Location; Invalidate(); } };
        MouseUp += delegate (object s, MouseEventArgs e)
        {
            dragging = false;
            var r = Rect();
            if (r.Width > 8 && r.Height > 8) Result = new Rectangle(r.X + Left, r.Y + Top, r.Width, r.Height);
            Close();
        };
        Paint += delegate (object s, PaintEventArgs e)
        {
            e.Graphics.DrawString("Drag over the game's text box. Esc cancels.", SystemFonts.DefaultFont, Brushes.White, 20, 20);
            if (dragging) using (var p = new Pen(Color.White, 2)) e.Graphics.DrawRectangle(p, Rect());
        };
    }

    Rectangle Rect() { return Rectangle.FromLTRB(Math.Min(start.X, cur.X), Math.Min(start.Y, cur.Y), Math.Max(start.X, cur.X), Math.Max(start.Y, cur.Y)); }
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
    static Rectangle region = Rectangle.Empty;
    static int scale = 1, lookupId = 0;
    static bool visible = true;
    static readonly string[] Actions = { "ocr", "describe", "toggleOverlay", "selectRegion", "autoOcr" };

    // Auto OCR: while on, a cheap thumbnail diff of the region runs 4x/s; OCR only fires once the text has changed and settled.
    const int AutoIntervalMs = 250, ThumbW = 160, ThumbH = 40, StableTicks = 2;
    // A pixel counts as changed if its luma moved by more than PixelDelta; the text counts as changed when enough pixels did
    // (a mean over the whole region would miss one short line replacing another, and would fire constantly on busy backgrounds).
    const int PixelDelta = 40;
    const double ChangedFraction = 0.008;
    static System.Windows.Forms.Timer autoTimer;
    static bool autoOn, autoPending, quietNext;
    static byte[] lastThumb;
    static int stable;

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
        autoTimer = new System.Windows.Forms.Timer { Interval = AutoIntervalMs };
        autoTimer.Tick += delegate { try { AutoTick(); } catch (Exception e) { Send("log", "msg", e.ToString()); } };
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
            case "autoOcr": SetAuto((bool)m["enabled"], false); break;
            case "region":
                region = new Rectangle(I(m["x"]), I(m["y"]), I(m["w"]), I(m["h"]));
                SyncAutoTimer();
                break;
            case "boxes": ShowBoxes(m); break;
            case "lookupResult": OnLookupResult(m); break;
            case "toast": Toast((string)m["msg"]); break;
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
            case "ocr": DoOcr(); break;
            case "describe": DoDescribe(); break;
            case "toggleOverlay":
                visible = !visible;
                if (visible) layer.Redraw(); else { layer.Suspend(); popup.HideWindow(); }
                SyncAutoTimer();
                break;
            case "selectRegion": SelectRegion(); break;
            case "autoOcr": SetAuto(!autoOn, true); break;
        }
    }

    // ---- auto OCR ----
    static void SetAuto(bool on, bool announce)
    {
        autoOn = on;
        lastThumb = null; autoPending = false; stable = 0;
        SyncAutoTimer();
        if (announce)
        {
            Send("autoOcr", "enabled", on);
            Toast(on ? (region.IsEmpty ? "Auto OCR on. Pick a region first." : "Auto OCR on") : "Auto OCR off");
        }
    }

    /// <summary>The timer only runs while auto OCR is on, the overlay is visible and a region exists: no idle cost otherwise.</summary>
    static void SyncAutoTimer()
    {
        autoTimer.Enabled = autoOn && visible && !region.IsEmpty;
    }

    static byte[] Thumbnail()
    {
        using (var shot = new Bitmap(region.Width, region.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(region.Location, Point.Empty, region.Size);
            using (var small = new Bitmap(ThumbW, ThumbH, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(small))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    g.DrawImage(shot, 0, 0, ThumbW, ThumbH);
                }
                var data = small.LockBits(new Rectangle(0, 0, ThumbW, ThumbH), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                var gray = new byte[ThumbW * ThumbH];
                var row = new byte[data.Stride];
                for (int y = 0; y < ThumbH; y++)
                {
                    Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), row, 0, data.Stride);
                    for (int x = 0; x < ThumbW; x++) gray[y * ThumbW + x] = (byte)((row[x * 3] + row[x * 3 + 1] * 6 + row[x * 3 + 2] * 3) / 10);
                }
                small.UnlockBits(data);
                return gray;
            }
        }
    }

    static void AutoTick()
    {
        // The hover highlight tints the text; looking now would read our own overlay as a text change.
        if (layer.Hover >= 0) return;
        var now = Thumbnail();
        var prev = lastThumb;
        lastThumb = now;
        if (prev == null) { autoPending = true; stable = 0; return; } // first look: read whatever is there
        int changed = 0;
        for (int i = 0; i < now.Length; i++) if (Math.Abs(now[i] - prev[i]) > PixelDelta) changed++;
        if (changed > now.Length * ChangedFraction)
        {
            autoPending = true; stable = 0;
            if (layer.HasBoxes) { layer.Clear(); popup.HideWindow(); } // text is changing: don't leave stale boxes over the game
            return;
        }
        if (autoPending && ++stable >= StableTicks)
        {
            autoPending = false;
            quietNext = true;
            DoOcr();
        }
    }

    // ---- actions ----
    static Rectangle ScreenUnderCursor() { return Screen.FromPoint(Cursor.Position).Bounds; }

    static void Toast(string msg)
    {
        Send("log", "msg", "toast: " + msg);
        var at = region.IsEmpty ? ScreenUnderCursor().Location : new Point(region.X, Math.Max(0, region.Y - 40));
        popup.ShowToast(msg, at);
    }

    static void SelectRegion()
    {
        using (var f = new SelectForm(ScreenUnderCursor()))
        {
            f.Show(); f.Activate();
            while (f.Visible) Application.DoEvents();
            var picked = f.Result;
            if (picked.IsEmpty) return;
            region = picked;
            Send("region", "x", region.X, "y", region.Y, "w", region.Width, "h", region.Height);
            lastThumb = null; layer.Clear();
            SyncAutoTimer();
            Toast(autoOn ? "Region saved." : "Region saved. Press the OCR key.");
        }
    }

    static void HideForCapture()
    {
        popup.HideWindow();
        if (!layer.Excluded) layer.HideWindow();
    }

    static void DoOcr()
    {
        if (region.IsEmpty) { SelectRegion(); return; }
        bool quiet = quietNext; // set by auto OCR: no toasts (ShowBoxes clears it)
        HideForCapture();
        scale = region.Height < 240 ? Math.Min(3, (int)Math.Ceiling(240.0 / region.Height)) : 1;
        using (var shot = new Bitmap(region.Width, region.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(region.Location, Point.Empty, region.Size);
            using (var big = new Bitmap(shot, region.Width * scale, region.Height * scale))
            using (var ms = new MemoryStream())
            {
                big.Save(ms, ImageFormat.Png);
                Send("ocr", "png", Convert.ToBase64String(ms.ToArray()), "scale", scale);
            }
        }
        if (!quiet) Toast("Reading…");
    }

    static void DoDescribe()
    {
        var scr = Screen.FromPoint(Cursor.Position).Bounds;
        HideForCapture();
        using (var shot = new Bitmap(scr.Width, scr.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(scr.Location, Point.Empty, scr.Size);
            double k = Math.Min(1.0, 1568.0 / Math.Max(scr.Width, scr.Height));
            using (var small = new Bitmap(shot, (int)(scr.Width * k), (int)(scr.Height * k)))
            using (var ms = new MemoryStream())
            {
                var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
                var ps = new EncoderParameters(1);
                ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 85L);
                small.Save(ms, enc, ps);
                Send("describe", "jpeg", Convert.ToBase64String(ms.ToArray()));
            }
        }
        Toast("Asking Claude…");
    }

    // ---- overlay ----
    static void ShowBoxes(Dictionary<string, object> m)
    {
        double k = Convert.ToDouble(m["scale"]);
        var boxes = new List<Box>();
        foreach (Dictionary<string, object> line in (object[])m["lines"])
            foreach (Dictionary<string, object> c in (object[])line["chars"])
            {
                boxes.Add(new Box
                {
                    C = (string)c["c"],
                    X = (int)Math.Floor(Convert.ToDouble(c["x"]) / k), Y = (int)Math.Floor(Convert.ToDouble(c["y"]) / k),
                    W = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["w"]) / k)), H = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["h"]) / k))
                });
            }
        popup.HideWindow();
        visible = true;
        layer.SetBoxes(region, boxes);
        if (boxes.Count == 0 && !quietNext) Toast("No text found");
        quietNext = false;
    }

    static void OnHover(int i)
    {
        layer.Hover = i; layer.HoverLen = 0;
        lookupId++;
        if (i < 0) { layer.Redraw(); popup.HideWindow(); return; }
        var sb = new StringBuilder();
        for (int j = i; j < layer.Flat.Count && j < i + 16; j++) sb.Append(layer.Flat[j].C);
        Send("lookup", "id", lookupId, "q", sb.ToString());
    }

    static void OnLookupResult(Dictionary<string, object> m)
    {
        if (I(m["id"]) != lookupId || layer.Hover < 0) return; // mouse moved on
        var entries = new List<Dictionary<string, object>>();
        foreach (Dictionary<string, object> e in (object[])m["entries"]) entries.Add(e);
        if (entries.Count == 0) { layer.Redraw(); popup.HideWindow(); return; }
        layer.HoverLen = I(m["length"]);
        layer.Redraw();
        var b = layer.Flat[layer.Hover];
        var anchor = new Rectangle(region.X + b.X, region.Y + b.Y, b.W, b.H);
        popup.ShowEntries(entries, anchor, Screen.FromRectangle(anchor).Bounds);
    }
}
