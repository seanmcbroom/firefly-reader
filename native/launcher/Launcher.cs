// Blueberry.exe: the packaged app's tray launcher. Runs the Node server (app\node.exe app\src\server\main.ts) without a
// console, logs its output to <data>\logs\blueberry.log, opens the Edge app window once the server is listening, and
// keeps a tray icon (Open / data folder / log / Quit). Quitting closes the server's stdin, which it treats as "shut down".
//
//   Blueberry.exe                  start (or, if already running, open the window)
//   Blueberry.exe --background     start without opening the window (Start with Windows)
//   Blueberry.exe --quit           ask a running instance to quit, and wait (up to 10 s) until it has
//   --data <dir>                   user data folder (default %APPDATA%\Blueberry)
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
    // The installer's AppMutex uses the same name, so setup asks to close Blueberry first.
    public const string MutexName = "BlueberryApp";
    public const string QuitEventName = "BlueberryQuit";
    public const string OpenEventName = "BlueberryOpen";

    [STAThread]
    static int Main(string[] args)
    {
        bool quit = HasFlag(args, "--quit");
        bool created;
        Mutex mutex = new Mutex(true, MutexName, out created);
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
        if (string.IsNullOrEmpty(data))
            data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Blueberry");
        data = Path.GetFullPath(data).TrimEnd('\\');

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            using (TrayApp app = new TrayApp(data, !HasFlag(args, "--background")))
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

    static bool Signal(string name)
    {
        try
        {
            using (EventWaitHandle ev = EventWaitHandle.OpenExisting(name)) ev.Set();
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

sealed class TrayApp : ApplicationContext
{
    const string ReadyPrefix = "Blueberry running at ";
    const int TailLines = 20;

    readonly string _data;
    readonly string _appDir;
    readonly string _logFile;
    readonly Control _ui; // marshals process and event callbacks onto the UI thread
    readonly EventWaitHandle _quitEvent;
    readonly EventWaitHandle _openEvent;
    readonly Queue<string> _tail = new Queue<string>();
    readonly object _logLock = new object();
    NotifyIcon _tray;
    StreamWriter _log;
    Process _node;
    string _url;
    bool _openWhenReady;
    bool _quitting;

    public TrayApp(string data, bool openWindow)
    {
        _data = data;
        _openWhenReady = openWindow;
        _appDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
        _logFile = Path.Combine(data, "logs", "blueberry.log");
        _ui = new Control();
        IntPtr unused = _ui.Handle; // create the handle now, on this thread
        _quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Launcher.QuitEventName);
        _openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Launcher.OpenEventName);
        ThreadPool.RegisterWaitForSingleObject(_quitEvent, delegate { OnUi(Quit); }, null, Timeout.Infinite, false);
        ThreadPool.RegisterWaitForSingleObject(_openEvent, delegate { OnUi(OpenWindow); }, null, Timeout.Infinite, false);
        SystemEvents.SessionEnding += OnSessionEnding;
    }

    /// <summary>Starts the server and shows the tray icon. False (after telling the user) if it could not start.</summary>
    public bool Start()
    {
        string node = Path.Combine(_appDir, "node.exe");
        string main = Path.Combine(_appDir, "src", "server", "main.ts");
        if (!File.Exists(node) || !File.Exists(main))
        {
            MessageBox.Show("Blueberry's app files are missing:\n" + _appDir + "\n\nReinstall Blueberry or unzip it again.",
                "Blueberry", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        OpenLog();

        ProcessStartInfo psi = new ProcessStartInfo(node);
        psi.Arguments = "--disable-warning=ExperimentalWarning " + Quote(main) + " --no-browser --managed --data " + Quote(_data);
        psi.WorkingDirectory = _appDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        _node = new Process();
        _node.StartInfo = psi;
        _node.EnableRaisingEvents = true;
        _node.OutputDataReceived += OnOutput;
        _node.ErrorDataReceived += OnOutput;
        _node.Exited += OnNodeExited;
        try
        {
            _node.Start();
        }
        catch (Exception e)
        {
            MessageBox.Show("Could not start Blueberry's server:\n" + e.Message, "Blueberry", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return false;
        }
        _node.BeginOutputReadLine();
        _node.BeginErrorReadLine();
        ShowTray();
        return true;
    }

    void ShowTray()
    {
        ContextMenuStrip menu = new ContextMenuStrip();
        ToolStripItem open = menu.Items.Add("Open Blueberry", null, delegate { OpenWindow(); });
        open.Font = new Font(open.Font, FontStyle.Bold);
        menu.Items.Add("Open data folder", null, delegate { Shell(_data); });
        menu.Items.Add("Open log", null, delegate { Shell(_logFile); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit Blueberry", null, delegate { Quit(); });

        _tray = new NotifyIcon();
        _tray.Icon = LoadIcon();
        _tray.Text = "Blueberry";
        _tray.ContextMenuStrip = menu;
        _tray.MouseClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) OpenWindow(); };
        _tray.Visible = true;
    }

    static Icon LoadIcon()
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Blueberry.icon.ico");
        if (s != null) using (s) return new Icon(s, SystemInformation.SmallIconSize);
        return Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    }

    void OnOutput(object sender, DataReceivedEventArgs e)
    {
        string line = e.Data;
        if (line == null) return;
        lock (_logLock)
        {
            if (_log != null) _log.WriteLine(line);
            _tail.Enqueue(line);
            while (_tail.Count > TailLines) _tail.Dequeue();
        }
        int at = line.IndexOf(ReadyPrefix, StringComparison.Ordinal);
        if (at >= 0)
        {
            string url = line.Substring(at + ReadyPrefix.Length).Trim();
            OnUi(delegate { OnReady(url); });
        }
    }

    void OnReady(string url)
    {
        _url = url;
        if (_tray != null) _tray.Text = "Blueberry (" + url.Replace("http://", "") + ")";
        if (_openWhenReady) OpenWindow();
        ShowFirstRunTip();
    }

    /// <summary>The first time, say that closing the window leaves Blueberry running here.</summary>
    void ShowFirstRunTip()
    {
        string marker = Path.Combine(_data, "logs", "tray-tip-shown");
        if (File.Exists(marker) || _tray == null) return;
        try { File.WriteAllText(marker, ""); } catch (IOException) { }
        _tray.ShowBalloonTip(8000, "Blueberry is running",
            "It stays here in the tray when you close its window, so the hotkeys keep working. Right-click to quit.", ToolTipIcon.None);
    }

    void OpenWindow()
    {
        if (_quitting) return;
        if (_url == null) { _openWhenReady = true; return; } // still starting: open once it's listening
        try
        {
            Process.Start(new ProcessStartInfo("msedge", "--app=" + _url) { UseShellExecute = true });
        }
        catch (System.ComponentModel.Win32Exception)
        {
            Shell(_url); // no Edge: the default browser
        }
    }

    void OnNodeExited(object sender, EventArgs e)
    {
        try { _node.WaitForExit(); } catch (InvalidOperationException) { } // lets the last output lines arrive
        OnUi(delegate
        {
            if (_quitting) return;
            _quitting = true;
            HideTray();
            string tail;
            lock (_logLock) tail = string.Join("\n", _tail.ToArray());
            int code = 0;
            try { code = _node.ExitCode; } catch (InvalidOperationException) { }
            MessageBox.Show("Blueberry stopped (exit code " + code + ").\n\n" + tail + "\n\nThe full log is in " + _logFile,
                "Blueberry", MessageBoxButtons.OK, MessageBoxIcon.Error);
            ExitThread();
        });
    }

    void OnSessionEnding(object sender, SessionEndingEventArgs e)
    {
        Quit();
    }

    void Quit()
    {
        if (_quitting) return;
        _quitting = true;
        HideTray();
        try
        {
            if (!_node.HasExited)
            {
                _node.StandardInput.Close(); // the server flushes lookups, stops the overlay and OCR, and exits
                if (!_node.WaitForExit(3000)) _node.Kill();
            }
        }
        catch (Exception) { }
        ExitThread();
    }

    void HideTray()
    {
        if (_tray == null) return;
        _tray.Visible = false;
        _tray.Dispose();
        _tray = null;
    }

    void OpenLog()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_logFile));
            string old = Path.Combine(Path.GetDirectoryName(_logFile), "blueberry.1.log");
            if (File.Exists(_logFile))
            {
                if (File.Exists(old)) File.Delete(old);
                File.Move(_logFile, old);
            }
            _log = new StreamWriter(_logFile, false, new UTF8Encoding(false));
            _log.AutoFlush = true;
            _log.WriteLine("[launcher] " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " data: " + _data);
        }
        catch (Exception e)
        {
            _log = null; // keep running without a log
            Debug.WriteLine(e);
        }
    }

    void OnUi(MethodInvoker action)
    {
        try { _ui.BeginInvoke(action); } catch (InvalidOperationException) { } // handle gone: shutting down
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
            lock (_logLock) { if (_log != null) { _log.Dispose(); _log = null; } }
            _quitEvent.Dispose();
            _openEvent.Dispose();
            _ui.Dispose();
        }
        base.Dispose(disposing);
    }
}
