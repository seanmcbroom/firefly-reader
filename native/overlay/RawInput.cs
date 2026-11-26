// Raw input on a message-only window, what RawMouse and RawKeys are built on.
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/// <summary>
/// One kind of raw input (WM_INPUT with RIDEV_INPUTSINK, so it arrives while other programs have the focus too), posted to this
/// message-only window. Windows posts it and moves on, so a busy thread here only delays it; a low-level hook, by contrast, is
/// called by Windows, which waits for it before it moves the pointer or delivers a key.
/// </summary>
abstract class RawInputWindow : NativeWindow
{
    public Action<string> OnError;

    protected static readonly int HeaderSize = Marshal.SizeOf(typeof(Native.RAWINPUTHEADER));
    readonly byte[] buffer = new byte[64]; // a mouse or keyboard RAWINPUT is at most 48 bytes (64-bit)
    readonly ushort usage;
    readonly string name;
    bool registered;

    /// <summary>`usage` is the generic desktop usage: 2 the mouse, 6 the keyboard.</summary>
    protected RawInputWindow(ushort usage, string name)
    {
        this.usage = usage;
        this.name = name;
        CreateHandle(new CreateParams { Parent = Native.HWND_MESSAGE });
    }

    /// <summary>Receive this device's input, or stop.</summary>
    protected void Register(bool on)
    {
        if (on == registered) return;
        var device = new Native.RAWINPUTDEVICE
        {
            usUsagePage = 1, usUsage = usage, // generic desktop
            dwFlags = on ? Native.RIDEV_INPUTSINK : Native.RIDEV_REMOVE,
            hwndTarget = on ? Handle : IntPtr.Zero,
        };
        if (Native.RegisterRawInputDevices(new[] { device }, 1, (uint)Marshal.SizeOf(typeof(Native.RAWINPUTDEVICE)))) registered = on;
        else if (OnError != null) OnError("raw " + name + " input: RegisterRawInputDevices failed (" + Marshal.GetLastWin32Error() + ")");
    }

    /// <summary>One WM_INPUT's RAWINPUT, when it is of `type` (0 mouse, 1 keyboard): header, then the device's data. Else null.</summary>
    protected byte[] Read(IntPtr input, int type)
    {
        uint size = (uint)buffer.Length;
        if (Native.GetRawInputData(input, Native.RID_INPUT, buffer, ref size, (uint)HeaderSize) == uint.MaxValue) return null;
        return BitConverter.ToInt32(buffer, 0) == type ? buffer : null; // RAWINPUTHEADER.dwType
    }
}
