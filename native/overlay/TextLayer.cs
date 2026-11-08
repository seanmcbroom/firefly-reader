using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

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
