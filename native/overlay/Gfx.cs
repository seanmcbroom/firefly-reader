// GDI+ helpers: DPI scale, transparent canvases, rounded rectangles, private fonts, font fallback.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;

static class Gfx
{
    /// <summary>System DPI as a multiplier (1.0 at 96 DPI). The helper is system-DPI aware, so this matches physical pixels.</summary>
    public static float Ui()
    {
        try { return Native.GetDpiForSystem() / 96f; } catch (EntryPointNotFoundException) { return 1f; }
    }

    /// <summary>A Graphics on `bmp`, cleared to transparent and anti-aliased: the canvas of a layered window. The caller disposes it.</summary>
    public static Graphics Canvas(Bitmap bmp)
    {
        var g = Graphics.FromImage(bmp);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.Clear(Color.Transparent);
        return g;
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

    public static void FillRounded(Graphics g, Color c, RectangleF r, float rad)
    {
        using (var b = new SolidBrush(c))
        using (var p = Rounded(r, rad)) g.FillPath(b, p);
    }

    /// <summary>A one-pixel outline.</summary>
    public static void DrawRounded(Graphics g, Color c, RectangleF r, float rad)
    {
        using (var pen = new Pen(c, 1))
        using (var p = Rounded(r, rad)) g.DrawPath(pen, p);
    }

    static PrivateFontCollection privateFonts; // kept for the process lifetime: the families it hands out point into it

    /// <summary>
    /// The family in the given font files (in `dir`), loaded privately so it needn't be installed; null if any is missing or
    /// unreadable. Several files of one family (Regular + Bold) become one family with real bold.
    /// </summary>
    public static FontFamily PrivateFamily(string dir, params string[] files)
    {
        try
        {
            var pfc = new PrivateFontCollection();
            foreach (var f in files) pfc.AddFontFile(Path.Combine(dir, f));
            if (pfc.Families.Length != 1) { pfc.Dispose(); return null; }
            privateFonts = pfc;
            return pfc.Families[0];
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("font: " + e.Message); // the server logs it as "[overlay stderr]"
            return null;
        }
    }

    /// <summary>First installed family from the list, so a missing font falls back to the next instead of GDI+'s default.</summary>
    public static string Family(params string[] names)
    {
        foreach (var n in names)
            foreach (var f in FontFamily.Families)
                if (string.Equals(f.Name, n, StringComparison.OrdinalIgnoreCase)) return f.Name;
        return names[names.Length - 1];
    }
}
