// The app window: the page in a WebView2 control, in a window without Windows' title bar. The page's app bar takes its
// place: it drags the window (CSS app-region, through WebView2's non-client region support, so snapping and double-click
// to maximize work as usual) and draws the minimize, maximize and close buttons, which post "minimize" / "maximize" /
// "close" here; the window answers "maximized" / "normal" so the page can swap the maximize icon. The left, right and
// bottom edges keep Windows' invisible resize borders. Closing disposes the window and its browser processes, like closing
// an Edge window; the tray opens a new one. Size, position and maximized state are kept in <data>\window.txt.
//
// The window opens in the page's colour for the saved theme: native/overlay/Theme.cs, the overlay helper's palettes, is
// compiled into the launcher too (scripts/package.ts).
//
// C# 5 only (.NET Framework csc.exe): no string interpolation, ?. or expression-bodied members.
using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

sealed class AppWindow : Form
{
    const int WM_NCCALCSIZE = 0x0083;
    const int SM_CYSIZEFRAME = 33;
    const int SM_CXPADDEDBORDER = 92;
    const uint SWP_FRAMECHANGED = 0x0020, SWP_NOMOVE = 0x0002, SWP_NOSIZE = 0x0001, SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010;
    const int SW_MAXIMIZE = 3, SW_MINIMIZE = 6, SW_RESTORE = 9;
    const int ASFW_ANY = -1;

    readonly string url;
    readonly string origin;
    readonly string stateFile;
    readonly WebView2 view;
    bool fullscreen;
    FormWindowState stateBeforeFullscreen;
    Rectangle boundsBeforeFullscreen;
    FormWindowState lastState = FormWindowState.Normal; // the page is told when it changes

    /// <summary>True when the WebView2 runtime (part of Windows 11 and current Windows 10) and the SDK files are there.</summary>
    public static bool Available()
    {
        try { return !string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()); }
        catch (Exception) { return false; } // WebView2RuntimeNotFoundException, or the SDK DLLs missing
    }

    public AppWindow(string url, string data, Icon icon)
    {
        this.url = url;
        origin = new Uri(url).GetLeftPart(UriPartial.Authority);
        stateFile = Path.Combine(data, "window.txt");
        Text = "Firefly Reader";
        Icon = icon;
        BackColor = PageColor(data);
        float scale = SystemScale();
        MinimumSize = new Size((int)(720 * scale), (int)(480 * scale));
        StartPosition = FormStartPosition.Manual;
        RestoreState(scale);

        view = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = BackColor, // no white flash before the page paints
            CreationProperties = new CoreWebView2CreationProperties { UserDataFolder = Path.Combine(data, "webview") },
        };
        view.CoreWebView2InitializationCompleted += OnBrowserReady;
        Controls.Add(view);
    }

    /// <summary>Brings an open window back to the front, restoring it if minimized.</summary>
    public void Reveal()
    {
        if (IsIconic(Handle)) ShowWindow(Handle, SW_RESTORE);
        Activate();
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        try { await view.EnsureCoreWebView2Async(); }
        catch (Exception ex)
        {
            Launcher.ShowError("Firefly could not open its window:\n" + ex.Message);
            Close();
        }
    }

    void OnBrowserReady(object sender, CoreWebView2InitializationCompletedEventArgs e)
    {
        if (!e.IsSuccess) return; // OnLoad reports it
        CoreWebView2 web = view.CoreWebView2;
        CoreWebView2Settings s = web.Settings;
        s.IsNonClientRegionSupportEnabled = true; // CSS app-region: drag in the app bar moves the window
        s.AreBrowserAcceleratorKeysEnabled = false; // no F5, Ctrl+F, Ctrl+P...: an app, not a browser (copy and paste still work)
        s.IsStatusBarEnabled = false;
        web.DocumentTitleChanged += delegate { Text = web.DocumentTitle; };
        web.WebMessageReceived += OnPageMessage;
        web.NavigationCompleted += delegate { SendState(); };
        web.ContainsFullScreenElementChanged += delegate { SetFullscreen(web.ContainsFullScreenElement); };
        web.NewWindowRequested += OnNewWindow;
        web.PermissionRequested += OnPermission;
        web.Navigate(url);
    }

    void OnPageMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        string message;
        try { message = e.TryGetWebMessageAsString(); } catch (ArgumentException) { return; } // not a string
        // ShowWindow rather than WindowState: WinForms restores a window from its client size plus the title bar it
        // thinks there is, so every maximize and restore would grow it by a title bar.
        if (message == "minimize") ShowWindow(Handle, SW_MINIMIZE);
        else if (message == "maximize") ShowWindow(Handle, IsZoomed(Handle) ? SW_RESTORE : SW_MAXIMIZE);
        else if (message == "close") Close();
        // A popup is opening a card in Anki: Windows lets only the program in front (this window) bring another forward.
        else if (message == "yield-focus") AllowSetForegroundWindow(ASFW_ANY);
    }

    /// <summary>Links that would open a new window go to the default browser instead.</summary>
    void OnNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        Launcher.Shell(e.Uri);
    }

    /// <summary>The page is ours: let it use capture cards (a camera, with their audio) without asking, and remember that.</summary>
    void OnPermission(object sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        if (!e.Uri.StartsWith(origin, StringComparison.OrdinalIgnoreCase)) return;
        if (e.PermissionKind == CoreWebView2PermissionKind.Camera || e.PermissionKind == CoreWebView2PermissionKind.Microphone)
        {
            e.State = CoreWebView2PermissionState.Allow;
            e.SavesInProfile = true;
        }
    }

    /// <summary>Tells the page whether the window is maximized, so its maximize button shows the right icon.</summary>
    void SendState()
    {
        if (view.CoreWebView2 == null) return;
        view.CoreWebView2.PostWebMessageAsString(WindowState == FormWindowState.Maximized ? "maximized" : "normal");
    }

    // WinForms remembers a maximized or minimized form's size to put back on restore, but adds a title bar's height to it
    // (it works it out from the window styles, past SizeFromClientSize). Windows restores the right size by itself, so
    // the remembered one is dropped. .NET Framework 4.8 is the last version, so the private field will not move.
    static readonly System.Reflection.FieldInfo RestoreBoundsSpecified = typeof(Form).GetField("restoredWindowBoundsSpecified",
        System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        FormWindowState state = WindowState;
        if (state != FormWindowState.Normal && RestoreBoundsSpecified != null) RestoreBoundsSpecified.SetValue(this, BoundsSpecified.None);
        if (state != lastState)
        {
            lastState = state;
            SendState();
        }
    }

    /// <summary>The page's fullscreen (video only): cover the monitor, then put the window back as it was.</summary>
    void SetFullscreen(bool on)
    {
        if (on == fullscreen) return;
        if (on)
        {
            stateBeforeFullscreen = WindowState;
            boundsBeforeFullscreen = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            fullscreen = true;
            if (IsZoomed(Handle)) ShowWindow(Handle, SW_RESTORE);
            Bounds = Screen.FromHandle(Handle).Bounds;
            RefreshFrame();
        }
        else
        {
            fullscreen = false;
            Bounds = boundsBeforeFullscreen;
            RefreshFrame();
            if (stateBeforeFullscreen == FormWindowState.Maximized) ShowWindow(Handle, SW_MAXIMIZE);
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        RefreshFrame(); // apply WM_NCCALCSIZE below: the title bar goes
    }

    void RefreshFrame()
    {
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }

    /// <summary>
    /// The window keeps its normal styles (so it snaps, animates and resizes like any window) but gives the title bar's
    /// area to the page: Windows works out the frame as usual, then the client area is stretched back up to the top edge.
    /// Maximized, Windows places the frame past the monitor's edges, so the top keeps that much. Fullscreen has no frame.
    /// </summary>
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
        {
            if (fullscreen) { m.Result = IntPtr.Zero; return; } // the whole window is page
            var before = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
            base.WndProc(ref m);
            var after = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
            after.rgrc0.Top = before.rgrc0.Top + (IsZoomed(Handle) ? FrameThickness() : 0);
            Marshal.StructureToPtr(after, m.LParam, false);
            m.Result = IntPtr.Zero;
            return;
        }
        base.WndProc(ref m);
    }

    /// <summary>
    /// WinForms works out window sizes from client sizes (on creation, on restore, on frame changes) as if there were a
    /// title bar; this window's frame is only the resize borders on the left, right and bottom, so without this it would
    /// grow by a title bar each time.
    /// </summary>
    protected override Size SizeFromClientSize(Size clientSize)
    {
        if (fullscreen) return clientSize;
        Size framed = base.SizeFromClientSize(clientSize); // borders all round, plus the caption
        int border = (framed.Width - clientSize.Width) / 2;
        return new Size(framed.Width, clientSize.Height + border);
    }

    int FrameThickness()
    {
        try
        {
            uint dpi = GetDpiForWindow(Handle);
            return GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        }
        catch (EntryPointNotFoundException) // before Windows 10 1607
        {
            return GetSystemMetrics(SM_CYSIZEFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        SaveState();
        base.OnFormClosing(e);
    }

    /// <summary>The system's display scale (1 at 96 DPI): the launcher is system DPI aware, so sizes are in device pixels.</summary>
    static float SystemScale()
    {
        using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) return g.DpiX / 96f;
    }

    /// <summary>The first window: nearly square and about a quarter of the work area, a companion beside the game; but at
    /// least 960 x 760 at 96 DPI (narrower, the capture card's controls wrap) and at most the work area less a margin.</summary>
    static Size FirstSize(Rectangle area, float scale)
    {
        double quarter = (double)area.Width * area.Height / 4;
        int w = Math.Max((int)Math.Sqrt(quarter * 1.1), (int)(960 * scale));
        int h = Math.Max((int)Math.Sqrt(quarter / 1.1), (int)(760 * scale));
        return new Size(Math.Min(w, area.Width - 80), Math.Min(h, area.Height - 80));
    }

    // window.txt: "x y width height maximized", the normal (restored) bounds
    void RestoreState(float scale)
    {
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        Size = FirstSize(area, scale);
        Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
        try
        {
            string[] p = File.ReadAllText(stateFile).Trim().Split(' ');
            var r = new Rectangle(int.Parse(p[0], CultureInfo.InvariantCulture), int.Parse(p[1], CultureInfo.InvariantCulture),
                int.Parse(p[2], CultureInfo.InvariantCulture), int.Parse(p[3], CultureInfo.InvariantCulture));
            bool onScreen = false;
            foreach (Screen sc in Screen.AllScreens) if (sc.WorkingArea.IntersectsWith(new Rectangle(r.X, r.Y, r.Width, 40))) onScreen = true;
            if (onScreen && r.Width >= MinimumSize.Width && r.Height >= MinimumSize.Height) Bounds = r;
            if (p.Length > 4 && p[4] == "1") WindowState = FormWindowState.Maximized;
        }
        catch (Exception) { } // first run, or an unreadable file: the default size, centred
    }

    void SaveState()
    {
        bool maximized = fullscreen ? stateBeforeFullscreen == FormWindowState.Maximized : WindowState == FormWindowState.Maximized;
        Rectangle r = fullscreen ? boundsBeforeFullscreen : WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try
        {
            File.WriteAllText(stateFile, string.Format(CultureInfo.InvariantCulture, "{0} {1} {2} {3} {4}",
                r.X, r.Y, r.Width, r.Height, maximized ? 1 : 0));
        }
        catch (Exception) { }
    }

    /// <summary>The page's background (--page) in the saved theme (config.json), so the window opens in the right colour.</summary>
    static Color PageColor(string data)
    {
        try
        {
            Match m = Regex.Match(File.ReadAllText(Path.Combine(data, "config.json")), "\"theme\"\\s*:\\s*\"(\\w+)\"");
            if (m.Success) Theme.Mode = m.Groups[1].Value;
        }
        catch (Exception) { } // no config yet: Auto
        return Theme.Current().Page;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct NCCALCSIZE_PARAMS { public RECT rgrc0, rgrc1, rgrc2; public IntPtr lppos; }

    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
