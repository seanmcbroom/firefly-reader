// The hover layer: click-through boxes over the recognized characters, with only the hovered word drawn.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;

/// <summary>The invisible hover layer over the game's text.</summary>
class TextLayer : LayeredForm
{
    public readonly List<Box> Flat = new List<Box>();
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
    Rectangle area; // the screen area that was read; box coordinates are relative to it
    int lastHit = -1;

    public TextLayer() : base(true) { hookProc = MouseHook; }

    public void SetBoxes(Rectangle area, List<Box> boxes)
    {
        this.area = area;
        Flat.Clear();
        Flat.AddRange(boxes);
        ResetHover();
        Redraw();
        if (Held) HoverUnderCursor();
    }

    IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && (int)wParam == 0x200) // WM_MOUSEMOVE
        {
            var pt = Native.HookPoint(lParam);
            if (Ignore != null && Ignore(pt)) return Native.CallNextHookEx(hook, nCode, wParam, lParam);
            int i = HitTest(pt.X - area.X, pt.Y - area.Y);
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
        if (on && hook == IntPtr.Zero) hook = Native.HookMouse(hookProc);
        else if (!on && hook != IntPtr.Zero) { Native.UnhookWindowsHookEx(hook); hook = IntPtr.Zero; }
    }

    /// <summary>Only the highlighted word is drawn, into a small bitmap at its own position: the area is a whole screen.</summary>
    public void Redraw()
    {
        if (!Held || Flat.Count == 0 || area.Width <= 0) { SetHook(false); HideWindow(); return; }
        SetHook(true);
        int end = Math.Min(Hover + HoverLen, Flat.Count);
        if (Hover < 0 || HoverLen <= 0) { HideWindow(); return; }
        var u = Flat[Hover].Rect;
        for (int i = Hover + 1; i < end; i++) u = Rectangle.Union(u, Flat[i].Rect);
        using (var bmp = new Bitmap(u.Width, u.Height, PixelFormat.Format32bppPArgb))
        using (var g = Gfx.Canvas(bmp))
        {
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
            Present(bmp, area.X + u.X, area.Y + u.Y);
        }
    }

    int HitTest(int x, int y)
    {
        for (int i = 0; i < Flat.Count; i++) if (Flat[i].Rect.Contains(x, y)) return i;
        return -1;
    }

    /// <summary>Hide the boxes and stop watching the mouse.</summary>
    public void Clear()
    {
        Flat.Clear();
        ResetHover();
        SetHook(false);
        HideWindow();
    }

    /// <summary>The key was released: hide the layer but keep the boxes for the next hold.</summary>
    public void Conceal()
    {
        Held = false;
        ResetHover();
        SetHook(false);
        HideWindow();
    }

    void ResetHover() { Hover = -1; HoverLen = 0; lastHit = -1; }

    /// <summary>The mouse may already be resting on a box, and no WM_MOUSEMOVE will announce it.</summary>
    void HoverUnderCursor()
    {
        var p = Cursor.Position;
        int i = HitTest(p.X - area.X, p.Y - area.Y);
        if (i >= 0 && i != lastHit) { lastHit = i; if (OnHover != null) OnHover(i); }
    }
}
