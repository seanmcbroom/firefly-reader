// Message-only window that receives WM_HOTKEY for the global hotkeys.
using System;
using System.Windows.Forms;

class HotkeyWindow : NativeWindow
{
    public Action<int> OnHotkey;
    public HotkeyWindow() { var cp = new CreateParams(); cp.Parent = new IntPtr(-3); CreateHandle(cp); } // HWND_MESSAGE
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x312 && OnHotkey != null) OnHotkey((int)m.WParam);
        base.WndProc(ref m);
    }
}
