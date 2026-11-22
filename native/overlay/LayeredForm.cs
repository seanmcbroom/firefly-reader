// Base class for the helper's per-pixel-alpha windows, and the per-character hover box.
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;

/// <summary>Per-pixel-alpha window that never takes focus. Pixels with alpha 0 let clicks through to the game.</summary>
class LayeredForm : Form
{
    readonly bool clickThrough;
    public bool Excluded; // hidden from screen capture when Windows allows it (best effort; not required)
    /// <summary>
    /// When set, the window is kept just under that one instead of on top of every window (a popup under the nested popup opened
    /// from it: every redraw would otherwise bring it back on top).
    /// </summary>
    public IntPtr Below = IntPtr.Zero;

    public LayeredForm(bool clickThrough)
    {
        this.clickThrough = clickThrough;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        var unused = Handle; // force handle creation now
        // HOTARU_DEBUG_CAPTURE=1 keeps the overlay visible to screenshots (for testing it).
        Excluded = Environment.GetEnvironmentVariable("HOTARU_DEBUG_CAPTURE") == null
            && Native.SetWindowDisplayAffinity(Handle, 0x11); // WDA_EXCLUDEFROMCAPTURE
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
        var blend = new Native.BLENDFUNCTION { BlendOp = 0, SourceConstantAlpha = 255, AlphaFormat = 1 }; // AC_SRC_OVER, AC_SRC_ALPHA
        Native.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, 2); // ULW_ALPHA
        Native.SelectObject(memDc, old);
        Native.DeleteObject(hBmp);
        Native.DeleteDC(memDc);
        Native.ReleaseDC(IntPtr.Zero, screenDc);
        if (!show) return;
        Native.ShowWindow(Handle, 4); // SW_SHOWNOACTIVATE
        Native.SetWindowPos(Handle, Below != IntPtr.Zero ? Below : Native.HWND_TOPMOST, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // NOSIZE|NOMOVE|NOACTIVATE
    }

    public void HideWindow() { Native.ShowWindow(Handle, 0); } // SW_HIDE
}

/// <summary>One recognized character, in pixels of the area that was read; `Line` numbers the OCR line it came from.</summary>
class Box
{
    public string C;
    public int X, Y, W, H, Line;
    public Rectangle Rect { get { return new Rectangle(X, Y, W, H); } }
}
