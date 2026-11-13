// Yomiberry desktop overlay helper (compiled with the .NET Framework csc.exe that ships with Windows).
//
// Hold the overlay key: the screen under the cursor is read, and a transparent, click-through, always-on-top window gets
// invisible hover boxes exactly over the recognized characters. Pointing at one asks the server for a dictionary lookup
// and shows a popup, which stays until you click outside it. Also owns the global hotkeys and screen capture. Event driven:
// the only timers are a short poll for the key release (while held), a one-shot dwell timer (while hovering a word) and a
// one-shot timer that cuts a read's game audio clip; the mouse is watched with raw input (RawMouse) only while held (hover) or
// while a popup is up (click-off). No low-level hooks: Windows waits for those before it moves the pointer, so whenever this
// thread was busy the cursor stuttered. While a card field uses {sentence-audio}, GameAudio records what you hear on its own
// thread (60 s, in memory).
//
// The tutor key (tutor mode, opt-in) asks Claude about the screen; the answer streams into TutorWindow at the screen's right edge
// until the key is pressed again.
//
// Every .cs file in native/overlay/ is compiled together into bin/overlay.exe (one class per file, plus small data types;
// Program is split into Program.cs, Program.Hold.cs and Program.Lookup.cs; PopupWindow into PopupWindow.cs, PopupWindow.Senses.cs,
// PopupWindow.Pitch.cs and PopupWindow.Select.cs).
//
// Protocol: one JSON object per line on stdin/stdout (see src/server/overlay/overlay.ts for the other side).
//   -> server: {type:"ready"} (at start; the server ignores it)
//              {type:"ocr",raw,w,h,scale,seq} (raw: a temp file of w*h gray bytes, which the server reads and deletes)
//              {type:"ocrCancel",seq} (the key was released before that read's boxes came back)
//              {type:"tutor",seq,jpeg?} (a question; jpeg only when it sends the screen) {type:"tutorClose",seq} (closed before it was finished)
//              {type:"lookup",id,q} {type:"seen",term,reading,gloss} {type:"log",msg}
//              {type:"lookup",id,q,exact:true,reading,ref:true} (a click on a cross-reference: entries for exactly that word)
//              {type:"ankiCheck",id,items:[{term,reading}]} {type:"anki",id,card:{entry,sentence,start,len,image},clip?:{raw,rate}}
//              (clip.raw: a temp file of 16-bit mono samples at clip.rate, the game audio of the read; the server reads and deletes it)
//   <- server: {type:"hotkeys",hotkeys:{...}} (the helper uses describe, the tutor key, "" while tutor mode is off, and toggleOverlay)
//              {type:"boxes",scale,seq,lines:[{chars:[{c,x,y,w,h}]}]} {type:"lookupResult",id,length,entries:[…],ref?}
//              {type:"toast",msg} {type:"theme",mode:"auto|light|cocoa|dark|hanami"} {type:"freeCursor",mode:"auto|always|off"} {type:"readHeight",px} {type:"ankiConfig",enabled,clip} {type:"ankiChecked",id,canAdd:[bool]} {type:"ankiResult",id,ok,error,warning?}
//              {type:"popupStyle",size,width:"narrow|normal|wide",maxHeight} (size and maxHeight in percent; from the next lookup on)
//              {type:"tutorConfig",enabled,screenshot} {type:"tutorText",seq,title,text,done,error?} (the answer so far, at most every 150 ms)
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
    static PopupWindow popup;
    static Rectangle area = Rectangle.Empty; // the screen that was read; box coordinates are relative to it
    static int lookupId = 0;
    static Timer holdTimer;
    static uint holdVk;
    static readonly string[] Actions = { "describe", "toggleOverlay" };
    static Timer seenTimer; // popup stayed up long enough to count as a lookup
    static Dictionary<string, object> seenEntry;

    // Tutor mode: the panel, the question it shows (a later answer is ignored), whether that answer is finished, whether a question
    // sends the screen, and the key (named on the panel as the way to close it).
    static TutorWindow tutorWin;
    static int tutorSeq;
    static bool tutorDone = true, tutorScreenshot = true;
    static string tutorKey = "";

    // Anki: the popup's entries and the sentence they came from, so a click can build a card; the last screen read is the screenshot.
    static bool ankiOn;
    static int ankiId, popupLookupId;
    static readonly Dictionary<int, int[]> AnkiPending = new Dictionary<int, int[]>(); // request id -> { entry index, lookup id }
    static List<Dictionary<string, object>> popupEntries = new List<Dictionary<string, object>>();
    static string sentenceText = "";
    static int sentenceStart, sentenceLen;
    static Bitmap lastShot;

    // Card clips ({sentence-audio}): what you hear, recorded only while clipOn. Each read marks a point; 3 s later its clip is
    // cut (the 10 s before the read and the 3 s after), and cards added before then wait for it.
    static bool clipOn;
    static GameAudio gameAudio;
    static Timer clipTimer;
    static long clipMark;
    static short[] lastClip; // null until the read's clip is cut
    static readonly Dictionary<int, Dictionary<string, object>> ClipWaiting = new Dictionary<int, Dictionary<string, object>>(); // id -> card
    static int clipFileSeq;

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
        layer = new TextLayer(mouse) { OnHover = OnHover };
        popup = new PopupWindow(mouse);
        layer.Ignore = delegate (Point p) { return popup.Covers(p); };
        popup.OnAdd = AddToAnki;
        popup.OnRef = OnRef;
        popup.OnBack = OnBack;
        shield = new InputShield();
        tutorWin = new TutorWindow { OnClose = CloseTutor };
        popup.OnDismissed = delegate
        {
            StopSeen(); // dismissed before the dwell time: not a lookup
            refBack.Clear();
            if (!layer.Held) ReleaseFreeCursor(); // the click that dismissed it also gives the game back
        };
        holdTimer = new Timer { Interval = 30 };
        holdTimer.Tick += delegate
        {
            if (shield.Visible) Native.ClipCursor(IntPtr.Zero); // some games re-clip on a timer
            if ((Native.GetAsyncKeyState((int)holdVk) & 0x8000) == 0) EndHold(); // high bit: the key is down
        };
        seenTimer = new Timer { Interval = 700 };
        seenTimer.Tick += delegate { seenTimer.Stop(); ReportSeen(); };
        gameAudio = new GameAudio { OnLog = delegate (string msg) { Send("log", "msg", msg); } };
        clipTimer = new Timer { Interval = ClipAfterSeconds * 1000 };
        clipTimer.Tick += delegate { clipTimer.Stop(); CutClip(); };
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
            case "readHeight": readHeight = Math.Max(0, Math.Min(2000, I(m["px"]))); break;
            case "popupStyle": popup.SetStyle(I(m["size"]), (string)m["width"], I(m["maxHeight"])); tutorWin.SetTextSize(I(m["size"])); break;
            case "tutorConfig":
                tutorScreenshot = !m.ContainsKey("screenshot") || !(m["screenshot"] is bool) || (bool)m["screenshot"];
                if (!(m.ContainsKey("enabled") && m["enabled"] is bool && (bool)m["enabled"])) CloseTutor(); // turned off: its key is unregistered too
                break;
            case "tutorText": OnTutorText(m); break;
            case "ankiConfig":
                ankiOn = (bool)m["enabled"]; popup.AddEnabled = ankiOn;
                clipOn = m.ContainsKey("clip") && m["clip"] is bool && (bool)m["clip"];
                gameAudio.SetEnabled(clipOn);
                if (!clipOn) { clipTimer.Stop(); CutClip(); } // cards waiting for a clip go without one
                break;
            case "ankiChecked": OnAnkiChecked(m); break;
            case "ankiResult": OnAnkiResult(m); break;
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
            // "" leaves the action unregistered: the tutor key while tutor mode is off, so games keep it.
            if (Actions[i] == "describe") tutorKey = "";
            if (!map.TryGetValue(Actions[i], out combo) || string.IsNullOrEmpty(combo as string)) continue;
            if (Actions[i] == "describe") tutorKey = (string)combo;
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
            case "describe": ToggleTutor(); break; // the tutor key keeps the scene description's name
            case "toggleOverlay": BeginHold(); break; // the action keeps its old name; it is a hold key now
        }
    }
}
