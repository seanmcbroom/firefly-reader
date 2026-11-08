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

    /// <summary>
    /// Read the whole screen under the cursor. Sent as an 8-bit grayscale BMP: recognition does not need colour, it is far quicker to
    /// write than a PNG is to compress, and it is a third of the size of a 24-bit BMP, which matters on a 2560x1440 screen.
    /// </summary>
    static void DoOcr()
    {
        HideForCapture();
        var sw = Stopwatch.StartNew();
        Rectangle scr = ScreenUnderCursor();
        // A strip around the cursor reads far faster than the whole screen: recognition time grows with the pixels.
        area = scr;
        if (readHeight > 0 && readHeight < scr.Height)
        {
            int top = Math.Max(scr.Top, Math.Min(Cursor.Position.Y - readHeight / 2, scr.Bottom - readHeight));
            area = new Rectangle(scr.Left, top, scr.Width, readHeight);
        }
        using (var shot = CaptureScreen(scr))
        {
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
            var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), delegate (ImageCodecInfo c) { return c.MimeType == "image/jpeg"; });
            using (var ps = new EncoderParameters(1))
            {
                ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                small.Save(ms, enc, ps);
            }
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
        var scr = ScreenUnderCursor();
        HideForCapture();
        using (var shot = CaptureScreen(scr)) Send("describe", "jpeg", JpegBase64(shot, 1568, 85));
        Toast("Asking Claude…");
    }
}
