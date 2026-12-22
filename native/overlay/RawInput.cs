// Raw input on a message-only window, what RawMouse, RawKeys and RawPads are built on.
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
    readonly byte[] buffer;
    readonly ushort[] usages;
    readonly uint flags;
    readonly string name;
    bool registered;

    /// <summary>
    /// `usages` are generic desktop usages: 2 the mouse, 4 and 5 joysticks and gamepads, 6 the keyboard. `size` is the largest
    /// RAWINPUT read (a mouse's or keyboard's is at most 48 bytes), `flags` are added to the registration's.
    /// </summary>
    protected RawInputWindow(string name, ushort[] usages, int size, uint flags)
    {
        this.usages = usages;
        this.name = name;
        this.flags = flags;
        buffer = new byte[size];
        CreateHandle(new CreateParams { Parent = Native.HWND_MESSAGE });
    }

    /// <summary>Receive this device's input, or stop.</summary>
    protected void Register(bool on)
    {
        if (on == registered) return;
        var devices = new Native.RAWINPUTDEVICE[usages.Length];
        for (int i = 0; i < devices.Length; i++)
            devices[i] = new Native.RAWINPUTDEVICE
            {
                usUsagePage = 1, usUsage = usages[i], // generic desktop
                dwFlags = on ? Native.RIDEV_INPUTSINK | flags : Native.RIDEV_REMOVE,
                hwndTarget = on ? Handle : IntPtr.Zero,
            };
        if (Native.RegisterRawInputDevices(devices, (uint)devices.Length, (uint)Marshal.SizeOf(typeof(Native.RAWINPUTDEVICE)))) registered = on;
        else if (OnError != null) OnError("raw " + name + " input: RegisterRawInputDevices failed (" + Marshal.GetLastWin32Error() + ")");
    }

    /// <summary>One WM_INPUT's RAWINPUT, when it is of `type` (0 mouse, 1 keyboard, 2 anything else): header, then the device's data. Else null.</summary>
    protected byte[] Read(IntPtr input, int type)
    {
        uint size = (uint)buffer.Length;
        if (Native.GetRawInputData(input, Native.RID_INPUT, buffer, ref size, (uint)HeaderSize) == uint.MaxValue) return null;
        return BitConverter.ToInt32(buffer, 0) == type ? buffer : null; // RAWINPUTHEADER.dwType
    }
}
