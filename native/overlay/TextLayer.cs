// The hover layer: click-through boxes over the recognized characters, with only the hovered word drawn.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Windows.Forms;

/// <summary>
/// One recognized character, in pixels of the area that was read; `Line` numbers the OCR line it came from, and `Vertical`
/// says that line is a column (read top to bottom).
/// </summary>
class Box
{
    public string C;
    public int X, Y, W, H, Line;
    public bool Vertical;
    public Rectangle Rect { get { return new Rectangle(X, Y, W, H); } }
}

/// <summary>The invisible hover layer over the game's text.</summary>
class TextLayer : LayeredForm
{
    public readonly List<Box> Flat = new List<Box>();
    public int Hover = -1, HoverLen = 0;
    public Action<int> OnHover;
    /// <summary>Screen points where hover is ignored (the lookup popup sits over the text, and the mouse has to cross it).</summary>
    public Func<Point, bool> Ignore;
    /// <summary>True only while the hold key is down. Boxes are kept while hidden, so the next hold shows them.</summary>
    public bool Held;

    // The window itself is click-through (WS_EX_TRANSPARENT); hover follows raw mouse input, watched only while boxes are on
    // screen. It is posted to this thread, so hit-testing here never holds up the cursor.
    readonly RawMouse mouse;
    Rectangle area; // the screen area that was read; box coordinates are relative to it
    int lastHit = -1;

    public TextLayer(RawMouse mouse) : base(true)
    {
        this.mouse = mouse;
        mouse.OnMove = MouseMoved;
    }

    public void SetBoxes(Rectangle area, List<Box> boxes)
    {
        this.area = area;
        Flat.Clear();
        Flat.AddRange(boxes);
        ResetHover();
        Redraw();
        if (Held) MouseMoved(Cursor.Position); // the mouse may be resting on a box already: no move will announce it
    }

    void MouseMoved(Point pt)
    {
        if (Ignore != null && Ignore(pt)) return;
        int i = HitTest(pt.X - area.X, pt.Y - area.Y);
        if (i == lastHit) return;
        lastHit = i;
        if (OnHover != null) OnHover(i);
    }

    /// <summary>Only the highlighted word is drawn, into a small bitmap at its own position: the area is a whole screen.</summary>
    public void Redraw()
    {
        if (!Held || Flat.Count == 0 || area.Width <= 0) { mouse.WatchMoves(false); HideWindow(); return; }
        mouse.WatchMoves(true);
        int end = Math.Min(Hover + HoverLen, Flat.Count);
        if (Hover < 0 || HoverLen <= 0) { HideWindow(); return; }
        var u = Flat[Hover].Rect;
        for (int i = Hover + 1; i < end; i++) u = Rectangle.Union(u, Flat[i].Rect);
        using (var bmp = new Bitmap(u.Width, u.Height, PixelFormat.Format32bppPArgb))
        using (var g = Gfx.Canvas(bmp))
        {
            using (var hl = new SolidBrush(Palette.VtHlWash)) // the highlighter, as the page draws it over video
            using (var line = new Pen(Palette.VtHl, 2))
            {
                for (int i = Hover; i < end; i++)
                {
                    var r = new RectangleF(Flat[i].X - u.X, Flat[i].Y - u.Y, Flat[i].W, Flat[i].H);
                    g.FillRectangle(hl, r);
                    // The marker underlines a row; in a column it runs down the right side, as sidelines do in vertical text.
                    if (Flat[i].Vertical) g.DrawLine(line, r.Right - 1, r.Top, r.Right - 1, r.Bottom);
                    else g.DrawLine(line, r.Left, r.Bottom - 1, r.Right, r.Bottom - 1);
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
        mouse.WatchMoves(false);
        HideWindow();
    }

    /// <summary>The key was released: hide the layer but keep the boxes for the next hold.</summary>
    public void Conceal()
    {
        Held = false;
        ResetHover();
        mouse.WatchMoves(false);
        HideWindow();
    }

    void ResetHover() { Hover = -1; HoverLen = 0; lastHit = -1; }
}
