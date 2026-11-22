// The lookup popups: the first one, for a word on screen, and the nested ones opened from Japanese inside a popup.
using System;
using System.Collections.Generic;
using System.Drawing;

/// <summary>
/// The popups, level 0 at the bottom. Holding the read key over a popup's Japanese opens the next level for the word there
/// (Program.OnScan). A click outside every popup closes them all; a click inside one closes the ones above it. The windows are
/// made when first needed and reused. Each is kept just under the one above it (LayeredForm.Below), or a redraw (scrolling,
/// a hover) would bring it back on top.
/// </summary>
class PopupStack
{
    /// <summary>How deep popups nest; the deepest one is not scanned.</summary>
    public const int MaxLevels = 6;

    readonly RawMouse mouse;
    readonly List<PopupWindow> windows = new List<PopupWindow>();
    /// <summary>Called once for each new window, so the caller can hook its buttons up.</summary>
    public Action<PopupWindow> OnCreated;
    /// <summary>The first popup went away (a click outside, a new read, a toast): so did every nested one.</summary>
    public Action OnRootDismissed;
    /// <summary>A nested popup went away (its level is passed).</summary>
    public Action<int> OnLevelDismissed;

    public PopupStack(RawMouse mouse)
    {
        this.mouse = mouse;
        // Raw input arrives before the clicked window's own WM_LBUTTONDOWN, so the popups above are gone before a click acts.
        mouse.OnPress = delegate (Point p)
        {
            int k = LevelAt(p);
            if (k < 0) HideAll(); else HideAbove(k);
        };
    }

    public PopupWindow Root { get { return At(0); } }

    /// <summary>The window for `level`, made the first time it is needed.</summary>
    public PopupWindow At(int level)
    {
        while (windows.Count <= level)
        {
            int k = windows.Count;
            var w = new PopupWindow { Level = k };
            w.OnPinChanged = WatchPresses;
            w.OnDismissed = delegate { Dismissed(k); };
            windows.Add(w);
            if (OnCreated != null) OnCreated(w);
        }
        return windows[level];
    }

    /// <summary>Every popup made so far (settings apply to each; later ones get them when made).</summary>
    public void ForEach(Action<PopupWindow> act)
    {
        foreach (var w in windows) act(w);
    }

    /// <summary>The topmost popup showing at this screen point, or -1.</summary>
    public int LevelAt(Point p)
    {
        for (int k = windows.Count - 1; k >= 0; k--) if (windows[k].Covers(p)) return k;
        return -1;
    }

    /// <summary>True while some popup is up and covers this screen point.</summary>
    public bool Covers(Point p) { return LevelAt(p) >= 0; }

    public void HideAll() { HideAbove(-1); }

    /// <summary>Close every popup above `level` (from the top down).</summary>
    public void HideAbove(int level)
    {
        for (int k = windows.Count - 1; k > level; k--) windows[k].HideWindow();
    }

    /// <summary>The popup at `level` + 1 was just shown: keep `level` under it.</summary>
    public void Link(int level)
    {
        if (level + 1 < windows.Count) windows[level].Below = windows[level + 1].Handle;
    }

    /// <summary>Forget where each popup's last nested lookup was asked from (the key went down or up).</summary>
    public void ResetScans()
    {
        foreach (var w in windows) w.ResetScan();
    }

    void Dismissed(int level)
    {
        HideAbove(level);
        if (level > 0)
        {
            var parent = windows[level - 1];
            parent.Below = IntPtr.Zero;
            parent.ClearMark();
            if (OnLevelDismissed != null) OnLevelDismissed(level);
        }
        else if (OnRootDismissed != null) OnRootDismissed();
    }

    /// <summary>Raw mouse presses are watched only while a popup is up (for the click that closes it).</summary>
    void WatchPresses()
    {
        bool any = false;
        foreach (var w in windows) if (w.Showing) any = true;
        mouse.WatchPresses(any);
    }
}
