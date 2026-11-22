// Hotaru desktop overlay helper (compiled with the .NET Framework csc.exe that ships with Windows).
//
// Hold the overlay key: the screen under the cursor is read, and a transparent, click-through, always-on-top window gets
// invisible hover boxes exactly over the recognized characters. Pointing at one asks the server for a dictionary lookup
// and shows a popup, which stays until you click outside it. Holding the key over a popup instead looks up the Japanese in it,
// each word in a popup of its own above (PopupStack). An optional second key for desktop apps (Shift or Ctrl held alone, as in
// Yomitan) does the same outside games (Program.Keys.cs). Also owns the global hotkeys and screen capture. Event driven:
// the only timers are a short poll for the key release (while held) and a one-shot dwell timer (while hovering a word);
// the mouse is watched with raw input (RawMouse) only while held (hover) or while a popup is up (click-off). No low-level
// hooks: Windows waits for those before it moves the pointer, so whenever this thread was busy the cursor stuttered.
//
// Every .cs file in native/overlay/ is compiled together into bin/overlay.exe (one class per file, plus small data types;
// Program is split into Program.cs, Program.Hold.cs, Program.Lookup.cs and Program.Keys.cs; PopupWindow into PopupWindow.cs,
// PopupWindow.Senses.cs, PopupWindow.Pitch.cs and PopupWindow.Select.cs; PopupStack keeps the nested popups).
//
// Protocol: one JSON object per line on stdin/stdout (see src/server/overlay/overlay.ts for the other side).
//   -> server: {type:"ready"} (at start; the server ignores it)
//              {type:"ocr",raw,w,h,scale,seq} (raw: a temp file of w*h gray bytes, which the server reads and deletes)
//              {type:"ocrCancel",seq} (the key was released before that read's boxes came back)
//              {type:"describe",jpeg} {type:"lookup",id,q} {type:"seen",term,reading,gloss} {type:"log",msg}
//              {type:"lookup",id,q,exact:true,reading,ref:true} (a click on a cross-reference: entries for exactly that word)
//              {type:"ankiCheck",id,items:[{term,reading}]} {type:"anki",id,card:{entry,sentence,start,len,image}}
//   <- server: {type:"hotkeys",hotkeys:{...}} (the helper uses describe and toggleOverlay)
//              {type:"boxes",scale,seq,lines:[{chars:[{c,x,y,w,h}]}]} {type:"lookupResult",id,length,entries:[…],ref?}
//              {type:"toast",msg} {type:"theme",mode:"auto|light|cocoa|dark|hanami"} {type:"freeCursor",mode:"auto|always|off"} {type:"readHeight",px} {type:"ankiConfig",enabled} {type:"ankiChecked",id,canAdd:[bool]} {type:"ankiResult",id,ok,error}
//              {type:"popupStyle",size,width:"narrow|normal|wide",maxHeight} (size and maxHeight in percent; from the next lookup on)
//              {type:"desktopKey",key:"off|shift|ctrl",ignore:["game.exe"]} (the desktop hold key and the programs it ignores)
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

static partial class Program
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };
    static readonly object OutLock = new object();
    static StreamWriter stdout;
    static Control sync;
    static HotkeyWindow hotkeys;
    static TextLayer layer;
    static PopupStack popups;
    static Rectangle area = Rectangle.Empty; // the screen that was read; box coordinates are relative to it
    static int lookupId = 0;
    static Timer holdTimer;
    static uint holdVk; // the hold-to-read hotkey's key
    static uint heldVk; // the key holding the current read: holdVk, or the desktop key
    static readonly string[] Actions = { "describe", "toggleOverlay" };
    static Timer seenTimer; // popup stayed up long enough to count as a lookup
    static Dictionary<string, object> seenEntry;

    // Anki: each popup's entries and the sentence they came from (Program.Lookup.cs, levels) build a card; the last screen read is
    // the screenshot.
    static bool ankiOn;
    static int ankiId;
    static readonly Dictionary<int, int[]> AnkiPending = new Dictionary<int, int[]>(); // request id -> { popup level, entry index, lookup id }
    static Bitmap lastShot;
    // Settings > Dictionary popup (size %, width, max height %), for popups made later too.
    static int styleSize = 100, styleMaxHeight = 60;
    static string styleWidth = "normal";

    // Free cursor for games that capture the mouse: "auto" (only when the cursor is hidden or clipped), "always" or "off".
    static InputShield shield;
    static string freeCursor = "auto";
    // Height in pixels of the strip read around the cursor (full width); 0 reads the whole screen.
    static int readHeight = 0;
    static IntPtr gameWindow = IntPtr.Zero;
    static int ocrSeq; // each read gets a number; a result from an earlier press is ignored
    static int boxesSeq; // the read whose boxes arrived last: released before then, a read is told to stop

    [STAThread]
    static void Main()
    {
        Native.SetProcessDPIAware();
        Application.EnableVisualStyles();
        stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        sync = new Control();
        var unused = sync.Handle; // force handle creation now, on the UI thread
        hotkeys = new HotkeyWindow { OnHotkey = OnHotkey };
        var mouse = new RawMouse { OnError = delegate (string msg) { Send("log", "msg", msg); } };
        keys = new RawKeys { OnKey = OnKey, OnError = delegate (string msg) { Send("log", "msg", msg); } };
        desktopTimer = new Timer { Interval = DesktopDelay };
        desktopTimer.Tick += delegate { DesktopKeyHeld(); };
        layer = new TextLayer(mouse) { OnHover = OnHover };
        popups = new PopupStack(mouse) { OnCreated = WirePopup };
        var unusedRoot = popups.Root; // made now, on the UI thread
        layer.Ignore = delegate (Point p) { return popups.Covers(p); };
        shield = new InputShield();
        popups.OnRootDismissed = delegate
        {
            StopSeen(); // dismissed before the dwell time: not a lookup
            foreach (var lv in levels) lv.Back.Clear();
            if (!layer.Held && !popupScan) ReleaseFreeCursor(); // the click that dismissed it also gives the game back
        };
        popups.OnLevelDismissed = delegate { StopSeen(); };
        holdTimer = new Timer { Interval = 30 };
        holdTimer.Tick += delegate
        {
            if (shield.Visible) Native.ClipCursor(IntPtr.Zero); // some games re-clip on a timer
            if ((Native.GetAsyncKeyState((int)heldVk) & 0x8000) == 0) EndHold(); // high bit: the key is down
        };
        seenTimer = new Timer { Interval = 700 };
        seenTimer.Tick += delegate { seenTimer.Stop(); ReportSeen(); };
        CleanReadFiles();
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
            try { msg = (Dictionary<string, object>)Json.DeserializeObject(line); } catch (Exception) { continue; }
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
            case "desktopKey": SetDesktopKey(m); break;
            case "readHeight": readHeight = Math.Max(0, Math.Min(2000, I(m["px"]))); break;
            case "popupStyle":
                styleSize = I(m["size"]); styleWidth = (string)m["width"]; styleMaxHeight = I(m["maxHeight"]);
                popups.ForEach(delegate (PopupWindow w) { w.SetStyle(styleSize, styleWidth, styleMaxHeight); });
                break;
            case "ankiConfig":
                ankiOn = (bool)m["enabled"];
                popups.ForEach(delegate (PopupWindow w) { w.AddEnabled = ankiOn; });
                break;
            case "ankiChecked": OnAnkiChecked(m); break;
            case "ankiResult": OnAnkiResult(m); break;
        }
    }

    static int I(object o) { return (int)Math.Round(Convert.ToDouble(o)); }

    /// <summary>Hook a new popup up: its buttons act on its own level, and it scans while the read key is down.</summary>
    static void WirePopup(PopupWindow w)
    {
        int k = w.Level;
        w.OnAdd = delegate (int i) { AddToAnki(k, i); };
        w.OnRef = delegate (string term, string reading) { OnRef(k, term, reading); };
        w.OnBack = delegate { OnBack(k); };
        w.Scanning = delegate { return layer.Held || popupScan; };
        w.OnScan = OnScan;
        w.SetStyle(styleSize, styleWidth, styleMaxHeight);
        w.AddEnabled = ankiOn;
    }

    // ---- hotkeys ----
    static void RegisterHotkeys(Dictionary<string, object> map)
    {
        for (int i = 0; i < Actions.Length; i++)
        {
            Native.UnregisterHotKey(hotkeys.Handle, i + 1);
            object combo;
            if (!map.TryGetValue(Actions[i], out combo)) continue;
            uint mods, vk;
            if (!ParseCombo((string)combo, out mods, out vk) || !Native.RegisterHotKey(hotkeys.Handle, i + 1, mods | 0x4000, vk)) // MOD_NOREPEAT
            {
                Send("log", "msg", "could not register hotkey " + combo + " for " + Actions[i] + " (already in use?)");
                Toast("Hotkey " + combo + " is unavailable");
            }
            else if (Actions[i] == "toggleOverlay") holdVk = vk;
        }
    }

    /// <summary>Virtual-key codes for the KeyboardEvent.code names the page stores, other than letters, digits, F-keys and numpad digits.</summary>
    static readonly Dictionary<string, uint> NamedKeys = new Dictionary<string, uint>
    {
        { "Space", 0x20 }, { "Enter", 0x0D }, { "Tab", 0x09 },
        { "Backquote", 0xC0 }, { "Minus", 0xBD }, { "Equal", 0xBB }, { "BracketLeft", 0xDB }, { "BracketRight", 0xDD }, { "Backslash", 0xDC },
        { "Semicolon", 0xBA }, { "Quote", 0xDE }, { "Comma", 0xBC }, { "Period", 0xBE }, { "Slash", 0xBF },
        { "ArrowLeft", 0x25 }, { "ArrowUp", 0x26 }, { "ArrowRight", 0x27 }, { "ArrowDown", 0x28 },
        { "Insert", 0x2D }, { "Delete", 0x2E }, { "Home", 0x24 }, { "End", 0x23 }, { "PageUp", 0x21 }, { "PageDown", 0x22 },
    };

    /// <summary>"Ctrl+Shift+F8" -> RegisterHotKey modifiers and virtual-key code. False for anything it does not know.</summary>
    static bool ParseCombo(string combo, out uint mods, out uint vk)
    {
        mods = 0; vk = 0;
        var parts = combo.Split('+');
        for (int i = 0; i < parts.Length - 1; i++)
        {
            if (parts[i] == "Ctrl") mods |= 2; // MOD_CONTROL
            else if (parts[i] == "Alt") mods |= 1; // MOD_ALT
            else if (parts[i] == "Shift") mods |= 4; // MOD_SHIFT
            else return false;
        }
        string p = parts[parts.Length - 1];
        if (p.Length == 1 && char.IsLetterOrDigit(p[0])) { vk = (uint)char.ToUpper(p[0]); return true; }
        if (p.Length >= 2 && p[0] == 'F' && char.IsDigit(p[1])) { int n = int.Parse(p.Substring(1)); if (n >= 1 && n <= 24) { vk = (uint)(0x6F + n); return true; } } // VK_F1 = 0x70
        if (p.StartsWith("Numpad") && p.Length == 7) { vk = (uint)(0x60 + (p[6] - '0')); return true; } // VK_NUMPAD0 = 0x60
        return NamedKeys.TryGetValue(p, out vk);
    }

    static void OnHotkey(int id)
    {
        switch (Actions[id - 1])
        {
            case "describe": DoDescribe(); break;
            case "toggleOverlay": BeginHold(holdVk); break; // the action keeps its old name; it is a hold key now
        }
    }
}
