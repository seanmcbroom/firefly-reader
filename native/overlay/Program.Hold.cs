// Program, part 2: hold to read, the free cursor, and the actions (read the screen, ask the tutor).
using System;
using System.Collections.Generic;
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
        if (boxesSeq != ocrSeq) Send("ocrCancel", "seq", ocrSeq); // released before the text was back: it would never be shown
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
        return Native.GetClipCursor(out clip) && (clip.right - clip.left < scr.Width || clip.bottom - clip.top < scr.Height);
    }

    static void EngageFreeCursor()
    {
        if (freeCursor == "off" || shield.Visible) return;
        if (freeCursor != "always" && !CursorCaptured()) return;
        gameWindow = Native.GetForegroundWindow();
        shield.Bounds = ScreenUnderCursor();
        shield.Show();
        tutorWin.Raise(); // the tutor's panel stays above the shield, so its × and wheel still reach it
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
        popup.ShowToast(msg, new Point(Math.Max(scr.Left, Math.Min(p.X + 16, scr.Right - 380)), Math.Min(p.Y + 24, scr.Bottom - 60)));
    }

    static void HideForCapture()
    {
        popup.HideWindow();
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
        MarkClip(); // the card clip is cut around this moment
        long captured = sw.ElapsedMilliseconds;
        if (lastShot != null) lastShot.Dispose();
        lastShot = shot; // the card screenshot: the whole screen as it was when the key was pressed
        byte[] gray = GrayBytes(shot, new Rectangle(area.X - scr.X, area.Y - scr.Y, area.Width, area.Height));
        int seq = ++ocrSeq;
        string file = Path.Combine(Path.GetTempPath(), "yomiberry-" + Pid + "-" + seq + ".gray");
        File.WriteAllBytes(file, gray);
        Send("log", "msg", "read " + area.Width + "x" + area.Height + ": capture " + captured + " ms, prepare " + (sw.ElapsedMilliseconds - captured) + " ms");
        Send("ocr", "raw", file, "w", area.Width, "h", area.Height, "scale", 1, "seq", seq);
    }

    /// <summary>Remove frames and clips a server never picked up (it deletes each one it reads), from this or an earlier run.</summary>
    static void CleanReadFiles()
    {
        try
        {
            foreach (string pattern in new[] { "yomiberry-*.gray", "yomiberry-*.pcm" })
                foreach (var f in Directory.GetFiles(Path.GetTempPath(), pattern))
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

    // ---- tutor ----
    /// <summary>
    /// The tutor key: ask about the screen under the cursor (sent only when the setting says so) and open the panel there, or,
    /// with the panel up, close it (an unfinished answer is stopped, so no more is spent on it).
    /// </summary>
    static void ToggleTutor()
    {
        if (tutorWin.Showing) { CloseTutor(); return; }
        var scr = ScreenUnderCursor();
        tutorSeq++;
        tutorDone = false;
        if (tutorScreenshot)
        {
            HideForCapture();
            using (var shot = CaptureScreen(scr)) Send("tutor", "seq", tutorSeq, "jpeg", JpegBase64(shot, 1568, 85));
        }
        else Send("tutor", "seq", tutorSeq);
        tutorWin.Open(scr, tutorKey);
    }

    static void CloseTutor()
    {
        if (!tutorWin.Showing) return;
        tutorWin.Dismiss();
        if (!tutorDone) Send("tutorClose", "seq", tutorSeq);
        tutorDone = true;
    }

    /// <summary>The answer so far, for the question the panel shows.</summary>
    static void OnTutorText(Dictionary<string, object> m)
    {
        if (I(m["seq"]) != tutorSeq || !tutorWin.Showing) return;
        bool done = m.ContainsKey("done") && m["done"] is bool && (bool)m["done"];
        if (done) tutorDone = true;
        tutorWin.Update(Dict.Str(m, "title"), Dict.Str(m, "text"), Dict.Str(m, "error"), done);
    }
}
