// Program, part 2: hold to read, the free cursor, and the actions (read the screen, describe).
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

static partial class Program
{
    // ---- hold to read and look up ----
    // Pressing the key reads the screen under the cursor right away and shows the boxes when the text is back; releasing hides them.
    // Pressed with the cursor on a popup, it reads nothing: the popups stay and the Japanese in them is looked up (nested popups).
    // RegisterHotKey only reports presses, so release is found by polling the key, and only while it is held (no idle cost).
    static bool popupScan; // the key went down over a popup

    /// <summary>`vk` is the key that is held: the hotkey, or the desktop key (which never unlocks the cursor: no game has it).</summary>
    static void BeginHold(uint vk)
    {
        if (layer.Held || popupScan) return;
        heldVk = vk;
        int level = popups.LevelAt(Cursor.Position);
        if (level >= 0)
        {
            popupScan = true;
            popups.ResetScans();
            holdTimer.Start();
            popups.At(level).ScanAtScreen(Cursor.Position); // the mouse may be resting on a word already
            return;
        }
        layer.Clear(); // the screen has moved on since the last read
        StopSeen();
        popups.HideAll();
        layer.Held = true;
        holdTimer.Start();
        DoOcr(); // the screen is captured before the shield appears
        if (vk == holdVk) EngageFreeCursor();
    }

    static void EndHold()
    {
        holdTimer.Stop();
        popups.ResetScans();
        if (popupScan) { popupScan = false; return; } // nothing was read
        if (boxesSeq != ocrSeq) Send("ocrCancel", "seq", ocrSeq); // released before the text was back: it would never be shown
        layer.Conceal(); // the popup stays: it goes away on a click outside it
        if (!popups.Root.Showing) ReleaseFreeCursor(); // with a popup up the cursor stays free, so its buttons can be clicked
    }

    // ---- free cursor ----
    /// <summary>Has a game taken the mouse? Its cursor is hidden, or clipped to less than the screen it is on.</summary>
    static bool CursorCaptured()
    {
        var ci = new Native.CURSORINFO { cbSize = Marshal.SizeOf(typeof(Native.CURSORINFO)) };
        if (Native.GetCursorInfo(ref ci) && (ci.flags & 1) == 0) return true; // CURSOR_SHOWING is off
        Native.RECT clip;
        var scr = ScreenUnderCursor();
        return Native.GetClipCursor(out clip) && (clip.right - clip.left < scr.Width || clip.bottom - clip.top < scr.Height);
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

    /// <summary>What is on screen in `scr` now, as a 24-bit bitmap (the caller disposes it).</summary>
    static Bitmap CaptureScreen(Rectangle scr)
    {
        var shot = new Bitmap(scr.Width, scr.Height, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(scr.Location, Point.Empty, scr.Size);
        return shot;
    }

    static void Toast(string msg)
    {
        Send("log", "msg", "toast: " + msg);
        var p = Cursor.Position;
        var scr = Screen.FromPoint(p).Bounds;
        popups.Root.ShowToast(msg, new Point(Math.Max(scr.Left, Math.Min(p.X + 16, scr.Right - 380)), Math.Min(p.Y + 24, scr.Bottom - 60)));
    }

    static void HideForCapture()
    {
        popups.HideAll();
        if (!layer.Excluded) layer.HideWindow();
    }

    static readonly int Pid = Process.GetCurrentProcess().Id;

    /// <summary>
    /// Read the screen under the cursor (or the strip around it). The pixels go to the server as raw 8-bit grayscale (recognition
    /// does not need colour) in a temp file it reads and deletes: no image format to write, nothing base64-encoded into a JSON line
    /// several megabytes long, and nothing for the server to decode.
    /// </summary>
    static void DoOcr()
    {
        HideForCapture();
        var sw = Stopwatch.StartNew();
        Rectangle scr = ScreenUnderCursor();
        // A strip around the cursor reads faster than the whole screen: fewer text lines to recognize.
        area = scr;
        if (readHeight > 0 && readHeight < scr.Height)
        {
            int top = Math.Max(scr.Top, Math.Min(Cursor.Position.Y - readHeight / 2, scr.Bottom - readHeight));
            area = new Rectangle(scr.Left, top, scr.Width, readHeight);
        }
        var shot = CaptureScreen(scr);
        long captured = sw.ElapsedMilliseconds;
        if (lastShot != null) lastShot.Dispose();
        lastShot = shot; // the card screenshot: the whole screen as it was when the key was pressed
        byte[] gray = GrayBytes(shot, new Rectangle(area.X - scr.X, area.Y - scr.Y, area.Width, area.Height));
        int seq = ++ocrSeq;
        string file = Path.Combine(Path.GetTempPath(), "hotaru-" + Pid + "-" + seq + ".gray");
        File.WriteAllBytes(file, gray);
        Send("log", "msg", "read " + area.Width + "x" + area.Height + ": capture " + captured + " ms, prepare " + (sw.ElapsedMilliseconds - captured) + " ms");
        Send("ocr", "raw", file, "w", area.Width, "h", area.Height, "scale", 1, "seq", seq);
    }

    /// <summary>Remove frames a server never picked up (it deletes each one it reads), from this or an earlier run.</summary>
    static void CleanReadFiles()
    {
        try
        {
            foreach (var f in Directory.GetFiles(Path.GetTempPath(), "hotaru-*.gray"))
                if (File.GetLastWriteTimeUtc(f) < DateTime.UtcNow.AddMinutes(-1)) File.Delete(f);
        }
        catch (Exception) { /* best effort */ }
    }

    static string JpegBase64(Bitmap src, double maxLong, long quality)
    {
        double k = Math.Min(1.0, maxLong / Math.Max(src.Width, src.Height));
        using (var small = new Bitmap(src, (int)(src.Width * k), (int)(src.Height * k)))
        using (var ms = new MemoryStream())
        {
            var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), delegate (ImageCodecInfo c) { return c.MimeType == "image/jpeg"; });
            using (var ps = new EncoderParameters(1))
            {
                ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                small.Save(ms, enc, ps);
            }
            return Convert.ToBase64String(ms.ToArray());
        }
    }

    /// <summary>The pixels of `r` in `src` as tightly packed 8-bit gray, row by row from the top.</summary>
    static byte[] GrayBytes(Bitmap src, Rectangle r)
    {
        int w = r.Width, h = r.Height;
        var gray = new byte[w * h];
        var d = src.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            var row = new byte[w * 3];
            for (int y = 0; y < h; y++)
            {
                Marshal.Copy(new IntPtr(d.Scan0.ToInt64() + (long)y * d.Stride), row, 0, w * 3);
                int o = y * w;
                for (int x = 0, i = 0; x < w; x++, i += 3) gray[o + x] = (byte)((row[i] + row[i + 1] * 6 + row[i + 2] * 3) / 10); // B, G, R
            }
        }
        finally { src.UnlockBits(d); }
        return gray;
    }

    static void DoDescribe()
    {
        var scr = ScreenUnderCursor();
        HideForCapture();
        using (var shot = CaptureScreen(scr)) Send("describe", "jpeg", JpegBase64(shot, 1568, 85));
        Toast("Asking Claude…");
    }
}
