// Program, part 3: hover boxes, lookups and their popups (nested ones too), Anki cards, and the lookup history.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text;
using System.Windows.Forms;

static partial class Program
{
    // ---- overlay ----
    static void ShowBoxes(Dictionary<string, object> m)
    {
        if (m.ContainsKey("seq") && I(m["seq"]) != ocrSeq) return; // answer to an earlier press
        boxesSeq = ocrSeq;
        double k = Convert.ToDouble(m["scale"]);
        var boxes = new List<Box>();
        int lineNo = 0;
        foreach (Dictionary<string, object> line in (object[])m["lines"])
        {
            foreach (Dictionary<string, object> c in (object[])line["chars"])
            {
                boxes.Add(new Box
                {
                    C = (string)c["c"], Line = lineNo,
                    X = (int)Math.Floor(Convert.ToDouble(c["x"]) / k), Y = (int)Math.Floor(Convert.ToDouble(c["y"]) / k),
                    W = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["w"]) / k)), H = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["h"]) / k))
                });
            }
            lineNo++;
        }
        popups.HideAll();
        layer.SetBoxes(area, boxes); // shown only while the overlay key is held
        if (boxes.Count == 0) Toast(readHeight > 0 ? "No text found in the strip around the cursor" : "No text found");
    }

    static void OnHover(int i)
    {
        // Moving onto the popup (to read it or press +) keeps the pending count; moving off into empty space or onto another
        // character does not: a word you only passed over is not a lookup.
        if (i >= 0 || !popups.Covers(Cursor.Position)) StopSeen();
        layer.Hover = i; layer.HoverLen = 0;
        lookupId++;
        if (i < 0) { layer.Redraw(); return; } // moved off the text: the popup stays
        Send("lookup", "id", lookupId, "q", QueryFrom(i));
    }

    /// <summary>Is `below` (the first box of a line) directly under `above` (the last box of the line before) and starting at about the same x?</summary>
    static bool Stacked(Box above, int aboveStartX, Box below)
    {
        bool directlyBelow = below.Y >= above.Y && below.Y - (above.Y + above.H) < above.H;
        return directlyBelow && Math.Abs(below.X - aboveStartX) <= above.H * 2;
    }

    static int LineFirst(int idx) { var f = layer.Flat; int k = idx; while (k > 0 && f[k - 1].Line == f[idx].Line) k--; return k; }
    static int LineLast(int idx) { var f = layer.Flat; int k = idx; while (k + 1 < f.Count && f[k + 1].Line == f[idx].Line) k++; return k; }

    /// <summary>
    /// The sentence around box i for a card: the hovered line plus lines stacked directly above and below it (wrapped dialogue),
    /// cut at the nearest 。！？ on either side. `start` is where the match begins inside the returned text.
    /// </summary>
    static string SentenceAround(int i, int len, out int start)
    {
        var f = layer.Flat;
        int lo = LineFirst(i), hi = LineLast(i);
        while (lo > 0) { int pl = LineFirst(lo - 1); if (Stacked(f[lo - 1], f[pl].X, f[lo])) lo = pl; else break; }
        while (hi + 1 < f.Count) { if (Stacked(f[hi], f[LineFirst(hi)].X, f[hi + 1])) hi = LineLast(hi + 1); else break; }
        var sb = new StringBuilder();
        for (int k = lo; k <= hi; k++) sb.Append(f[k].C);
        string text = sb.ToString();
        int mStart = i - lo, mEnd = Math.Min(text.Length, mStart + len);
        const string stops = "\u3002\uFF01\uFF1F!?";
        int s0 = 0;
        for (int k = mStart - 1; k >= 0; k--) if (stops.IndexOf(text[k]) >= 0) { s0 = k + 1; break; }
        int e0 = text.Length;
        for (int k = mEnd; k < text.Length; k++) if (stops.IndexOf(text[k]) >= 0) { e0 = k + 1; break; }
        start = mStart - s0;
        return text.Substring(s0, e0 - s0);
    }

    /// <summary>
    /// Text from box i onward. It runs on into the next line only when that line sits directly below and starts at about the same
    /// x (wrapped dialogue), so on a busy screen one UI label does not run into an unrelated one.
    /// </summary>
    static string QueryFrom(int i)
    {
        var flat = layer.Flat;
        int startX = flat[LineFirst(i)].X;
        var sb = new StringBuilder(flat[i].C);
        for (int j = i + 1; j < flat.Count && sb.Length < 16; j++)
        {
            var prev = flat[j - 1]; var b = flat[j];
            if (b.Line != prev.Line)
            {
                if (!Stacked(prev, startX, b)) break;
                startX = b.X;
            }
            sb.Append(b.C);
        }
        return sb.ToString();
    }

    static void OnLookupResult(Dictionary<string, object> m)
    {
        if (I(m["id"]) != lookupId) return; // the mouse moved on
        var entries = new List<Dictionary<string, object>>();
        foreach (Dictionary<string, object> e in (object[])m["entries"]) entries.Add(e);
        if (I(m["id"]) == scanId) { OnScanResult(entries, I(m["length"])); return; }
        bool isRef = m.ContainsKey("ref") && m["ref"] is bool && (bool)m["ref"];
        if (isRef)
        {
            // A cross-reference's target: shown in place of that popup's entries, which the back row returns to.
            var lv = L(refLevel);
            if (entries.Count == 0 || !popups.At(refLevel).Showing) return;
            lv.Back.Add(lv.View);
            ShowView(refLevel, new PopupView { Entries = entries, Sentence = "", Shot = false });
            return;
        }
        if (layer.Hover < 0) return; // moved off the text
        if (entries.Count == 0) { layer.Redraw(); return; } // not a word: leave the current popup alone
        layer.HoverLen = I(m["length"]);
        layer.Redraw();
        var b = layer.Flat[layer.Hover];
        L(0).Anchor = new Rectangle(area.X + b.X, area.Y + b.Y, b.W, b.H);
        L(0).Back.Clear();
        int len = I(m["length"]), start;
        string sentence = SentenceAround(layer.Hover, len, out start);
        ShowView(0, new PopupView { Entries = entries, Sentence = sentence, Start = start, Len = len, Shot = true });
        seenEntry = entries[0]; // counts as a lookup if the popup stays up
        seenTimer.Stop(); seenTimer.Start();
    }

    // ---- popups and what each shows ----

    /// <summary>What a popup shows: entries, the sentence they were read in (none for a cross-reference's target), and whether a card gets the screenshot.</summary>
    class PopupView
    {
        public List<Dictionary<string, object>> Entries = new List<Dictionary<string, object>>();
        public string Sentence = "";
        public int Start, Len;
        public bool Shot;
    }

    /// <summary>One popup's state: what it shows, the views its back row returns to, the word it belongs to, and its lookup's id (for Anki answers).</summary>
    class Level
    {
        public PopupView View = new PopupView();
        public readonly List<PopupView> Back = new List<PopupView>();
        public Rectangle Anchor;
        public int LookupId = -1;
    }

    static readonly List<Level> levels = new List<Level>();
    static Level L(int k) { while (levels.Count <= k) levels.Add(new Level()); return levels[k]; }

    /// <summary>Show a view in the popup at `level`, by its word, with a back row when there is one to go back to, and check its words in Anki.</summary>
    static void ShowView(int level, PopupView v)
    {
        popups.HideAbove(level); // what was opened from the old view goes with it
        var lv = L(level);
        var w = popups.At(level);
        w.BackTo = lv.Back.Count > 0 && lv.Back[lv.Back.Count - 1].Entries.Count > 0 ? Dict.Str(lv.Back[lv.Back.Count - 1].Entries[0], "term") : null;
        w.ShowEntries(v.Entries, lv.Anchor, Screen.FromRectangle(lv.Anchor).Bounds); // every entry; long ones scroll
        if (level > 0) popups.Link(level - 1);
        lv.View = v;
        lv.LookupId = lookupId;
        if (ankiOn)
        {
            var items = new List<object>();
            foreach (var e in v.Entries) items.Add(new Dictionary<string, object> { { "term", Dict.Str(e, "term") }, { "reading", Dict.Str(e, "reading") } });
            Send("ankiCheck", "id", lookupId, "items", items);
        }
    }

    // ---- nested lookups ----
    // The read key is down over a popup's Japanese: the word there is looked up and shown in a popup above that one.
    static int scanId = -1, scanParent;
    static Rectangle scanAnchor;
    static string scanSentence = "";
    static int scanStart;

    static void OnScan(PopupWindow w, string query, Rectangle anchor, string sentence, int start)
    {
        StopSeen();
        lookupId++;
        scanId = lookupId;
        scanParent = w.Level;
        scanAnchor = anchor;
        scanSentence = sentence;
        scanStart = start;
        Send("lookup", "id", lookupId, "q", query);
    }

    static void OnScanResult(List<Dictionary<string, object>> entries, int len)
    {
        var parent = popups.At(scanParent);
        if (entries.Count == 0 || !parent.Showing) return; // not a word: leave the popups alone
        int k = scanParent + 1;
        L(k).Anchor = scanAnchor;
        L(k).Back.Clear();
        ShowView(k, new PopupView { Entries = entries, Sentence = scanSentence, Start = scanStart, Len = Math.Min(len, Math.Max(0, scanSentence.Length - scanStart)), Shot = false });
        parent.MarkScanned(len);
        seenEntry = entries[0]; // counts as a lookup if it stays up
        seenTimer.Stop(); seenTimer.Start();
    }

    // ---- cross-references ----
    static int refLevel; // the popup whose cross-reference was clicked

    /// <summary>A cross-reference was clicked: look its target up (exactly, not as the start of a text). Not counted as a lookup.</summary>
    static void OnRef(int level, string term, string reading)
    {
        StopSeen();
        lookupId++;
        refLevel = level;
        Send("lookup", "id", lookupId, "q", term, "exact", true, "reading", reading, "ref", true);
    }

    static void OnBack(int level)
    {
        var lv = L(level);
        if (lv.Back.Count == 0) return;
        var v = lv.Back[lv.Back.Count - 1];
        lv.Back.RemoveAt(lv.Back.Count - 1);
        lookupId++; // a target still on its way is no longer wanted
        ShowView(level, v);
    }

    // ---- Anki ----
    static void OnAnkiChecked(Dictionary<string, object> m)
    {
        int id = I(m["id"]);
        int level = levels.FindIndex(delegate (Level lv) { return lv.LookupId == id; });
        if (level < 0 || !popups.At(level).Showing) return; // a different popup by now
        var can = (object[])m["canAdd"];
        for (int i = 0; i < can.Length; i++) if (!(bool)can[i]) popups.At(level).SetAddState(i, PopupWindow.InAnki, null);
    }

    static void AddToAnki(int level, int i)
    {
        var lv = L(level);
        var v = lv.View;
        if (i < 0 || i >= v.Entries.Count) return;
        var e = v.Entries[i];
        var entry = new Dictionary<string, object>
        {
            { "term", Dict.Str(e, "term") }, { "reading", Dict.Str(e, "reading") }, { "dict", Dict.Str(e, "dict") },
            { "glosses", Dict.Arr(e, "glosses") ?? new object[0] },
        };
        object o;
        if (e.TryGetValue("reasons", out o)) entry["reasons"] = o;
        if (e.TryGetValue("sections", out o)) entry["sections"] = o; // merged dictionaries: the card keeps them apart
        if (e.TryGetValue("src", out o)) entry["src"] = o; // where its rows are in the dictionaries: the card shows them as Yomitan does
        if (e.TryGetValue("forms", out o)) entry["forms"] = o; // its spellings, for {kanji}
        var card = new Dictionary<string, object> { { "entry", entry } };
        if (v.Sentence.Length > 0) { card["sentence"] = v.Sentence; card["start"] = v.Start; card["len"] = v.Len; }
        if (lastShot != null && v.Shot) card["image"] = JpegBase64(lastShot, 1280, 82);
        popups.At(level).SetAddState(i, PopupWindow.Adding, null);
        int id = ++ankiId;
        AnkiPending[id] = new int[] { level, i, lv.LookupId };
        Send("anki", "id", id, "card", card);
    }

    static void OnAnkiResult(Dictionary<string, object> m)
    {
        int id = I(m["id"]);
        int[] p;
        if (!AnkiPending.TryGetValue(id, out p)) return;
        AnkiPending.Remove(id);
        if (L(p[0]).LookupId != p[2] || !popups.At(p[0]).Showing) return; // that popup moved on to another word
        if ((bool)m["ok"]) popups.At(p[0]).SetAddState(p[1], PopupWindow.InAnki, null);
        else popups.At(p[0]).SetAddState(p[1], PopupWindow.AddFailed, "Anki: " + Dict.Str(m, "error"));
    }

    // ---- lookup history ----
    static void StopSeen() { seenTimer.Stop(); seenEntry = null; }

    /// <summary>
    /// The popup for this word stayed up for the dwell time: count it. Releasing the key does not cancel it (the popup is pinned
    /// and you are reading it); a new hover, a new read or dismissing the popup does (StopSeen).
    /// </summary>
    static void ReportSeen()
    {
        if (seenEntry == null || !popups.Root.Showing) return;
        object[] glosses = Dict.Arr(seenEntry, "glosses");
        string gloss = glosses != null && glosses.Length > 0 && glosses[0] != null ? glosses[0].ToString() : "";
        Send("seen", "term", Dict.Str(seenEntry, "term"), "reading", Dict.Str(seenEntry, "reading"), "gloss", gloss);
        seenEntry = null;
    }
}
