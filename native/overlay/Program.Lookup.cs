// Program, part 3: hover boxes, lookups and their popup, Anki cards, and the lookup history.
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
        popup.HideWindow();
        layer.SetBoxes(area, boxes); // shown only while the overlay key is held
        if (boxes.Count == 0) Toast(readHeight > 0 ? "No text found in the strip around the cursor" : "No text found");
    }

    static void OnHover(int i)
    {
        // Moving onto the popup (to read it or press +) keeps the pending count; moving off into empty space or onto another
        // character does not: a word you only passed over is not a lookup.
        if (i >= 0 || !popup.Covers(Cursor.Position)) StopSeen();
        layer.Hover = i; layer.HoverLen = 0;
        lookupId++;
        if (i < 0) { layer.Redraw(); return; } // moved off the text: the popup stays
        Send("lookup", "id", lookupId, "q", QueryFrom(i));
    }

    /// <summary>
    /// Text from box i onward. It runs on into the next line only when that line sits directly below and starts at about the same
    /// x (wrapped dialogue), so on a busy screen one UI label does not run into an unrelated one.
    /// </summary>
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

    static string QueryFrom(int i)
    {
        var flat = layer.Flat;
        int startX = flat[i].X;
        for (int k = i; k > 0 && flat[k - 1].Line == flat[i].Line; k--) startX = flat[k - 1].X;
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
        if (I(m["id"]) != lookupId || layer.Hover < 0) return; // mouse moved on
        var entries = new List<Dictionary<string, object>>();
        foreach (Dictionary<string, object> e in (object[])m["entries"]) entries.Add(e);
        if (entries.Count == 0) { layer.Redraw(); return; } // not a word: leave the current popup alone
        layer.HoverLen = I(m["length"]);
        layer.Redraw();
        var b = layer.Flat[layer.Hover];
        var anchor = new Rectangle(area.X + b.X, area.Y + b.Y, b.W, b.H);
        popup.ShowEntries(entries, anchor, Screen.FromRectangle(anchor).Bounds); // every entry; long ones scroll
        seenEntry = entries[0]; // counts as a lookup if the popup stays up
        seenTimer.Stop(); seenTimer.Start();

        popupLookupId = lookupId;
        popupEntries = entries;
        sentenceLen = I(m["length"]);
        sentenceText = SentenceAround(layer.Hover, sentenceLen, out sentenceStart);
        if (ankiOn)
        {
            var items = new List<object>();
            foreach (var e in entries) items.Add(new Dictionary<string, object> { { "term", Field(e, "term") }, { "reading", Field(e, "reading") } });
            Send("ankiCheck", "id", lookupId, "items", items);
        }
    }

    // ---- Anki ----
    static void OnAnkiChecked(Dictionary<string, object> m)
    {
        if (I(m["id"]) != popupLookupId) return; // a different popup by now
        var can = (object[])m["canAdd"];
        for (int i = 0; i < can.Length; i++) if (!(bool)can[i]) popup.SetAddState(i, 1, null); // already in Anki
    }

    static void AddToAnki(int i)
    {
        if (i < 0 || i >= popupEntries.Count) return;
        var e = popupEntries[i];
        var entry = new Dictionary<string, object>();
        entry["term"] = Field(e, "term"); entry["reading"] = Field(e, "reading"); entry["dict"] = Field(e, "dict");
        object gl, rs;
        entry["glosses"] = e.TryGetValue("glosses", out gl) ? gl : new object[0];
        if (e.TryGetValue("reasons", out rs)) entry["reasons"] = rs;
        object secs;
        if (e.TryGetValue("sections", out secs)) entry["sections"] = secs; // merged dictionaries: the card keeps them apart
        var card = new Dictionary<string, object>();
        card["entry"] = entry; card["sentence"] = sentenceText; card["start"] = sentenceStart; card["len"] = sentenceLen;
        if (lastShot != null) card["image"] = JpegBase64(lastShot, 1280, 82);
        popup.SetAddState(i, 2, null);
        int id = ++ankiId;
        ankiPending[id] = new int[] { i, popupLookupId };
        Send("anki", "id", id, "card", card);
    }

    static void OnAnkiResult(Dictionary<string, object> m)
    {
        int id = I(m["id"]);
        int[] p;
        if (!ankiPending.TryGetValue(id, out p)) return;
        ankiPending.Remove(id);
        if (p[1] != popupLookupId) return; // the popup moved on to another word
        if ((bool)m["ok"]) popup.SetAddState(p[0], 1, null);
        else popup.SetAddState(p[0], 3, "Anki: " + Field(m, "error"));
    }

    // ---- lookup history ----
    static void StopSeen() { seenTimer.Stop(); seenEntry = null; }

    /// <summary>The server counted a lookup: update the open popup's "Looked up" count for that word.</summary>
    static void OnSeenCount(Dictionary<string, object> m)
    {
        popup.SetSeen(Field(m, "term"), Field(m, "reading"), I(m["count"]));
    }

    static string Field(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }

    /// <summary>
    /// The popup for this word stayed up for the dwell time: count it. Releasing the key does not cancel it (the popup is pinned
    /// and you are reading it); a new hover, a new read or dismissing the popup does (StopSeen).
    /// </summary>
    static void ReportSeen()
    {
        if (seenEntry == null || !popup.Showing) return;
        string gloss = "";
        object g;
        if (seenEntry.TryGetValue("glosses", out g) && g is object[] && ((object[])g).Length > 0) gloss = ((object[])g)[0].ToString();
        Send("seen", "term", Field(seenEntry, "term"), "reading", Field(seenEntry, "reading"), "gloss", gloss);
        seenEntry = null;
    }
}
