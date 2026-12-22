// Program, part 5: a mouse side button or a controller button as the hold-to-read hotkey.
using System;

static partial class Program
{
    // RegisterHotKey knows only keys. Buttons are watched with raw input, which doesn't take them: the program in front gets the
    // press too (a side button still goes back in a browser).
    const uint PadKey = 0x10000; // a controller's button n as a "key" beside the virtual-key codes: PadKey + n
    static RawMouse mouse;
    static RawPads pads;
    static uint buttonVk; // the hold hotkey when it is a button (VK_XBUTTON1, VK_XBUTTON2 or PadKey + n), else 0
    static bool listening; // the Hotkeys sheet waits for a new hold key: a button is being chosen, not used

    /// <summary>"Mouse4", "Mouse5", "Pad1"… -> what BeginHold takes; 0 for anything else (a key).</summary>
    static uint ButtonOf(string combo)
    {
        int pad;
        if (combo == "Mouse4") return 0x05; // VK_XBUTTON1
        if (combo == "Mouse5") return 0x06; // VK_XBUTTON2
        return combo.StartsWith("Pad") && int.TryParse(combo.Substring(3), out pad) && pad > 0 ? PadKey + (uint)pad : 0;
    }

    /// <summary>Watch the devices the hold button (and the Hotkeys sheet) needs, and no others.</summary>
    static void WatchButtons()
    {
        mouse.WatchSideButtons(buttonVk != 0 && buttonVk < PadKey);
        pads.Watch(listening || buttonVk >= PadKey);
    }

    /// <summary>From the server: {type:"listen",on}: tell it which controller buttons are pressed, and don't read meanwhile.</summary>
    static void Listen(bool on)
    {
        listening = on;
        WatchButtons();
    }

    static void OnPadButton(int button)
    {
        if (listening) Send("padButton", "button", "Pad" + button);
        else OnButton(PadKey + (uint)button);
    }

    static void OnButton(uint vk)
    {
        if (vk == buttonVk && !listening) BeginHold(vk);
    }

    /// <summary>Is the key or button still down?</summary>
    static bool IsHeld(uint vk)
    {
        return vk >= PadKey ? pads.IsDown((int)(vk - PadKey)) : (Native.GetAsyncKeyState((int)vk) & 0x8000) != 0; // high bit: down
    }
}
