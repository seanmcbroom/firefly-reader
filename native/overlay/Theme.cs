// The popup's two palettes (light and dark, matching the CSS tokens) and which one is in use.
using System;
using System.Drawing;

/// <summary>Colours of the popup and toasts: the same values as the CSS tokens in static/style.css (keep them in step).</summary>
class Palette
{
    // Hl mirrors --hl for completeness; the hover layer draws its own brighter highlighter (TextLayer).
    public Color Page, Ink, Ink2, Muted, Line, Hair, Red, Hl, Ok, ToastBg, ToastFg, Shadow;
    /// <summary>
    /// Gloss tag chip colours: Jitendex's own, one per kind of tag, the same in light and dark (--tag-* in the CSS),
    /// with white labels (--on-tag).
    /// </summary>
    public static readonly Color TagPos = Color.FromArgb(0x56, 0x56, 0x56), TagMisc = Color.FromArgb(0xa5, 0x2a, 0x2a),
        TagField = Color.FromArgb(0x80, 0x00, 0x80), TagDialect = Color.FromArgb(0x00, 0x80, 0x00),
        TagKana = Color.FromArgb(0xdc, 0x14, 0x3c), OnTag = Color.White;

    public static readonly Palette Light = new Palette
    {
        Page = Color.FromArgb(247, 239, 225), Ink = Color.FromArgb(58, 40, 30), Ink2 = Color.FromArgb(92, 69, 53), Muted = Color.FromArgb(125, 102, 83),
        Line = Color.FromArgb(58, 40, 30), Hair = Color.FromArgb(217, 200, 174), Red = Color.FromArgb(168, 57, 43), Hl = Color.FromArgb(240, 195, 106),
        Ok = Color.FromArgb(74, 122, 53), ToastBg = Color.FromArgb(58, 40, 30), ToastFg = Color.FromArgb(247, 239, 225), Shadow = Color.FromArgb(46, 58, 40, 30)
    };

    /// <summary>Ink at night: near-black, warm grey and cream, no orange.</summary>
    public static readonly Palette Dark = new Palette
    {
        Page = Color.FromArgb(23, 21, 20), Ink = Color.FromArgb(236, 230, 221), Ink2 = Color.FromArgb(200, 192, 180), Muted = Color.FromArgb(150, 141, 130),
        Line = Color.FromArgb(107, 100, 92), Hair = Color.FromArgb(42, 38, 35), Red = Color.FromArgb(224, 128, 111), Hl = Color.FromArgb(214, 196, 143),
        Ok = Color.FromArgb(155, 194, 122), ToastBg = Color.FromArgb(36, 33, 30), ToastFg = Color.FromArgb(236, 230, 221), Shadow = Color.FromArgb(153, 0, 0, 0)
    };

    /// <summary>
    /// A stored tag's chip colour and label: part-of-speech tags are bare ("noun"); misc, field, dialect and "kana" (usually
    /// written in kana) tags carry the prefix the cache builder gives them ("m:colloquial", "f:food", "d:Kansai", "u:kana").
    /// Keep in step with parseTag() in src/web/text/pos.ts.
    /// </summary>
    public static Color TagKind(string tag, out string label)
    {
        label = tag;
        if (tag.Length < 2 || tag[1] != ':') return TagPos;
        switch (tag[0])
        {
            case 'm': label = tag.Substring(2); return TagMisc;
            case 'f': label = tag.Substring(2); return TagField;
            case 'd': label = tag.Substring(2); return TagDialect;
            case 'u': label = tag.Substring(2); return TagKana;
        }
        return TagPos;
    }
}

/// <summary>Light or dark, as chosen in the page (light / dark / auto). Auto follows Windows' "app mode" setting, read when a popup is shown.</summary>
static class Theme
{
    public static string Mode = "auto";

    public static Palette Current() { return IsLight() ? Palette.Light : Palette.Dark; }

    static bool IsLight()
    {
        if (Mode == "light") return true;
        if (Mode == "dark") return false;
        try
        {
            object v = Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
            return v == null || Convert.ToInt32(v) != 0;
        }
        catch (Exception) { return true; }
    }
}
