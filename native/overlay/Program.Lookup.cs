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
        if (Dict.Int(m["seq"]) != ocrSeq) return; // answer to an earlier press
        boxesSeq = ocrSeq;
        var boxes = new List<Box>();
        int lineNo = 0;
        foreach (Dictionary<string, object> line in (object[])m["lines"])
        {
            bool vertical = Dict.Bool(line, "vertical"); // a column, read top to bottom
            foreach (Dictionary<string, object> c in (object[])line["chars"])
            {
                boxes.Add(new Box
                {
                    C = (string)c["c"], Line = lineNo, Vertical = vertical,
                    X = (int)Math.Floor(Convert.ToDouble(c["x"])), Y = (int)Math.Floor(Convert.ToDouble(c["y"])),
                    W = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["w"]))), H = Math.Max(1, (int)Math.Ceiling(Convert.ToDouble(c["h"])))
                });
            }
            lineNo++;
        }
        popups.HideAll();
        layer.SetBoxes(area, boxes); // shown only while the hold key is down
        if (boxes.Count == 0) Toast(readStrip ? "No text found at the cursor" : "No text found");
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

    /// <summary>
    /// Does `next` (the first box of a line) continue the line before, whose last box is `prev` and which starts at `start`
    /// (LineStart)? Rows: directly below, starting at about the same x. Columns: directly to the left, starting at about the
    /// same y. A row never runs into a column or the other way round.
    /// </summary>
    static bool Follows(Box prev, int start, Box next)
    {
        if (prev.Vertical != next.Vertical) return false;
        if (next.Vertical)
        {
            bool directlyLeft = next.X <= prev.X && prev.X - (next.X + next.W) < prev.W;
            return directlyLeft && Math.Abs(next.Y - start) <= prev.W * 2;
        }
        bool directlyBelow = next.Y >= prev.Y && next.Y - (prev.Y + prev.H) < prev.H;
        return directlyBelow && Math.Abs(next.X - start) <= prev.H * 2;
    }

    /// <summary>Where the line of box `first` (its first box) starts along the way lines follow each other: x for rows, y for columns.</summary>
    static int LineStart(Box first) { return first.Vertical ? first.Y : first.X; }

    static int LineFirst(int idx) { var f = layer.Flat; int k = idx; while (k > 0 && f[k - 1].Line == f[idx].Line) k--; return k; }
    static int LineLast(int idx) { var f = layer.Flat; int k = idx; while (k + 1 < f.Count && f[k + 1].Line == f[idx].Line) k++; return k; }

    /// <summary>
    /// The sentence around box i for a card: the hovered line plus the lines it follows on from and that follow on from it
    /// (wrapped dialogue: rows below, columns to the left), cut at the nearest 。！？ on either side. `start` is where the match
    /// begins inside the returned text.
    /// </summary>
    static string SentenceAround(int i, int len, out int start)
    {
        var f = layer.Flat;
        int lo = LineFirst(i), hi = LineLast(i);
        while (lo > 0) { int pl = LineFirst(lo - 1); if (Follows(f[lo - 1], LineStart(f[pl]), f[lo])) lo = pl; else break; }
        while (hi + 1 < f.Count) { if (Follows(f[hi], LineStart(f[LineFirst(hi)]), f[hi + 1])) hi = LineLast(hi + 1); else break; }
        var sb = new StringBuilder();
        for (int k = lo; k <= hi; k++) sb.Append(f[k].C);
        string text = sb.ToString();
        int from = i - lo;
        return Sentence.Cut(text, from, Math.Min(text.Length, from + len), out start);
    }

    /// <summary>
    /// Text from box i onward. It runs on into the next line only when that line follows on from it (Follows: directly below a
    /// row, or directly left of a column, starting at about the same place: wrapped dialogue), so on a busy screen one UI label
    /// does not run into an unrelated one.
    /// </summary>
    static string QueryFrom(int i)
    {
        var flat = layer.Flat;
        int start = LineStart(flat[LineFirst(i)]);
        var sb = new StringBuilder(flat[i].C);
        for (int j = i + 1; j < flat.Count && sb.Length < Sentence.MaxQuery; j++)
        {
            var prev = flat[j - 1]; var b = flat[j];
            if (b.Line != prev.Line)
            {
                if (!Follows(prev, start, b)) break;
                start = LineStart(b);
            }
            sb.Append(b.C);
        }
        return sb.ToString();
    }

    static void OnLookupResult(Dictionary<string, object> m)
    {
        int id = Dict.Int(m["id"]);
        if (id != lookupId) return; // the mouse moved on
        var entries = new List<Dictionary<string, object>>(Dict.Objects(m, "entries"));
        // No word there, but its first character is in a kanji dictionary: its kanji view (as Yomitan falls back to kanji).
        var kanji = new List<Dictionary<string, object>>(Dict.Objects(m, "kanji"));
        bool links = Dict.Bool(m, "kanjiLinks");
        if (id == scanId) { OnScanResult(entries, kanji, links, Dict.Int(m["length"])); return; }
        if (id == refId)
        {
            // A cross-reference's target, or a headword's kanji: shown in place of that popup's entries, which the back row
            // returns to.
            var lv = L(refLevel);
            if ((entries.Count == 0 && kanji.Count == 0) || !popups.At(refLevel).Showing) return;
            lv.Back.Add(lv.View);
            ShowView(refLevel, new PopupView { Entries = entries, Kanji = entries.Count == 0 ? kanji : null, Links = links, Sentence = "", Shot = false });
            return;
        }
        if (layer.Hover < 0) return; // moved off the text
        if (entries.Count == 0 && kanji.Count == 0) { layer.Redraw(); return; } // not a word: leave the current popup alone
        layer.HoverLen = Dict.Int(m["length"]);
        layer.Redraw();
        var b = layer.Flat[layer.Hover];
        L(0).Anchor = new Rectangle(area.X + b.X, area.Y + b.Y, b.W, b.H);
        L(0).Back.Clear();
        int len = Dict.Int(m["length"]), start;
        string sentence = SentenceAround(layer.Hover, len, out start);
        ShowView(0, new PopupView { Entries = entries, Kanji = entries.Count == 0 ? kanji : null, Links = links, Sentence = sentence, Start = start, Len = len, Shot = true });
        if (entries.Count == 0) return; // a kanji is not counted as a lookup
        seenEntry = entries[0]; // counts as a lookup if the popup stays up
        seenTimer.Stop(); seenTimer.Start();
    }

    // ---- popups and what each shows ----

    /// <summary>What a popup shows: entries, the sentence they were read in (none for a cross-reference's target), and whether a card gets the screenshot.</summary>
    class PopupView
    {
        public List<Dictionary<string, object>> Entries = new List<Dictionary<string, object>>();
        /// <summary>A kanji view: the character from each kanji dictionary (Entries is then empty); null for words.</summary>
        public List<Dictionary<string, object>> Kanji;
        /// <summary>The headwords' kanji are links (a kanji dictionary is loaded).</summary>
        public bool Links;
        public string Sentence = "";
        public int Start, Len;
        public bool Shot;
        /// <summary>The notes added from this view, by entry: its Anki button opens that one.</summary>
        public readonly Dictionary<int, long> NoteIds = new Dictionary<int, long>();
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

    /// <summary>What a back row to `v` says: its word, or its kanji; null when it shows nothing.</summary>
    static string ViewName(PopupView v)
    {
        if (v.Kanji != null && v.Kanji.Count > 0) return Dict.Str(v.Kanji[0], "char");
        return v.Entries.Count > 0 ? Dict.Str(v.Entries[0], "term") : null;
    }

    /// <summary>Show a view in the popup at `level`, by its word, with a back row when there is one to go back to, and check its words in Anki.</summary>
    static void ShowView(int level, PopupView v)
    {
        popups.HideAbove(level); // what was opened from the old view goes with it
        var lv = L(level);
        var w = popups.At(level);
        w.BackTo = lv.Back.Count > 0 ? ViewName(lv.Back[lv.Back.Count - 1]) : null;
        w.KanjiLinks = v.Links;
        w.ShowEntries(v.Entries, v.Kanji, lv.Anchor, Screen.FromRectangle(lv.Anchor).Bounds); // every entry; long ones scroll
        if (level > 0) popups.Link(level - 1);
        lv.View = v;
        lv.LookupId = lookupId;
        if (ankiOn && v.Entries.Count > 0)
        {
            var items = new List<object>();
            foreach (var e in v.Entries) items.Add(new Dictionary<string, object> { { "term", Dict.Str(e, "term") }, { "reading", Dict.Str(e, "reading") } });
            Send("ankiCheck", "id", lookupId, "items", items);
        }
    }

    // ---- nested lookups ----
    // A hold key is down over a popup's Japanese: the word there is looked up and shown in a popup above that one.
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

    static void OnScanResult(List<Dictionary<string, object>> entries, List<Dictionary<string, object>> kanji, bool links, int len)
    {
        var parent = popups.At(scanParent);
        if ((entries.Count == 0 && kanji.Count == 0) || !parent.Showing) return; // not a word: leave the popups alone
        int k = scanParent + 1;
        L(k).Anchor = scanAnchor;
        L(k).Back.Clear();
        ShowView(k, new PopupView { Entries = entries, Kanji = entries.Count == 0 ? kanji : null, Links = links, Sentence = scanSentence, Start = scanStart, Len = Math.Min(len, Math.Max(0, scanSentence.Length - scanStart)), Shot = false });
        parent.MarkScanned(len);
        if (entries.Count == 0) return;
        seenEntry = entries[0]; // counts as a lookup if it stays up
        seenTimer.Stop(); seenTimer.Start();
    }

    // ---- cross-references ----
    static int refId = -1, refLevel; // the lookup of the last cross-reference clicked, and the popup it was clicked in

    /// <summary>A cross-reference was clicked: look its target up (exactly, not as the start of a text). Not counted as a lookup.</summary>
    static void OnRef(int level, string term, string reading)
    {
        StopSeen();
        refId = ++lookupId;
        refLevel = level;
        Send("lookup", "id", lookupId, "q", term, "exact", true, "reading", reading);
    }

    /// <summary>A headword's kanji was clicked: look it up in the kanji dictionaries and show it like a cross-reference's target.</summary>
    static void OnKanji(int level, string c)
    {
        StopSeen();
        refId = ++lookupId;
        refLevel = level;
        Send("lookup", "id", lookupId, "q", c, "kanji", true);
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
        int id = Dict.Int(m["id"]);
        int level = levels.FindIndex(delegate (Level lv) { return lv.LookupId == id; });
        if (level < 0 || !popups.At(level).Showing) return; // a different popup by now
        object[] can = Dict.Arr(m, "canAdd") ?? new object[0];
        for (int i = 0; i < can.Length; i++) if (can[i] is bool && !(bool)can[i]) popups.At(level).SetAddState(i, PopupWindow.InAnki, null);
    }

    static void AddToAnki(int level, int i)
    {
        var lv = L(level);
        var v = lv.View;
        if (i < 0 || i >= v.Entries.Count) return;
        // The whole entry as the popup has it (its senses, sections, forms, where its rows are): the card is drawn the same way.
        var card = new Dictionary<string, object> { { "entry", v.Entries[i] } };
        if (v.Sentence.Length > 0) { card["sentence"] = v.Sentence; card["start"] = v.Start; card["len"] = v.Len; }
        if (lastShot != null && v.Shot) card["image"] = JpegBase64(lastShot, 1280, 82);
        popups.At(level).SetAddState(i, PopupWindow.Adding, null);
        int id = ++ankiId;
        AnkiPending[id] = new int[] { level, i, lv.LookupId, AnkiAdd };
        Send("anki", "id", id, "card", card);
    }

    /// <summary>The entry's card is in Anki: show it in Anki's browser (the note added from here, else the word's note in the deck).</summary>
    static void OpenInAnki(int level, int i)
    {
        var lv = L(level);
        var v = lv.View;
        if (i < 0 || i >= v.Entries.Count) return;
        var e = v.Entries[i];
        long noteId;
        if (!v.NoteIds.TryGetValue(i, out noteId)) noteId = 0;
        // The click came to this window, so this process may let another take the foreground: Anki's browser comes to the
        // front instead of only flashing in the taskbar.
        Native.AllowSetForegroundWindow(Native.ASFW_ANY);
        int id = ++ankiId;
        AnkiPending[id] = new int[] { level, i, lv.LookupId, AnkiOpen };
        Send("ankiOpen", "id", id, "term", Dict.Str(e, "term"), "reading", Dict.Str(e, "reading"), "noteId", noteId);
    }

    static void OnAnkiResult(Dictionary<string, object> m)
    {
        int id = Dict.Int(m["id"]);
        int[] p;
        if (!AnkiPending.TryGetValue(id, out p)) return;
        AnkiPending.Remove(id);
        var lv = L(p[0]);
        if (lv.LookupId != p[2] || !popups.At(p[0]).Showing) return; // that popup moved on to another word
        bool ok = Dict.Bool(m, "ok");
        object note;
        if (ok && p[3] == AnkiAdd && m.TryGetValue("noteId", out note) && note != null) lv.View.NoteIds[p[1]] = Dict.Long(note);
        string error = ok ? null : "Anki: " + Dict.Str(m, "error");
        // A card that could not be opened is still in Anki (the message says why): its button stays the way to it.
        popups.At(p[0]).SetAddState(p[1], ok || p[3] == AnkiOpen ? PopupWindow.InAnki : PopupWindow.AddFailed, error);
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
        string gloss = glosses != null && glosses.Length > 0 ? Dict.Text(glosses[0]) : "";
        Send("seen", "term", Dict.Str(seenEntry, "term"), "reading", Dict.Str(seenEntry, "reading"), "gloss", gloss);
        seenEntry = null;
    }
}
