// Program, part 3: hover boxes, lookups and their popup, Anki cards and their clips, and the lookup history.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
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
        bool isRef = m.ContainsKey("ref") && m["ref"] is bool && (bool)m["ref"];
        if (I(m["id"]) != lookupId || (!isRef && layer.Hover < 0)) return; // mouse moved on
        var entries = new List<Dictionary<string, object>>();
        foreach (Dictionary<string, object> e in (object[])m["entries"]) entries.Add(e);
        if (isRef)
        {
            // A cross-reference's target: shown in place of the current entries, which the back row returns to.
            if (entries.Count == 0 || !popup.Showing) return;
            refBack.Add(new PopupView { Entries = popupEntries, Sentence = sentenceText, Start = sentenceStart, Len = sentenceLen, Shot = popupShot });
            ShowView(new PopupView { Entries = entries, Sentence = "", Shot = false });
            return;
        }
        if (entries.Count == 0) { layer.Redraw(); return; } // not a word: leave the current popup alone
        layer.HoverLen = I(m["length"]);
        layer.Redraw();
        var b = layer.Flat[layer.Hover];
        popupAnchor = new Rectangle(area.X + b.X, area.Y + b.Y, b.W, b.H);
        refBack.Clear();
        int len = I(m["length"]), start;
        string sentence = SentenceAround(layer.Hover, len, out start);
        ShowView(new PopupView { Entries = entries, Sentence = sentence, Start = start, Len = len, Shot = true });
        seenEntry = entries[0]; // counts as a lookup if the popup stays up
        seenTimer.Stop(); seenTimer.Start();
    }

    // ---- cross-references ----

    /// <summary>What the popup shows: entries, the sentence they were read in (none for a cross-reference's target), and whether a card gets the screenshot.</summary>
    class PopupView
    {
        public List<Dictionary<string, object>> Entries;
        public string Sentence;
        public int Start, Len;
        public bool Shot;
    }

    /// <summary>The views a click on a cross-reference left, most recent last; the back row returns to them.</summary>
    static readonly List<PopupView> refBack = new List<PopupView>();
    static Rectangle popupAnchor;
    static bool popupShot;

    /// <summary>Show a view at the current word, with a back row when there is one to go back to, and check its words in Anki.</summary>
    static void ShowView(PopupView v)
    {
        popup.BackTo = refBack.Count > 0 && refBack[refBack.Count - 1].Entries.Count > 0 ? Dict.Str(refBack[refBack.Count - 1].Entries[0], "term") : null;
        popup.ShowEntries(v.Entries, popupAnchor, Screen.FromRectangle(popupAnchor).Bounds); // every entry; long ones scroll
        popupLookupId = lookupId;
        popupEntries = v.Entries;
        sentenceText = v.Sentence; sentenceStart = v.Start; sentenceLen = v.Len;
        popupShot = v.Shot;
        if (ankiOn)
        {
            var items = new List<object>();
            foreach (var e in v.Entries) items.Add(new Dictionary<string, object> { { "term", Dict.Str(e, "term") }, { "reading", Dict.Str(e, "reading") } });
            Send("ankiCheck", "id", lookupId, "items", items);
        }
    }

    /// <summary>A cross-reference was clicked: look its target up (exactly, not as the start of a text). Not counted as a lookup.</summary>
    static void OnRef(string term, string reading)
    {
        StopSeen();
        lookupId++;
        Send("lookup", "id", lookupId, "q", term, "exact", true, "reading", reading, "ref", true);
    }

    static void OnBack()
    {
        if (refBack.Count == 0) return;
        var v = refBack[refBack.Count - 1];
        refBack.RemoveAt(refBack.Count - 1);
        lookupId++; // a target still on its way is no longer wanted
        ShowView(v);
    }

    // ---- Anki ----
    static void OnAnkiChecked(Dictionary<string, object> m)
    {
        if (I(m["id"]) != popupLookupId) return; // a different popup by now
        var can = (object[])m["canAdd"];
        for (int i = 0; i < can.Length; i++) if (!(bool)can[i]) popup.SetAddState(i, PopupWindow.InAnki, null);
    }

    static void AddToAnki(int i)
    {
        if (i < 0 || i >= popupEntries.Count) return;
        var e = popupEntries[i];
        var entry = new Dictionary<string, object>
        {
            { "term", Dict.Str(e, "term") }, { "reading", Dict.Str(e, "reading") }, { "dict", Dict.Str(e, "dict") },
            { "glosses", Dict.Arr(e, "glosses") ?? new object[0] },
        };
        object v;
        if (e.TryGetValue("reasons", out v)) entry["reasons"] = v;
        if (e.TryGetValue("sections", out v)) entry["sections"] = v; // merged dictionaries: the card keeps them apart
        if (e.TryGetValue("src", out v)) entry["src"] = v; // where its rows are in the dictionaries: the card shows them as Yomitan does
        if (e.TryGetValue("forms", out v)) entry["forms"] = v; // its spellings, for {kanji}
        var card = new Dictionary<string, object> { { "entry", entry } };
        if (sentenceText.Length > 0) { card["sentence"] = sentenceText; card["start"] = sentenceStart; card["len"] = sentenceLen; }
        if (lastShot != null && popupShot) card["image"] = JpegBase64(lastShot, 1280, 82);
        popup.SetAddState(i, PopupWindow.Adding, null);
        int id = ++ankiId;
        AnkiPending[id] = new int[] { i, popupLookupId };
        if (clipOn && popupShot && clipTimer.Enabled) { ClipWaiting[id] = card; return; } // the read's clip is cut within 3 s of it
        SendCard(id, card, popupShot);
    }

    /// <summary>Send a card, with the read's clip when it gets one (like the screenshot: not for a cross-reference's target).</summary>
    static void SendCard(int id, Dictionary<string, object> card, bool withClip)
    {
        if (withClip && clipOn && lastClip != null && lastClip.Length > 0)
        {
            string file = Path.Combine(Path.GetTempPath(), "yomiberry-" + Pid + "-" + (++clipFileSeq) + ".pcm");
            var bytes = new byte[lastClip.Length * 2];
            Buffer.BlockCopy(lastClip, 0, bytes, 0, bytes.Length); // little-endian, as the server reads it
            try
            {
                File.WriteAllBytes(file, bytes);
                Send("anki", "id", id, "card", card, "clip", new Dictionary<string, object> { { "raw", file }, { "rate", GameAudio.Rate } });
                return;
            }
            catch (IOException e) { Send("log", "msg", "clip not saved: " + e.Message); }
        }
        Send("anki", "id", id, "card", card);
    }

    // ---- card clips ----
    const int ClipBeforeSeconds = 10, ClipAfterSeconds = 3;

    /// <summary>A read: mark the moment its clip is cut around. Cards of the previous read still waiting get what there is first.</summary>
    static void MarkClip()
    {
        if (!clipOn) return;
        if (clipTimer.Enabled) { clipTimer.Stop(); CutClip(); }
        clipMark = gameAudio.Now();
        lastClip = null;
        clipTimer.Start();
    }

    /// <summary>Cut the latest read's clip (the 10 s before it and the 3 s after) and send the cards that waited for it.</summary>
    static void CutClip()
    {
        lastClip = clipOn ? gameAudio.Clip(clipMark - ClipBeforeSeconds * GameAudio.Rate, clipMark + ClipAfterSeconds * GameAudio.Rate) : null;
        foreach (var kv in ClipWaiting) SendCard(kv.Key, kv.Value, true);
        ClipWaiting.Clear();
    }

    static void OnAnkiResult(Dictionary<string, object> m)
    {
        int id = I(m["id"]);
        int[] p;
        if (!AnkiPending.TryGetValue(id, out p)) return;
        AnkiPending.Remove(id);
        if (p[1] != popupLookupId) return; // the popup moved on to another word
        if ((bool)m["ok"]) popup.SetAddState(p[0], PopupWindow.InAnki, Dict.Str(m, "warning")); // added, maybe without something (the translation)
        else popup.SetAddState(p[0], PopupWindow.AddFailed, "Anki: " + Dict.Str(m, "error"));
    }

    // ---- lookup history ----
    static void StopSeen() { seenTimer.Stop(); seenEntry = null; }

    /// <summary>
    /// The popup for this word stayed up for the dwell time: count it. Releasing the key does not cancel it (the popup is pinned
    /// and you are reading it); a new hover, a new read or dismissing the popup does (StopSeen).
    /// </summary>
    static void ReportSeen()
    {
        if (seenEntry == null || !popup.Showing) return;
        object[] glosses = Dict.Arr(seenEntry, "glosses");
        string gloss = glosses != null && glosses.Length > 0 && glosses[0] != null ? glosses[0].ToString() : "";
        Send("seen", "term", Dict.Str(seenEntry, "term"), "reading", Dict.Str(seenEntry, "reading"), "gloss", gloss);
        seenEntry = null;
    }
}
