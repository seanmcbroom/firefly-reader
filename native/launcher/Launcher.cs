// Yomiberry.exe: the packaged app's tray launcher. Runs the Node server (app\node.exe app\src\server\main.ts) without a
// console, logs its output to <data>\logs\yomiberry.log, opens the app window once the server is listening, and keeps a
// tray icon (Open / data folder / log / Quit). Quitting closes the server's stdin, which it treats as "shut down".
// The window is its own (AppWindow.cs: WebView2, no Windows title bar); without the WebView2 runtime it is an Edge app
// window (msedge --app) instead.
//
//   Yomiberry.exe                  start (or, if already running, open the window)
//   Yomiberry.exe --background     start without opening the window (Start with Windows)
//   Yomiberry.exe --quit           ask a running instance to quit, and wait (up to 10 s) until it has
//   --data <dir>                   user data folder (default %APPDATA%\Yomiberry)
//
// C# 5 only (.NET Framework csc.exe): no string interpolation, ?. or expression-bodied members.
// Event driven: no timers or polling while running.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Launcher
{
    // One instance at a time. The installer runs "--quit" before it upgrades or uninstalls (see installer/yomiberry.iss).
    // The names are from when the app was called Blueberry and stay on purpose: an old Blueberry.exe and a Yomiberry.exe
    // share them, so they can never run side by side (same port, same data folder) and either's --quit stops the other.
    public const string MutexName = "BlueberryApp";
    public const string QuitEventName = "BlueberryQuit";
    public const string OpenEventName = "BlueberryOpen";

    [STAThread]
    static int Main(string[] args)
    {
        bool quit = HasFlag(args, "--quit");
        bool created;
        var mutex = new Mutex(true, MutexName, out created);
        if (!created)
        {
            if (!Signal(quit ? QuitEventName : OpenEventName)) return 1;
            if (quit)
            {
                // Wait for the running instance to finish shutting down (it releases the mutex as it exits).
                try { if (mutex.WaitOne(10000)) mutex.ReleaseMutex(); else return 1; }
                catch (AbandonedMutexException) { mutex.ReleaseMutex(); }
            }
            return 0;
        }
        if (quit) { mutex.ReleaseMutex(); return 0; } // nothing was running

        string data = ArgValue(args, "--data");
        if (string.IsNullOrEmpty(data)) data = DefaultDataFolder();
        data = Path.GetFullPath(data).TrimEnd('\\');

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            using (var app = new TrayApp(data, !HasFlag(args, "--background")))
            {
                if (app.Start()) Application.Run(app);
            }
        }
        finally
        {
            mutex.ReleaseMutex();
        }
        return 0;
    }

    /// <summary>%APPDATA%\Yomiberry. Data from before the rename (%APPDATA%\Blueberry) is moved there the first time; if
    /// it can't be moved (a file in use), the old folder keeps being used.</summary>
    static string DefaultDataFolder()
    {
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string data = Path.Combine(appData, "Yomiberry");
        string old = Path.Combine(appData, "Blueberry");
        if (Directory.Exists(data) || !Directory.Exists(old)) return data;
        try
        {
            Directory.Move(old, data); // we hold the single-instance mutex, so no older copy is using it
            return data;
        }
        catch (IOException) { return old; }
        catch (UnauthorizedAccessException) { return old; }
    }

    public static void ShowError(string text)
    {
        MessageBox.Show(text, "Yomiberry", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    static bool Signal(string name)
    {
        try
        {
            using (var ev = EventWaitHandle.OpenExisting(name)) ev.Set();
            return true;
        }
        catch (WaitHandleCannotBeOpenedException) { return false; }
    }

    static bool HasFlag(string[] args, string flag)
    {
        foreach (string a in args) if (string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    static string ArgValue(string[] args, string name)
    {
        for (int i = 0; i + 1 < args.Length; i++)
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
        return null;
    }
}

class TrayApp : ApplicationContext
{
    const string ReadyPrefix = "Yomiberry running at ";
    const int TailLines = 20;

    readonly string data;
    readonly string appDir;
    readonly string logDir;
    readonly string logFile;
    readonly Control ui; // marshals process and event callbacks onto the UI thread
    readonly EventWaitHandle quitEvent;
    readonly EventWaitHandle openEvent;
    readonly Queue<string> tail = new Queue<string>();
    readonly object logLock = new object();
    NotifyIcon tray;
    StreamWriter log;
    Process node;
    string url;
    AppWindow window;
    bool openWhenReady;
    bool quitting;

    public TrayApp(string data, bool openWindow)
    {
        this.data = data;
        openWhenReady = openWindow;
        appDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        logDir = Path.Combine(data, "logs");
        logFile = Path.Combine(logDir, "yomiberry.log");
        ui = new Control();
        var unused = ui.Handle; // force handle creation now, on this thread
        quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Launcher.QuitEventName);
        openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Launcher.OpenEventName);
        ThreadPool.RegisterWaitForSingleObject(quitEvent, delegate { OnUi(Quit); }, null, Timeout.Infinite, false);
        ThreadPool.RegisterWaitForSingleObject(openEvent, delegate { OnUi(OpenWindow); }, null, Timeout.Infinite, false);
        SystemEvents.SessionEnding += OnSessionEnding;
    }

    /// <summary>Starts the server and shows the tray icon. False (after telling the user) if it could not start.</summary>
    public bool Start()
    {
        string nodeExe = Path.Combine(appDir, "node.exe");
        string main = Path.Combine(appDir, "src", "server", "main.ts");
        if (!File.Exists(nodeExe) || !File.Exists(main))
        {
            Launcher.ShowError("Yomiberry's app files are missing:\n" + appDir + "\n\nReinstall Yomiberry or unzip it again.");
            return false;
        }
        OpenLog();

        var psi = new ProcessStartInfo(nodeExe)
        {
            Arguments = "--disable-warning=ExperimentalWarning " + Quote(main) + " --no-browser --managed --data " + Quote(data),
            WorkingDirectory = appDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        node = new Process { StartInfo = psi, EnableRaisingEvents = true };
        node.OutputDataReceived += OnOutput;
        node.ErrorDataReceived += OnOutput;
        node.Exited += OnNodeExited;
        try
        {
            node.Start();
        }
        catch (Exception e)
        {
            Launcher.ShowError("Could not start Yomiberry's server:\n" + e.Message);
            return false;
        }
        node.BeginOutputReadLine();
        node.BeginErrorReadLine();
        ShowTray();
        return true;
    }

    void ShowTray()
    {
        var menu = new ContextMenuStrip();
        var open = menu.Items.Add("Open Yomiberry", null, delegate { OpenWindow(); });
        var bold = new Font(open.Font, FontStyle.Bold);
        open.Font = bold;
        menu.Disposed += delegate { bold.Dispose(); };
        menu.Items.Add("Open data folder", null, delegate { Shell(data); });
        menu.Items.Add("Open log", null, delegate { Shell(logFile); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit Yomiberry", null, delegate { Quit(); });

        tray = new NotifyIcon { Icon = LoadIcon(SystemInformation.SmallIconSize), Text = "Yomiberry", ContextMenuStrip = menu };
        tray.MouseClick += delegate (object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenWindow(); };
        tray.Visible = true;
    }

    static Icon LoadIcon(Size size)
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Yomiberry.icon.ico");
        if (s != null) using (s) return new Icon(s, size);
        return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    }

    void OnOutput(object sender, DataReceivedEventArgs e)
    {
        string line = e.Data;
        if (line == null) return;
        lock (logLock)
        {
            if (log != null) log.WriteLine(line);
            tail.Enqueue(line);
            while (tail.Count > TailLines) tail.Dequeue();
        }
        int at = line.IndexOf(ReadyPrefix, StringComparison.Ordinal);
        if (at >= 0)
        {
            string ready = line.Substring(at + ReadyPrefix.Length).Trim();
            OnUi(delegate { OnReady(ready); });
        }
    }

    void OnReady(string address)
    {
        url = address;
        if (tray != null) tray.Text = "Yomiberry (" + url.Replace("http://", "") + ")";
        if (openWhenReady) OpenWindow();
        ShowFirstRunTip();
    }

    /// <summary>The first time, say that closing the window leaves Yomiberry running here.</summary>
    void ShowFirstRunTip()
    {
        string marker = Path.Combine(logDir, "tray-tip-shown");
        if (File.Exists(marker) || tray == null) return;
        try { File.WriteAllText(marker, ""); } catch (IOException) { }
        tray.ShowBalloonTip(8000, "Yomiberry is running",
            "It stays here in the tray when you close its window, so the hotkeys keep working. Right-click to quit.", ToolTipIcon.None);
    }

    void OpenWindow()
    {
        if (quitting) return;
        if (url == null) { openWhenReady = true; return; } // still starting: open once it's listening
        if (window != null) { window.Reveal(); return; }
        if (AppWindow.Available())
        {
            window = new AppWindow(url, data, LoadIcon(SystemInformation.IconSize));
            window.FormClosed += delegate { window = null; }; // a shown form disposes itself on close
            window.Show();
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo("msedge", "--app=" + url) { UseShellExecute = true });
        }
        catch (System.ComponentModel.Win32Exception)
        {
            Shell(url); // no Edge: the default browser
        }
    }

    void OnNodeExited(object sender, EventArgs e)
    {
        try { node.WaitForExit(); } catch (InvalidOperationException) { } // lets the last output lines arrive
        OnUi(delegate
        {
            if (quitting) return;
            quitting = true;
            HideTray();
            string lines;
            lock (logLock) lines = string.Join("\n", tail.ToArray());
            int code = 0;
            try { code = node.ExitCode; } catch (InvalidOperationException) { }
            Launcher.ShowError("Yomiberry stopped (exit code " + code + ").\n\n" + lines + "\n\nThe full log is in " + logFile);
            ExitThread();
        });
    }

    void OnSessionEnding(object sender, SessionEndingEventArgs e)
    {
        Quit();
    }

    void Quit()
    {
        if (quitting) return;
        quitting = true;
        HideTray();
        if (window != null) window.Close();
        try
        {
            if (!node.HasExited)
            {
                node.StandardInput.Close(); // the server flushes lookups, stops the overlay and OCR, and exits
                if (!node.WaitForExit(3000)) node.Kill();
            }
        }
        catch (Exception) { }
        ExitThread();
    }

    void HideTray()
    {
        if (tray == null) return;
        tray.Visible = false;
        if (tray.ContextMenuStrip != null) tray.ContextMenuStrip.Dispose();
        tray.Dispose();
        tray = null;
    }

    void OpenLog()
    {
        try
        {
            Directory.CreateDirectory(logDir);
            string previous = Path.Combine(logDir, "yomiberry.1.log");
            if (File.Exists(logFile))
            {
                if (File.Exists(previous)) File.Delete(previous);
                File.Move(logFile, previous);
            }
            log = new StreamWriter(logFile, false, new UTF8Encoding(false)) { AutoFlush = true };
            log.WriteLine("[launcher] " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " data: " + data);
        }
        catch (Exception)
        {
            log = null; // keep running without a log
        }
    }

    void OnUi(Action action)
    {
        try { ui.BeginInvoke(action); } catch (InvalidOperationException) { } // handle gone: shutting down
    }

    static void Shell(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception) { }
    }

    static string Quote(string arg)
    {
        return "\"" + arg + "\"";
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            SystemEvents.SessionEnding -= OnSessionEnding;
            HideTray();
            lock (logLock) { if (log != null) { log.Dispose(); log = null; } }
            quitEvent.Dispose();
            openEvent.Dispose();
            ui.Dispose();
        }
        base.Dispose(disposing);
    }
}
