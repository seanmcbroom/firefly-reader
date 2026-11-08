// Reading the server's JSON: JavaScriptSerializer gives objects as Dictionary<string, object> and arrays as object[].
using System;
using System.Collections.Generic;

static class Dict
{
    /// <summary>The value as text; "" when it is missing or null.</summary>
    public static string Str(Dictionary<string, object> d, string k)
    {
        object v;
        return d.TryGetValue(k, out v) && v != null ? v.ToString() : "";
    }

    /// <summary>The value as a whole number; 0 when it is missing or not a number.</summary>
    public static int Num(Dictionary<string, object> d, string k)
    {
        object v;
        if (!d.TryGetValue(k, out v) || v == null) return 0;
        try { return Convert.ToInt32(v); } catch (Exception) { return 0; }
    }

    /// <summary>The value as an array; null when it is missing or not an array.</summary>
    public static object[] Arr(Dictionary<string, object> d, string k)
    {
        object v;
        return d.TryGetValue(k, out v) ? v as object[] : null;
    }
}
