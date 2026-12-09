// GDI+ helpers: DPI scale, transparent canvases, rounded rectangles, private fonts, font fallback.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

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

    /// <summary>
    /// How to draw text on an opaque card: ClearType when Windows uses it (greyscale GDI+ text reads thin at 96-144 DPI),
    /// otherwise greyscale. Only for text over opaque pixels: ClearType over transparent ones leaves fringes.
    /// </summary>
    public static TextRenderingHint TextHint()
    {
        return SystemInformation.IsFontSmoothingEnabled && SystemInformation.FontSmoothingType == 2
            ? TextRenderingHint.ClearTypeGridFit : TextRenderingHint.AntiAliasGridFit;
    }

    /// <summary>`measure` run on a Graphics that lays text out as TextCanvas draws it (with TextHint()).</summary>
    public static T Measure<T>(Func<Graphics, T> measure)
    {
        using (var bmp = new Bitmap(1, 1))
        using (var g = Graphics.FromImage(bmp))
        {
            g.TextRenderingHint = TextHint();
            return measure(g);
        }
    }

    /// <summary>How much of GDI+ ClearType's colour fringing is kept, in percent (its weight is always kept).</summary>
    const int ClearTypeColour = 25;

    /// <summary>
    /// A transparent w x h canvas with `paint` drawn on it, text in TextHint(). GDI+ ClearType has strong colour fringes, so
    /// with ClearType it is painted twice, greyscale then ClearType (the last pass is the one whose layout state remains),
    /// and only ClearType's colour is toned down: each pixel keeps ClearType's average darkening over the greyscale one and
    /// ClearTypeColour percent of its colour. Pixels without text are the same in both passes and stay as they are. The
    /// caller disposes the bitmap.
    /// </summary>
    public static Bitmap TextCanvas(int w, int h, Action<Graphics> paint)
    {
        var hint = TextHint();
        var bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
        if (hint != TextRenderingHint.ClearTypeGridFit)
        {
            using (var g = Canvas(bmp)) { g.TextRenderingHint = hint; paint(g); }
            return bmp;
        }
        using (var grey = new Bitmap(w, h, PixelFormat.Format32bppPArgb))
        {
            using (var g = Canvas(grey)) { g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit; paint(g); }
            using (var g = Canvas(bmp)) { g.TextRenderingHint = hint; paint(g); }
            Soften(bmp, grey);
        }
        return bmp;
    }

    /// <summary>ct = grey + mean(d) + ClearTypeColour% of (d - mean(d)), d = ct - grey per channel (premultiplied BGRA).</summary>
    static void Soften(Bitmap ct, Bitmap grey)
    {
        var r = new Rectangle(0, 0, ct.Width, ct.Height);
        BitmapData dc = ct.LockBits(r, ImageLockMode.ReadWrite, PixelFormat.Format32bppPArgb);
        BitmapData dg = grey.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
        try
        {
            int n = dc.Stride * ct.Height;
            byte[] c = new byte[n], gr = new byte[n];
            Marshal.Copy(dc.Scan0, c, 0, n);
            Marshal.Copy(dg.Scan0, gr, 0, n);
            for (int i = 0; i < n; i += 4)
            {
                int d0 = c[i] - gr[i], d1 = c[i + 1] - gr[i + 1], d2 = c[i + 2] - gr[i + 2];
                if (d0 == 0 && d1 == 0 && d2 == 0) continue;
                int mean = (d0 + d1 + d2) / 3, a = c[i + 3];
                c[i] = Clamp(gr[i] + mean + (d0 - mean) * ClearTypeColour / 100, a);
                c[i + 1] = Clamp(gr[i + 1] + mean + (d1 - mean) * ClearTypeColour / 100, a);
                c[i + 2] = Clamp(gr[i + 2] + mean + (d2 - mean) * ClearTypeColour / 100, a);
            }
            Marshal.Copy(c, 0, dc.Scan0, n);
        }
        finally
        {
            ct.UnlockBits(dc);
            grey.UnlockBits(dg);
        }
    }

    static byte Clamp(int v, int max) { return (byte)(v < 0 ? 0 : v > max ? max : v); }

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
