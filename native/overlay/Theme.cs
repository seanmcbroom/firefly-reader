using System;
using System.Drawing;

/// <summary>Colours of the popup and toasts: the same values as the CSS tokens in static/style.css (keep them in step).</summary>
class Palette
{
    public Color Page, Ink, Ink2, Muted, Line, Hair, Red, Hl, Ok, ToastBg, ToastFg, Shadow;
    /// <summary>Part-of-speech chip colours (--tag-* in the CSS), one per group of TagGroup().</summary>
    public Color TagNoun, TagVerb, TagAdj, TagAdv, TagOther;

    public static readonly Palette Light = new Palette
    {
        Page = Color.FromArgb(247, 239, 225), Ink = Color.FromArgb(58, 40, 30), Ink2 = Color.FromArgb(92, 69, 53), Muted = Color.FromArgb(125, 102, 83),
        Line = Color.FromArgb(58, 40, 30), Hair = Color.FromArgb(217, 200, 174), Red = Color.FromArgb(168, 57, 43), Hl = Color.FromArgb(240, 195, 106),
        Ok = Color.FromArgb(74, 122, 53), ToastBg = Color.FromArgb(58, 40, 30), ToastFg = Color.FromArgb(247, 239, 225), Shadow = Color.FromArgb(46, 58, 40, 30),
        TagNoun = Color.FromArgb(47, 93, 138), TagVerb = Color.FromArgb(47, 107, 58), TagAdj = Color.FromArgb(123, 61, 115),
        TagAdv = Color.FromArgb(134, 86, 10), TagOther = Color.FromArgb(107, 84, 68)
    };

    /// <summary>Ink at night: near-black, warm grey and cream, no orange.</summary>
    public static readonly Palette Dark = new Palette
    {
        Page = Color.FromArgb(23, 21, 20), Ink = Color.FromArgb(236, 230, 221), Ink2 = Color.FromArgb(200, 192, 180), Muted = Color.FromArgb(150, 141, 130),
        Line = Color.FromArgb(107, 100, 92), Hair = Color.FromArgb(42, 38, 35), Red = Color.FromArgb(224, 128, 111), Hl = Color.FromArgb(214, 196, 143),
        Ok = Color.FromArgb(155, 194, 122), ToastBg = Color.FromArgb(36, 33, 30), ToastFg = Color.FromArgb(236, 230, 221), Shadow = Color.FromArgb(153, 0, 0, 0),
        TagNoun = Color.FromArgb(143, 180, 221), TagVerb = Color.FromArgb(149, 201, 138), TagAdj = Color.FromArgb(214, 162, 204),
        TagAdv = Color.FromArgb(217, 178, 90), TagOther = Color.FromArgb(150, 141, 130)
    };

    /// <summary>
    /// The group a part-of-speech tag belongs to: noun, verb (conjugation classes and transitivity), adj, adv or other.
    /// Keep in step with tagGroup() in src/web/text/pos.ts.
    /// </summary>
    public static string TagGroup(string tag)
    {
        switch (tag)
        {
            case "noun": case "pronoun": case "numeric": case "counter":
                return "noun";
            case "suru": case "kuru": case "zuru": case "su-verb": case "ri-verb": case "nu-verb": case "verb": case "aux-verb":
            case "transitive": case "intransitive":
                return "verb";
            case "adjective": case "na-adj": case "no-adj": case "adjectival": case "taru": case "ku-adj": case "shiku": case "nari": case "aux-adj":
                return "adj";
            case "adverb": case "to-adverb":
                return "adv";
        }
        return tag.Contains("-dan") ? "verb" : "other"; // 5-dan, 1-dan, 5-dan (spec.), ...
    }

    public Color TagColor(string tag)
    {
        switch (TagGroup(tag))
        {
            case "noun": return TagNoun;
            case "verb": return TagVerb;
            case "adj": return TagAdj;
            case "adv": return TagAdv;
            default: return TagOther;
        }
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
