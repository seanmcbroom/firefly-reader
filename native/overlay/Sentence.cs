// How much text a lookup asks about, and where a card's sentence ends: shared by the hover layer (Program.Lookup.cs) and nested
// lookups in a popup (PopupWindow.Select.cs), the same as the page's popup (MAX_QUERY and SENTENCE_STOPS in src/web/text/popup.ts).
static class Sentence
{
    /// <summary>The most characters a lookup asks about, from the one pointed at on.</summary>
    public const int MaxQuery = 16;
    const string Stops = "。！？!?";

    /// <summary>
    /// The sentence around text[from, to): cut after the nearest 。！？!? before `from` and at the first one from `to` on.
    /// `start` is where `from` is in it.
    /// </summary>
    public static string Cut(string text, int from, int to, out int start)
    {
        int s0 = 0, e0 = text.Length;
        for (int k = from - 1; k >= 0; k--) if (Stops.IndexOf(text[k]) >= 0) { s0 = k + 1; break; }
        for (int k = to; k < text.Length; k++) if (Stops.IndexOf(text[k]) >= 0) { e0 = k + 1; break; }
        start = from - s0;
        return text.Substring(s0, e0 - s0);
    }
}
