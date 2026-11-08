// Message-only window that receives WM_HOTKEY for the global hotkeys.
using System;
using System.Windows.Forms;

class HotkeyWindow : NativeWindow
{
    public Action<int> OnHotkey;

    public HotkeyWindow()
    {
        var cp = new CreateParams { Parent = new IntPtr(-3) }; // HWND_MESSAGE
        CreateHandle(cp);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x312 && OnHotkey != null) OnHotkey((int)m.WParam); // WM_HOTKEY
        base.WndProc(ref m);
    }
}
