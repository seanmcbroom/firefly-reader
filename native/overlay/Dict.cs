// Reading the server's JSON: JavaScriptSerializer gives objects as Dictionary<string, object>, arrays as object[], and numbers as
// int, long, decimal or double.
using System;
using System.Collections.Generic;

static class Dict
{
    /// <summary>The value as text; "" when it is missing or null.</summary>
    public static string Str(Dictionary<string, object> d, string k)
    {
        object v;
        return d.TryGetValue(k, out v) ? Text(v) : "";
    }

    /// <summary>A value as text; "" for null.</summary>
    public static string Text(object o) { return o == null ? "" : o.ToString(); }

    /// <summary>A number, rounded to a whole one.</summary>
    public static int Int(object o) { return (int)Math.Round(Convert.ToDouble(o)); }

    /// <summary>A whole number too big for an int (an Anki note id).</summary>
    public static long Long(object o) { return Convert.ToInt64(o); }

    /// <summary>True when the value is true; false when it is missing or not a boolean.</summary>
    public static bool Bool(Dictionary<string, object> d, string k)
    {
        object v;
        return d.TryGetValue(k, out v) && v is bool && (bool)v;
    }

    /// <summary>The value as an array; null when it is missing or not an array.</summary>
    public static object[] Arr(Dictionary<string, object> d, string k)
    {
        object v;
        return d.TryGetValue(k, out v) ? v as object[] : null;
    }

    /// <summary>The objects in an array field (a missing field gives none).</summary>
    public static IEnumerable<Dictionary<string, object>> Objects(Dictionary<string, object> d, string k)
    {
        object[] arr = Arr(d, k);
        if (arr == null) yield break;
        foreach (object o in arr) { var x = o as Dictionary<string, object>; if (x != null) yield return x; }
    }

    /// <summary>The items of an array, nulls left out, joined with `sep` ("" for a missing array).</summary>
    public static string Join(object[] arr, string sep)
    {
        if (arr == null) return "";
        var parts = new List<string>();
        foreach (object o in arr) if (o != null) parts.Add(o.ToString());
        return string.Join(sep, parts.ToArray());
    }
}
