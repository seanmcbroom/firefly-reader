// GDI+ helpers: DPI scale, rounded rectangles, font fallback, tally marks.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;

static class Gfx
{
    /// <summary>System DPI as a multiplier (1.0 at 96 DPI). The helper is system-DPI aware, so this matches physical pixels.</summary>
    public static float Ui()
    {
        try { return Native.GetDpiForSystem() / 96f; } catch (EntryPointNotFoundException) { return 1f; }
    }

    public static GraphicsPath Rounded(RectangleF r, float rad)
    {
        var p = new GraphicsPath();
        float d = Math.Max(0.01f, rad * 2);
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    /// <summary>First installed family from the list, so a missing font falls back to the next instead of GDI+'s default.</summary>
    public static string Family(params string[] names)
    {
        foreach (var n in names)
            foreach (var f in FontFamily.Families)
                if (string.Equals(f.Name, n, StringComparison.OrdinalIgnoreCase)) return f.Name;
        return names[names.Length - 1];
    }

    /// <summary>
    /// Tally marks for n (gates of five: four strokes crossed by a diagonal; from ten up a single gate, with the number drawn by the
    /// caller). Returns the width used; draws only when asked, so it can be used to measure.
    /// </summary>
    public static float Tally(Graphics g, int n, float x, float y, float h, Color c, float lw, bool draw)
    {
        int gates = n >= 10 ? 1 : n / 5, rem = n >= 10 ? 0 : n % 5;
        float s = Math.Max(3f, h * 0.3f), cx = x;
        using (var pen = new Pen(c, lw))
        {
            pen.StartCap = LineCap.Flat; pen.EndCap = LineCap.Flat;
            for (int k = 0; k < gates; k++)
            {
                if (draw)
                {
                    for (int i = 0; i < 4; i++) g.DrawLine(pen, cx + i * s, y, cx + i * s, y + h);
                    g.DrawLine(pen, cx - s * 0.5f, y + h * 0.78f, cx + 3 * s + s * 0.5f, y + h * 0.22f);
                }
                cx += 3 * s + s * 1.7f;
            }
            for (int i = 0; i < rem; i++)
            {
                if (draw) g.DrawLine(pen, cx, y, cx, y + h);
                cx += s;
            }
        }
        return cx - x;
    }
}
