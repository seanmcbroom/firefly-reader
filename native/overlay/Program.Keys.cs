// Program, part 4: the desktop hold key, a key held on its own (Shift or Ctrl, as in Yomitan) for reading desktop apps.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

static partial class Program
{
    // The key is watched (RawKeys), not registered, so it still types everywhere. It reads only once it has been held alone for
    // DesktopDelay ms: Shift+A is typing. It does nothing in games, where it usually has a job of its own (a locked or hidden
    // cursor, a fullscreen window), in the programs listed in Settings, and in Firefly's own window (the page handles it there).
    // Over a popup it always works: it looks the popup's text up (nested lookups).
    const int DesktopDelay = 180;
    static RawKeys keys;
    static Timer desktopTimer;
    static uint desktopVk; // VK_SHIFT, VK_CONTROL, or 0 when off
    static readonly HashSet<string> desktopIgnore = new HashSet<string>(StringComparer.OrdinalIgnoreCase); // "game.exe"
    static bool desktopDown, desktopAlone;

    /// <summary>From the server: {type:"desktopKey",key:"off|shift|ctrl",ignore:["game.exe"]}.</summary>
    static void SetDesktopKey(Dictionary<string, object> m)
    {
        string key = Dict.Str(m, "key");
        desktopVk = key == "shift" ? 0x10u : key == "ctrl" ? 0x11u : 0u;
        desktopIgnore.Clear();
        object[] ignore = Dict.Arr(m, "ignore");
        if (ignore != null) foreach (object o in ignore) if (o != null) desktopIgnore.Add(o.ToString().Trim());
        desktopDown = false;
        desktopTimer.Stop();
        keys.Watch(desktopVk != 0);
    }

    static void OnKey(int vk, bool down)
    {
        if (desktopVk == 0) return;
        if (vk == desktopVk)
        {
            if (!down) { desktopDown = false; desktopTimer.Stop(); return; } // a hold it started ends by holdTimer's poll
            if (desktopDown) return; // auto-repeat
            desktopDown = desktopAlone = true;
            desktopTimer.Stop();
            desktopTimer.Start();
        }
        else if (down && desktopDown) { desktopAlone = false; desktopTimer.Stop(); } // typing, not reading
    }

    static void DesktopKeyHeld()
    {
        desktopTimer.Stop();
        if (!desktopDown || !desktopAlone) return;
        if (popups.Covers(Cursor.Position) || DesktopKeyApplies()) BeginHold(desktopVk);
    }

    /// <summary>Should the desktop key read in the window that has the focus? Not in a game (LooksLikeGame), a listed program, or Firefly's own window.</summary>
    static bool DesktopKeyApplies()
    {
        IntPtr fg = Native.GetForegroundWindow();
        if (fg == IntPtr.Zero) return true;
        if (WindowText(fg) == "Firefly Reader") return false; // the app's window (WebView2 or Edge): its page takes the key itself
        string program = ProgramOf(fg);
        if (program.Length > 0 && desktopIgnore.Contains(program + ".exe")) return false;
        return !LooksLikeGame(fg);
    }

    /// <summary>
    /// Is a game in front? It has the mouse (the cursor is hidden or clipped), or its window `fg` covers its whole screen without
    /// a title bar. The one test of "a game" for the desktop key and for how much of the screen a read takes (DoOcr).
    /// </summary>
    static bool LooksLikeGame(IntPtr fg)
    {
        return CursorCaptured() || (fg != IntPtr.Zero && Fullscreen(fg));
    }

    static string WindowText(IntPtr h)
    {
        var sb = new StringBuilder(64);
        Native.GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }

    /// <summary>The window's program, without ".exe" ("" when it can't be read: another user's or an elevated process).</summary>
    static string ProgramOf(IntPtr h)
    {
        uint pid;
        Native.GetWindowThreadProcessId(h, out pid);
        try { using (var p = Process.GetProcessById((int)pid)) return p.ProcessName; }
        catch (Exception) { return ""; }
    }

    /// <summary>Does the window cover its whole screen (a fullscreen or borderless game), other than the desktop itself?</summary>
    static bool Fullscreen(IntPtr h)
    {
        var cls = new StringBuilder(32);
        Native.GetClassName(h, cls, cls.Capacity);
        string c = cls.ToString();
        if (c == "Progman" || c == "WorkerW") return false; // the desktop
        if (Native.IsZoomed(h)) return false; // a maximised app (its frame reaches past the screen's edges)
        if ((Native.GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000) return false; // GWL_STYLE has WS_CAPTION: an app with a title bar
        Native.RECT r;
        if (!Native.GetWindowRect(h, out r)) return false;
        var scr = Screen.FromHandle(h).Bounds;
        return r.left <= scr.Left && r.top <= scr.Top && r.right >= scr.Right && r.bottom >= scr.Bottom;
    }
}
