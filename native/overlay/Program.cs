// Blueberry desktop overlay helper (compiled with the .NET Framework csc.exe that ships with Windows).
//
// Hold the overlay key: the screen under the cursor is read, and a transparent, click-through, always-on-top window gets
// invisible hover boxes exactly over the recognized characters. Pointing at one asks the server for a dictionary lookup
// and shows a popup, which stays until you click outside it. Also owns the global hotkeys and screen capture. Event driven:
// the only timers are a short poll for the key release (while held) and a one-shot dwell timer (while hovering a word);
// the only mouse hooks are the hover one (while held) and the click-off one (while a popup is up).
//
// Every .cs file in native/overlay/ is compiled together into bin/overlay.exe (one class per file; Program is split into
// Program.cs, Program.Hold.cs and Program.Lookup.cs).
//
// Protocol: one JSON object per line on stdin/stdout (see src/server/overlay/overlay.ts for the other side).
//   -> server: {type:"ocr",img,scale,seq} {type:"describe",jpeg} {type:"lookup",id,q} {type:"seen",term,reading,gloss} {type:"log",msg}
//              {type:"ankiCheck",id,items:[{term,reading}]} {type:"anki",id,card:{entry,sentence,start,len,image}}
//   <- server: {type:"hotkeys",hotkeys:{...}} (the helper uses describe and toggleOverlay)
//              {type:"boxes",scale,seq,lines:[{chars:[{c,x,y,w,h}]}]} {type:"lookupResult",id,length,entries:[…]}
//              {type:"toast",msg} {type:"theme",mode:"light|dark|auto"} {type:"freeCursor",mode:"auto|always|off"} {type:"readHeight",px} {type:"ankiConfig",enabled} {type:"ankiChecked",id,canAdd:[bool]} {type:"ankiResult",id,ok,error}
//              {type:"seenCount",term,reading,count} (a "seen" was counted: the open popup updates its count)
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static partial class Program
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };
    static readonly object OutLock = new object();
    static StreamWriter stdout;
    static Control sync;
    static HotkeyWindow hotkeys;
    static TextLayer layer;
    static PopupWindow popup;
    static Rectangle area = Rectangle.Empty; // the screen that was read; box coordinates are relative to it
    static int lookupId = 0;
    static System.Windows.Forms.Timer holdTimer;
    static uint holdVk;
    static string overlayCombo = "";
    static readonly string[] Actions = { "describe", "toggleOverlay" };
    static System.Windows.Forms.Timer seenTimer; // popup stayed up long enough to count as a lookup
    static Dictionary<string, object> seenEntry;

    // Anki: the popup's entries and the sentence they came from, so a click can build a card; the last screen read is the screenshot.
    static bool ankiOn;
    static int ankiId, popupLookupId;
    static readonly Dictionary<int, int[]> ankiPending = new Dictionary<int, int[]>(); // request id -> { entry index, lookup id }
    static List<Dictionary<string, object>> popupEntries = new List<Dictionary<string, object>>();
    static string sentenceText = "";
    static int sentenceStart, sentenceLen;
    static Bitmap lastShot;

    // Free cursor for games that capture the mouse: "auto" (only when the cursor is hidden or clipped), "always" or "off".
    static InputShield shield;
    static string freeCursor = "auto";
    // Height in pixels of the strip read around the cursor (full width); 0 reads the whole screen.
    static int readHeight = 0;
    static IntPtr gameWindow = IntPtr.Zero;
    static int ocrSeq; // each read gets a number; a result from an earlier press is ignored

    [STAThread]
    static void Main()
    {
        Native.SetProcessDPIAware();
        Application.EnableVisualStyles();
        stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        sync = new Control(); var h = sync.Handle;
        hotkeys = new HotkeyWindow { OnHotkey = OnHotkey };
        layer = new TextLayer { OnHover = OnHover };
        popup = new PopupWindow();
        layer.Ignore = delegate (Point p) { return popup.Covers(p); };
        popup.OnAdd = AddToAnki;
        shield = new InputShield();
        popup.OnDismissed = delegate
        {
            StopSeen(); // dismissed before the dwell time: not a lookup
            if (!layer.Held) ReleaseFreeCursor(); // the click that dismissed it also gives the game back
        };
        holdTimer = new System.Windows.Forms.Timer { Interval = 30 };
        holdTimer.Tick += delegate
        {
            if (shield.Visible) Native.ClipCursor(IntPtr.Zero); // some games re-clip on a timer
            if ((Native.GetAsyncKeyState((int)holdVk) & 0x8000) == 0) EndHold();
        };
        seenTimer = new System.Windows.Forms.Timer { Interval = 700 };
        seenTimer.Tick += delegate { seenTimer.Stop(); ReportSeen(); };
        Send("ready");

        var reader = new Thread(ReadLoop) { IsBackground = true };
        reader.Start();
        Application.Run();
    }

    // ---- protocol ----
    static void Send(string type, params object[] kv)
    {
        var d = new Dictionary<string, object> { { "type", type } };
        for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
        lock (OutLock) stdout.WriteLine(Json.Serialize(d));
    }

    static void ReadLoop()
    {
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            Dictionary<string, object> msg;
            try { msg = (Dictionary<string, object>)Json.DeserializeObject(line); } catch { continue; }
            sync.BeginInvoke(new Action(delegate { try { Handle(msg); } catch (Exception e) { Send("log", "msg", e.ToString()); } }));
        }
        Application.Exit(); // server closed our stdin
    }

    static void Handle(Dictionary<string, object> m)
    {
        switch ((string)m["type"])
        {
            case "hotkeys": RegisterHotkeys((Dictionary<string, object>)m["hotkeys"]); break;
            case "boxes": ShowBoxes(m); break;
            case "lookupResult": OnLookupResult(m); break;
            case "toast": Toast((string)m["msg"]); break;
            case "theme": Theme.Mode = (string)m["mode"]; break;
            case "freeCursor": freeCursor = (string)m["mode"]; break;
            case "readHeight": readHeight = Math.Max(0, Math.Min(2000, I(m["px"]))); break;
            case "ankiConfig": ankiOn = (bool)m["enabled"]; popup.AddEnabled = ankiOn; break;
            case "ankiChecked": OnAnkiChecked(m); break;
            case "ankiResult": OnAnkiResult(m); break;
            case "seenCount": OnSeenCount(m); break;
        }
    }

    static int I(object o) { return (int)Math.Round(Convert.ToDouble(o)); }

    // ---- hotkeys ----
    static void RegisterHotkeys(Dictionary<string, object> map)
    {
        for (int i = 0; i < Actions.Length; i++)
        {
            Native.UnregisterHotKey(hotkeys.Handle, i + 1);
            object combo;
            if (!map.TryGetValue(Actions[i], out combo)) continue;
            uint mods, vk;
            if (!ParseCombo((string)combo, out mods, out vk) || !Native.RegisterHotKey(hotkeys.Handle, i + 1, mods | 0x4000, vk))
            {
                Send("log", "msg", "could not register hotkey " + combo + " for " + Actions[i] + " (already in use?)");
                Toast("Hotkey " + combo + " is unavailable");
            }
            else if (Actions[i] == "toggleOverlay") { holdVk = vk; overlayCombo = (string)combo; }
        }
    }

    static bool ParseCombo(string combo, out uint mods, out uint vk)
    {
        mods = 0; vk = 0;
        var parts = combo.Split('+');
        for (int i = 0; i < parts.Length; i++)
        {
            string p = parts[i];
            if (i < parts.Length - 1)
            {
                if (p == "Ctrl") mods |= 2; else if (p == "Alt") mods |= 1; else if (p == "Shift") mods |= 4; else return false;
                continue;
            }
            if (p.Length == 1 && char.IsLetterOrDigit(p[0])) { vk = (uint)char.ToUpper(p[0]); return true; }
            if (p.Length >= 2 && p[0] == 'F' && char.IsDigit(p[1])) { int n = int.Parse(p.Substring(1)); if (n >= 1 && n <= 24) { vk = (uint)(0x6F + n); return true; } }
            if (p.StartsWith("Numpad") && p.Length == 7) { vk = (uint)(0x60 + (p[6] - '0')); return true; }
            switch (p)
            {
                case "Space": vk = 0x20; return true; case "Enter": vk = 0x0D; return true; case "Tab": vk = 0x09; return true;
                case "Backquote": vk = 0xC0; return true; case "Minus": vk = 0xBD; return true; case "Equal": vk = 0xBB; return true;
                case "BracketLeft": vk = 0xDB; return true; case "BracketRight": vk = 0xDD; return true; case "Backslash": vk = 0xDC; return true;
                case "Semicolon": vk = 0xBA; return true; case "Quote": vk = 0xDE; return true; case "Comma": vk = 0xBC; return true;
                case "Period": vk = 0xBE; return true; case "Slash": vk = 0xBF; return true;
                case "ArrowLeft": vk = 0x25; return true; case "ArrowUp": vk = 0x26; return true; case "ArrowRight": vk = 0x27; return true; case "ArrowDown": vk = 0x28; return true;
                case "Insert": vk = 0x2D; return true; case "Delete": vk = 0x2E; return true; case "Home": vk = 0x24; return true;
                case "End": vk = 0x23; return true; case "PageUp": vk = 0x21; return true; case "PageDown": vk = 0x22; return true;
            }
            return false;
        }
        return false;
    }

    static void OnHotkey(int id)
    {
        switch (Actions[id - 1])
        {
            case "describe": DoDescribe(); break;
            case "toggleOverlay": BeginHold(); break; // the action keeps its old name; it is a hold key now
        }
    }
}
