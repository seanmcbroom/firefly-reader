// The headword's furigana (a reading over each kanji run) and its pitch accent line. The page popup draws the same
// (src/web/text/entry.ts, pitch.ts); keep the two in step.
using System;
using System.Collections.Generic;
using System.Drawing;

partial class PopupWindow
{
    /// <summary>The headword split into [text, reading] runs when the server sent furigana with a reading; otherwise null.</summary>
    static List<string[]> FuriganaRuns(Dictionary<string, object> en)
    {
        object[] arr = Dict.Arr(en, "furigana");
        if (arr == null) return null;
        var runs = new List<string[]>();
        bool any = false;
        foreach (object o in arr)
        {
            var d = o as Dictionary<string, object>;
            if (d == null) continue;
            string reading = Dict.Str(d, "reading");
            if (reading.Length > 0) any = true;
            runs.Add(new[] { Dict.Str(d, "text"), reading });
        }
        return any ? runs : null;
    }

    /// <summary>The width of one furigana run: the wider of the text and its reading.</summary>
    float RunWidth(Graphics g, string[] run)
    {
        return Math.Max(TextW(g, run[0], fTerm), run[1].Length > 0 ? TextW(g, run[1], fReading) : 0);
    }

    /// <summary>Draw the runs from x, each reading centred above its text; y is the top of the reading row, termY the term's.</summary>
    void DrawFurigana(Graphics g, List<string[]> runs, float x, float y, float termY, Brush ink, Brush ink2)
    {
        foreach (string[] run in runs)
        {
            float w = RunWidth(g, run);
            float tw = TextW(g, run[0], fTerm);
            if (run[1].Length > 0)
                g.DrawString(run[1], fReading, ink2, x + (w - TextW(g, run[1], fReading)) / 2, y, sfLine);
            g.DrawString(run[0], fTerm, ink, x + (w - tw) / 2, termY, sfLine);
            x += w;
        }
    }

    /// <summary>The morae of a kana reading: きょう is two (きょ, う). Small kana join the mora before them.</summary>
    static List<string> Morae(string reading)
    {
        var list = new List<string>();
        foreach (char c in reading)
        {
            bool small = "ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ".IndexOf(c) >= 0;
            if (small && list.Count > 0) list[list.Count - 1] += c;
            else list.Add(c.ToString());
        }
        return list;
    }

    /// <summary>The distinct downstep positions of the entry's pitch data, over all dictionaries.</summary>
    static List<int> PitchPositions(Dictionary<string, object> en)
    {
        var seen = new List<int>();
        object[] pitch = Dict.Arr(en, "pitch");
        if (pitch == null) return seen;
        foreach (object o in pitch)
        {
            var d = o as Dictionary<string, object>;
            object[] positions = d == null ? null : Dict.Arr(d, "positions");
            if (positions == null) continue;
            foreach (object p in positions)
            {
                int pos;
                try { pos = Convert.ToInt32(p); } catch (Exception) { continue; }
                if (!seen.Contains(pos)) seen.Add(pos);
            }
        }
        return seen;
    }

    /// <summary>The reading's morae and the width of the pitch patterns drawn side by side.</summary>
    float PitchWidth(Graphics g, List<string> morae, int patterns)
    {
        float one = 0;
        foreach (string m in morae) one += TextW(g, m, fReading) + u;
        return patterns * one + (patterns - 1) * 10 * u;
    }

    float PitchHeight(Graphics g) { return LineSize(g, "あ", fReading).Height - 2 * u; }

    /// <summary>Draw the patterns from x with their top at y: a red line over the high morae and a tick where the pitch drops.</summary>
    void DrawPitch(Graphics g, List<string> morae, List<int> positions, float x, float y, Brush ink, Pen line)
    {
        float lineH = PitchHeight(g);
        foreach (int pos in positions)
        {
            for (int i = 0; i < morae.Count; i++)
            {
                float w = TextW(g, morae[i], fReading) + u;
                bool high = pos == 1 ? i == 0 : pos == 0 ? i > 0 : i > 0 && i < pos;
                g.DrawString(morae[i], fReading, ink, x + 0.5f * u, y + 2 * u, sfLine);
                if (high) g.DrawLine(line, x, y + 1.5f * u, x + w, y + 1.5f * u);
                if (high && pos > 0 && i == pos - 1) g.DrawLine(line, x + w, y + 1.5f * u, x + w, y + 1.5f * u + lineH * 0.65f);
                x += w;
            }
            x += 10 * u;
        }
    }
}
