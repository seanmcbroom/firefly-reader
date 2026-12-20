// The popup's palettes (Light, Cocoa, Dark, Hanami: the CSS tokens' values) and which one is in use.
using System;
using System.Drawing;

/// <summary>Colours of the popup and toasts: the same values as the CSS tokens in static/style.css (keep them in step).</summary>
class Palette
{
    // Hl is --hl: the ★ common badge, and the word a nested popup was opened for. The hover layer draws the video highlighter
    // instead (VtHl, TextLayer).
    public Color Page, Ink, Ink2, Muted, Line, Hair, Red, Hl, Ok, ToastBg, ToastFg, Shadow;
    /// <summary>--on-hl (text on the highlighter) and --hl-soft (an example sentence's keyword).</summary>
    public Color OnHl, HlSoft;
    /// <summary>--primary and --on-primary (the add-to-Anki key under the mouse), --red-wash (that key when adding failed).</summary>
    public Color Primary, OnPrimary, RedWash;
    /// <summary>Native only: the band under each dictionary's name in a merged entry, and the scrollbar's thumb.</summary>
    public Color Band, Thumb;
    /// <summary>The rules and labels of a Jitendex sense's boxes: --box-info, -note, -origin, -see, -antonym.</summary>
    public Color BoxInfo, BoxNote, BoxOrigin, BoxSee, BoxAntonym;
    /// <summary>
    /// Gloss tag chip colours: Jitendex's own, one per kind of tag, the same in light and dark (--tag-* in the CSS),
    /// with white labels (--on-tag).
    /// </summary>
    public static readonly Color TagPos = Color.FromArgb(0x56, 0x56, 0x56), TagMisc = Color.FromArgb(0xa5, 0x2a, 0x2a),
        TagField = Color.FromArgb(0x80, 0x00, 0x80), TagDialect = Color.FromArgb(0x00, 0x80, 0x00),
        TagKana = Color.FromArgb(0xdc, 0x14, 0x3c), OnTag = Color.White;
    /// <summary>A frequency dictionary's name on its tag (--tag-freq), white text (--on-tag).</summary>
    public static readonly Color TagFreq = Color.FromArgb(0x2e, 0x6b, 0x3f);
    /// <summary>The forms table's outdated/old marks (--tag-old) and the "wasei" chip, dark text on orange (--tag-wasei, --on-tag-wasei).</summary>
    public static readonly Color TagOld = Color.FromArgb(0x2c, 0x4f, 0xa8), TagWasei = Color.FromArgb(0xf0, 0xa0, 0x20),
        OnTagWasei = Color.FromArgb(0x1c, 0x1c, 0x1c);
    /// <summary>
    /// The highlighter over a game's text (the hover layer): the page's over video, the same in every theme, since it reads on
    /// any picture (--vt-hl underline, --vt-hl-wash fill).
    /// </summary>
    public static readonly Color VtHl = Color.FromArgb(0xff, 0xe1, 0x4d), VtHlWash = Color.FromArgb(102, 0xff, 0xe1, 0x4d);

    // The sense boxes' colours of the light themes (Light, Cocoa, Hanami share them, as in the CSS).
    static readonly Color LightBoxInfo = Color.FromArgb(0x3f, 0x6a, 0x2b), LightBoxNote = Color.FromArgb(0x86, 0x56, 0x0a),
        LightBoxOrigin = Color.FromArgb(0x7a, 0x3a, 0x78), LightBoxSee = Color.FromArgb(0x3f, 0x57, 0x94), LightBoxAntonym = Color.FromArgb(0x8a, 0x44, 0x20);

    /// <summary>Cocoa: latte paper and cocoa ink (a light theme; --* tokens under [data-theme="cocoa"]).</summary>
    public static readonly Palette Cocoa = new Palette
    {
        Page = Color.FromArgb(0xf7, 0xef, 0xe1), Ink = Color.FromArgb(0x3a, 0x28, 0x1e), Ink2 = Color.FromArgb(0x5c, 0x45, 0x35), Muted = Color.FromArgb(0x6b, 0x54, 0x44),
        Line = Color.FromArgb(0x3a, 0x28, 0x1e), Hair = Color.FromArgb(0xd9, 0xc8, 0xae), Red = Color.FromArgb(0xa8, 0x39, 0x2b), Hl = Color.FromArgb(0xf0, 0xc3, 0x6a),
        Ok = Color.FromArgb(0x3f, 0x6a, 0x2b), ToastBg = Color.FromArgb(0x3a, 0x28, 0x1e), ToastFg = Color.FromArgb(0xf7, 0xef, 0xe1), Shadow = Color.FromArgb(46, 0x3a, 0x28, 0x1e),
        OnHl = Color.FromArgb(0x3a, 0x28, 0x1e), HlSoft = Color.FromArgb(153, 0xf0, 0xc3, 0x6a),
        Primary = Color.FromArgb(0x4a, 0x34, 0x28), OnPrimary = Color.FromArgb(0xf7, 0xef, 0xe1), RedWash = Color.FromArgb(23, 0xa8, 0x39, 0x2b),
        Band = Color.FromArgb(16, 0x3a, 0x28, 0x1e), Thumb = Color.FromArgb(150, 0x6b, 0x54, 0x44),
        BoxInfo = LightBoxInfo, BoxNote = LightBoxNote, BoxOrigin = LightBoxOrigin, BoxSee = LightBoxSee, BoxAntonym = LightBoxAntonym
    };

    /// <summary>Light: white paper and graphite ink (--* tokens under :root / [data-theme="light"]).</summary>
    public static readonly Palette Light = new Palette
    {
        Page = Color.FromArgb(0xff, 0xff, 0xff), Ink = Color.FromArgb(0x1c, 0x1e, 0x21), Ink2 = Color.FromArgb(0x43, 0x47, 0x4d), Muted = Color.FromArgb(0x5b, 0x60, 0x68),
        Line = Color.FromArgb(0x1c, 0x1e, 0x21), Hair = Color.FromArgb(0xdc, 0xdf, 0xe4), Red = Color.FromArgb(0xb3, 0x26, 0x1e), Hl = Color.FromArgb(0xfb, 0xd7, 0x5b),
        Ok = Color.FromArgb(0x2f, 0x6b, 0x2f), ToastBg = Color.FromArgb(0x1c, 0x1e, 0x21), ToastFg = Color.FromArgb(0xff, 0xff, 0xff), Shadow = Color.FromArgb(36, 0x1c, 0x1e, 0x21),
        OnHl = Color.FromArgb(0x1c, 0x1e, 0x21), HlSoft = Color.FromArgb(140, 0xfb, 0xd7, 0x5b),
        Primary = Color.FromArgb(0x1c, 0x1e, 0x21), OnPrimary = Color.FromArgb(0xff, 0xff, 0xff), RedWash = Color.FromArgb(20, 0xb3, 0x26, 0x1e),
        Band = Color.FromArgb(16, 0x1c, 0x1e, 0x21), Thumb = Color.FromArgb(150, 0x5b, 0x60, 0x68),
        BoxInfo = LightBoxInfo, BoxNote = LightBoxNote, BoxOrigin = LightBoxOrigin, BoxSee = LightBoxSee, BoxAntonym = LightBoxAntonym
    };

    /// <summary>Hanami: cherry blossom pink and plum ink (a light theme; --* tokens under [data-theme="hanami"]).</summary>
    public static readonly Palette Hanami = new Palette
    {
        Page = Color.FromArgb(0xfd, 0xf0, 0xf2), Ink = Color.FromArgb(0x3d, 0x22, 0x30), Ink2 = Color.FromArgb(0x5e, 0x3a, 0x4b), Muted = Color.FromArgb(0x72, 0x50, 0x5f),
        Line = Color.FromArgb(0x3d, 0x22, 0x30), Hair = Color.FromArgb(0xeb, 0xc6, 0xd1), Red = Color.FromArgb(0xb0, 0x2a, 0x47), Hl = Color.FromArgb(0xf5, 0xa8, 0xbe),
        Ok = Color.FromArgb(0x3f, 0x6a, 0x2b), ToastBg = Color.FromArgb(0x3d, 0x22, 0x30), ToastFg = Color.FromArgb(0xfd, 0xf0, 0xf2), Shadow = Color.FromArgb(46, 0x3d, 0x22, 0x30),
        OnHl = Color.FromArgb(0x3d, 0x22, 0x30), HlSoft = Color.FromArgb(153, 0xf5, 0xa8, 0xbe),
        Primary = Color.FromArgb(0x6b, 0x2a, 0x46), OnPrimary = Color.FromArgb(0xfd, 0xf0, 0xf2), RedWash = Color.FromArgb(23, 0xb0, 0x2a, 0x47),
        Band = Color.FromArgb(16, 0x3d, 0x22, 0x30), Thumb = Color.FromArgb(150, 0x72, 0x50, 0x5f),
        BoxInfo = LightBoxInfo, BoxNote = LightBoxNote, BoxOrigin = LightBoxOrigin, BoxSee = LightBoxSee, BoxAntonym = LightBoxAntonym
    };

    /// <summary>Dark, ink at night: near-black, warm grey and cream, no orange (--* tokens under [data-theme="dark"]).</summary>
    public static readonly Palette Dark = new Palette
    {
        Page = Color.FromArgb(0x17, 0x15, 0x14), Ink = Color.FromArgb(0xec, 0xe6, 0xdd), Ink2 = Color.FromArgb(0xc8, 0xc0, 0xb4), Muted = Color.FromArgb(0x96, 0x8d, 0x82),
        Line = Color.FromArgb(0x6b, 0x64, 0x5c), Hair = Color.FromArgb(0x2a, 0x26, 0x23), Red = Color.FromArgb(0xe0, 0x80, 0x6f), Hl = Color.FromArgb(0xd6, 0xc4, 0x8f),
        Ok = Color.FromArgb(0x9b, 0xc2, 0x7a), ToastBg = Color.FromArgb(0x24, 0x21, 0x1e), ToastFg = Color.FromArgb(0xec, 0xe6, 0xdd), Shadow = Color.FromArgb(153, 0x00, 0x00, 0x00),
        OnHl = Color.FromArgb(0x17, 0x15, 0x14), HlSoft = Color.FromArgb(71, 0xd6, 0xc4, 0x8f),
        Primary = Color.FromArgb(0xe6, 0xdf, 0xd3), OnPrimary = Color.FromArgb(0x17, 0x15, 0x14), RedWash = Color.FromArgb(31, 0xe0, 0x80, 0x6f),
        Band = Color.FromArgb(24, 0xec, 0xe6, 0xdd), Thumb = Color.FromArgb(150, 0x96, 0x8d, 0x82),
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
    /// Keep in step with parseTag() in src/shared/tags.ts.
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

/// <summary>
/// The palette chosen in the page (auto / light / cocoa / dark / hanami). Auto follows Windows' "app mode" setting, read when a
/// popup is shown: Light or Dark.
/// </summary>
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
