using System;
using System.Drawing;

/// <summary>Colours of the popup and toasts: the same values as the CSS tokens in static/style.css (keep them in step).</summary>
class Palette
{
    public Color Page, Ink, Ink2, Muted, Line, Hair, Red, Hl, Ok, ToastBg, ToastFg, Shadow;

    public static readonly Palette Light = new Palette
    {
        Page = Color.FromArgb(247, 239, 225), Ink = Color.FromArgb(58, 40, 30), Ink2 = Color.FromArgb(92, 69, 53), Muted = Color.FromArgb(125, 102, 83),
        Line = Color.FromArgb(58, 40, 30), Hair = Color.FromArgb(217, 200, 174), Red = Color.FromArgb(168, 57, 43), Hl = Color.FromArgb(240, 195, 106),
        Ok = Color.FromArgb(74, 122, 53), ToastBg = Color.FromArgb(58, 40, 30), ToastFg = Color.FromArgb(247, 239, 225), Shadow = Color.FromArgb(46, 58, 40, 30)
    };

    public static readonly Palette Dark = new Palette
    {
        Page = Color.FromArgb(42, 30, 24), Ink = Color.FromArgb(241, 229, 211), Ink2 = Color.FromArgb(207, 191, 168), Muted = Color.FromArgb(163, 144, 120),
        Line = Color.FromArgb(140, 119, 99), Hair = Color.FromArgb(67, 52, 41), Red = Color.FromArgb(232, 138, 120), Hl = Color.FromArgb(229, 180, 90),
        Ok = Color.FromArgb(155, 194, 122), ToastBg = Color.FromArgb(58, 43, 34), ToastFg = Color.FromArgb(241, 229, 211), Shadow = Color.FromArgb(150, 0, 0, 0)
    };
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
