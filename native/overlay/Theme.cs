// The popup's two palettes (light and dark, matching the CSS tokens) and which one is in use.
using System;
using System.Drawing;

/// <summary>Colours of the popup and toasts: the same values as the CSS tokens in static/style.css (keep them in step).</summary>
class Palette
{
    // Hl mirrors --hl for completeness; the hover layer draws its own brighter highlighter (TextLayer).
    public Color Page, Ink, Ink2, Muted, Line, Hair, Red, Hl, Ok, ToastBg, ToastFg, Shadow;
    /// <summary>--on-hl (text on the highlighter) and --hl-soft (an example sentence's keyword).</summary>
    public Color OnHl, HlSoft;
    /// <summary>The rules and labels of a Jitendex sense's boxes: --box-info, -note, -origin, -see, -antonym.</summary>
    public Color BoxInfo, BoxNote, BoxOrigin, BoxSee, BoxAntonym;
    /// <summary>
    /// Gloss tag chip colours: Jitendex's own, one per kind of tag, the same in light and dark (--tag-* in the CSS),
    /// with white labels (--on-tag).
    /// </summary>
    public static readonly Color TagPos = Color.FromArgb(0x56, 0x56, 0x56), TagMisc = Color.FromArgb(0xa5, 0x2a, 0x2a),
        TagField = Color.FromArgb(0x80, 0x00, 0x80), TagDialect = Color.FromArgb(0x00, 0x80, 0x00),
        TagKana = Color.FromArgb(0xdc, 0x14, 0x3c), OnTag = Color.White;
    /// <summary>The forms table's outdated/old marks (--tag-old) and the "wasei" chip, dark text on orange (--tag-wasei, --on-tag-wasei).</summary>
    public static readonly Color TagOld = Color.FromArgb(0x2c, 0x4f, 0xa8), TagWasei = Color.FromArgb(0xf0, 0xa0, 0x20),
        OnTagWasei = Color.FromArgb(0x1c, 0x1c, 0x1c);

    /// <summary>Cocoa: latte paper and cocoa ink (a light theme; --* tokens under [data-theme="cocoa"]).</summary>
    public static readonly Palette Cocoa = new Palette
    {
        Page = Color.FromArgb(247, 239, 225), Ink = Color.FromArgb(58, 40, 30), Ink2 = Color.FromArgb(92, 69, 53), Muted = Color.FromArgb(125, 102, 83),
        Line = Color.FromArgb(58, 40, 30), Hair = Color.FromArgb(217, 200, 174), Red = Color.FromArgb(168, 57, 43), Hl = Color.FromArgb(240, 195, 106),
        Ok = Color.FromArgb(74, 122, 53), ToastBg = Color.FromArgb(58, 40, 30), ToastFg = Color.FromArgb(247, 239, 225), Shadow = Color.FromArgb(46, 58, 40, 30),
        OnHl = Color.FromArgb(58, 40, 30), HlSoft = Color.FromArgb(153, 240, 195, 106),
        BoxInfo = Color.FromArgb(0x3f, 0x6a, 0x2b), BoxNote = Color.FromArgb(0x86, 0x56, 0x0a), BoxOrigin = Color.FromArgb(0x7a, 0x3a, 0x78),
        BoxSee = Color.FromArgb(0x3f, 0x57, 0x94), BoxAntonym = Color.FromArgb(0x8a, 0x44, 0x20)
    };

    /// <summary>Light: white paper and graphite ink (--* tokens under :root / [data-theme="light"]).</summary>
    public static readonly Palette Light = new Palette
    {
        Page = Color.FromArgb(0xff, 0xff, 0xff), Ink = Color.FromArgb(0x1c, 0x1e, 0x21), Ink2 = Color.FromArgb(0x43, 0x47, 0x4d), Muted = Color.FromArgb(0x5b, 0x60, 0x68),
        Line = Color.FromArgb(0x1c, 0x1e, 0x21), Hair = Color.FromArgb(0xdc, 0xdf, 0xe4), Red = Color.FromArgb(0xb3, 0x26, 0x1e), Hl = Color.FromArgb(0xfb, 0xd7, 0x5b),
        Ok = Color.FromArgb(0x2f, 0x6b, 0x2f), ToastBg = Color.FromArgb(0x1c, 0x1e, 0x21), ToastFg = Color.FromArgb(0xff, 0xff, 0xff), Shadow = Color.FromArgb(36, 0x1c, 0x1e, 0x21),
        OnHl = Color.FromArgb(0x1c, 0x1e, 0x21), HlSoft = Color.FromArgb(140, 0xfb, 0xd7, 0x5b),
        BoxInfo = Color.FromArgb(0x3f, 0x6a, 0x2b), BoxNote = Color.FromArgb(0x86, 0x56, 0x0a), BoxOrigin = Color.FromArgb(0x7a, 0x3a, 0x78),
        BoxSee = Color.FromArgb(0x3f, 0x57, 0x94), BoxAntonym = Color.FromArgb(0x8a, 0x44, 0x20)
    };

    /// <summary>Hanami: cherry blossom pink and plum ink (a light theme; --* tokens under [data-theme="hanami"]).</summary>
    public static readonly Palette Hanami = new Palette
    {
        Page = Color.FromArgb(0xfd, 0xf0, 0xf2), Ink = Color.FromArgb(0x3d, 0x22, 0x30), Ink2 = Color.FromArgb(0x5e, 0x3a, 0x4b), Muted = Color.FromArgb(0x72, 0x50, 0x5f),
        Line = Color.FromArgb(0x3d, 0x22, 0x30), Hair = Color.FromArgb(0xeb, 0xc6, 0xd1), Red = Color.FromArgb(0xb0, 0x2a, 0x47), Hl = Color.FromArgb(0xf5, 0xa8, 0xbe),
        Ok = Color.FromArgb(74, 122, 53), ToastBg = Color.FromArgb(0x3d, 0x22, 0x30), ToastFg = Color.FromArgb(0xfd, 0xf0, 0xf2), Shadow = Color.FromArgb(46, 0x3d, 0x22, 0x30),
        OnHl = Color.FromArgb(0x3d, 0x22, 0x30), HlSoft = Color.FromArgb(153, 0xf5, 0xa8, 0xbe),
        BoxInfo = Color.FromArgb(0x3f, 0x6a, 0x2b), BoxNote = Color.FromArgb(0x86, 0x56, 0x0a), BoxOrigin = Color.FromArgb(0x7a, 0x3a, 0x78),
        BoxSee = Color.FromArgb(0x3f, 0x57, 0x94), BoxAntonym = Color.FromArgb(0x8a, 0x44, 0x20)
    };

    /// <summary>Ink at night: near-black, warm grey and cream, no orange.</summary>
    public static readonly Palette Dark = new Palette
    {
        Page = Color.FromArgb(23, 21, 20), Ink = Color.FromArgb(236, 230, 221), Ink2 = Color.FromArgb(200, 192, 180), Muted = Color.FromArgb(150, 141, 130),
        Line = Color.FromArgb(107, 100, 92), Hair = Color.FromArgb(42, 38, 35), Red = Color.FromArgb(224, 128, 111), Hl = Color.FromArgb(214, 196, 143),
        Ok = Color.FromArgb(155, 194, 122), ToastBg = Color.FromArgb(36, 33, 30), ToastFg = Color.FromArgb(236, 230, 221), Shadow = Color.FromArgb(153, 0, 0, 0),
        OnHl = Color.FromArgb(23, 21, 20), HlSoft = Color.FromArgb(71, 214, 196, 143),
        BoxInfo = Color.FromArgb(0x9b, 0xc2, 0x7a), BoxNote = Color.FromArgb(0xd9, 0xb2, 0x5a), BoxOrigin = Color.FromArgb(0xc9, 0x9b, 0xd0),
        BoxSee = Color.FromArgb(0x8f, 0xa6, 0xe0), BoxAntonym = Color.FromArgb(0xe0, 0xa3, 0x9a)
    };

    /// <summary>A structured sense tag's chip colour, by its kind (pos, misc, field, dialect, kana; see DictTag in src/shared/api.ts).</summary>
    public static Color TagColor(string kind)
    {
        switch (kind)
        {
            case "misc": return TagMisc;
            case "field": return TagField;
            case "dialect": return TagDialect;
            case "kana": return TagKana;
        }
        return TagPos;
    }

    /// <summary>
    /// A plain gloss line's tag: its chip colour and label. Part-of-speech tags are bare ("noun"); misc, field, dialect and "kana"
    /// (usually written in kana) tags carry the prefix plainGlosses() gives them ("m:colloquial", "f:food", "d:Kansai", "u:kana").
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

    public static Palette Current()
    {
        if (Mode == "hanami") return Palette.Hanami;
        if (Mode == "cocoa") return Palette.Cocoa;
        return IsLight() ? Palette.Light : Palette.Dark;
    }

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
