// Key presses anywhere, from raw input, for the desktop hold key.
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/// <summary>
/// Keys going down and up anywhere, from raw input (WM_INPUT with RIDEV_INPUTSINK, posted to this message-only window).
/// RegisterHotKey would take the key away from every other program (Shift would stop typing capitals); raw input only watches
/// it. Not a low-level hook: Windows doesn't wait for this thread before delivering a key. Registered only while the desktop key
/// is on.
/// </summary>
class RawKeys : NativeWindow
{
    /// <summary>A key went down (true) or up (false), with its virtual-key code (generic: VK_SHIFT, not left or right).</summary>
    public Action<int, bool> OnKey;
    public Action<string> OnError;

    static readonly int HeaderSize = Marshal.SizeOf(typeof(Native.RAWINPUTHEADER));
    readonly byte[] buffer = new byte[64]; // a keyboard RAWINPUT is 40 bytes (64-bit)
    bool registered;

    public RawKeys()
    {
        CreateHandle(new CreateParams { Parent = new IntPtr(-3) }); // HWND_MESSAGE
    }

    public void Watch(bool on)
    {
        if (on == registered) return;
        var device = new Native.RAWINPUTDEVICE
        {
            usUsagePage = 1, usUsage = 6, // generic desktop: keyboard
            dwFlags = on ? 0x100u : 0x1u, // RIDEV_INPUTSINK (in the background too) / RIDEV_REMOVE
            hwndTarget = on ? Handle : IntPtr.Zero,
        };
        if (Native.RegisterRawInputDevices(new[] { device }, 1, (uint)Marshal.SizeOf(typeof(Native.RAWINPUTDEVICE)))) registered = on;
        else if (OnError != null) OnError("raw keyboard input: RegisterRawInputDevices failed (" + Marshal.GetLastWin32Error() + ")");
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x00FF && OnKey != null) // WM_INPUT
        {
            uint size = (uint)buffer.Length;
            if (Native.GetRawInputData(m.LParam, 0x10000003, buffer, ref size, (uint)HeaderSize) != uint.MaxValue // RID_INPUT
                && BitConverter.ToInt32(buffer, 0) == 1) // RAWINPUTHEADER.dwType: RIM_TYPEKEYBOARD
            {
                // RAWKEYBOARD: MakeCode, Flags, Reserved, VKey (2 bytes each)
                int flags = BitConverter.ToUInt16(buffer, HeaderSize + 2);
                int vk = BitConverter.ToUInt16(buffer, HeaderSize + 6);
                if (vk != 0xFF) OnKey(vk, (flags & 1) == 0); // 0xFF: part of an escape sequence; RI_KEY_BREAK: up
            }
        }
        base.WndProc(ref m); // DefWindowProc frees the input
    }
}
