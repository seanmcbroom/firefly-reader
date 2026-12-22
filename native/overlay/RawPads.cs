// Game controller buttons anywhere, from raw input, for a controller button that holds to read.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/// <summary>
/// Buttons of any controller Windows lists as a gamepad or joystick (Xbox, PlayStation, Switch, generic). XInput would have to be
/// polled; raw input delivers each report the controller sends. Registered only while the hold key is a controller button, or while
/// the Hotkeys sheet listens for one. A button is its number in the controller's own report (1 is A on an Xbox pad, Square on a
/// PlayStation one). The D-pad and analog triggers are not buttons there.
/// </summary>
class RawPads : RawInputWindow
{
    /// <summary>A button went down, with its number (from 1).</summary>
    public Action<int> OnButton;

    const int MaxButtons = 128;

    class Pad
    {
        public IntPtr Prepared; // its report format (HidP preparsed data)
        public ushort[] Down = new ushort[MaxButtons], Before = new ushort[MaxButtons];
        public uint Count;
    }

    readonly Dictionary<IntPtr, Pad> pads = new Dictionary<IntPtr, Pad>();

    public RawPads() : base("controller", new ushort[] { 4, 5 }, 4096, Native.RIDEV_DEVNOTIFY) { }

    public void Watch(bool on)
    {
        Register(on);
        if (on) return;
        foreach (Pad pad in pads.Values) Marshal.FreeHGlobal(pad.Prepared);
        pads.Clear();
    }

    /// <summary>Is the button down on any controller? False once it is unplugged.</summary>
    public bool IsDown(int button)
    {
        foreach (Pad pad in pads.Values) if (Has(pad.Down, pad.Count, button)) return true;
        return false;
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Native.WM_INPUT)
        {
            byte[] raw = Read(m.LParam, 2); // RIM_TYPEHID
            if (raw != null) OnReports(raw);
        }
        else if (m.Msg == Native.WM_INPUT_DEVICE_CHANGE && (int)m.WParam == 2) Forget(m.LParam); // GIDC_REMOVAL
        base.WndProc(ref m); // DefWindowProc frees the input
    }

    /// <summary>RAWHID: the size of a report, how many there are, then the reports.</summary>
    void OnReports(byte[] raw)
    {
        Pad pad = PadOf(new IntPtr(BitConverter.ToInt64(raw, 8))); // RAWINPUTHEADER.hDevice (the helper is 64-bit)
        if (pad == null) return;
        int size = BitConverter.ToInt32(raw, HeaderSize), count = BitConverter.ToInt32(raw, HeaderSize + 4);
        for (int i = 0; i < count; i++) OnReport(pad, raw, HeaderSize + 8 + i * size, size);
    }

    void OnReport(Pad pad, byte[] raw, int at, int size)
    {
        ushort[] now = pad.Before; // reused: controllers can send hundreds of reports a second
        uint n = MaxButtons;
        int status = Native.HidP_GetUsages(0, 9, 0, now, ref n, pad.Prepared, ref raw[at], (uint)size); // input report, button page
        if (status != Native.HIDP_STATUS_SUCCESS) return; // a report without buttons (battery, motion)
        ushort[] before = pad.Down;
        uint had = pad.Count;
        pad.Before = before;
        pad.Down = now;
        pad.Count = n;
        for (int i = 0; i < n; i++)
            if (!Has(before, had, now[i]) && OnButton != null) OnButton(now[i]);
    }

    static bool Has(ushort[] list, uint count, int button)
    {
        for (int i = 0; i < count; i++) if (list[i] == button) return true;
        return false;
    }

    /// <summary>The controller, with its report format read the first time; null when it can't be read.</summary>
    Pad PadOf(IntPtr device)
    {
        Pad pad;
        if (pads.TryGetValue(device, out pad)) return pad;
        uint size = 0;
        Native.GetRawInputDeviceInfo(device, Native.RIDI_PREPARSEDDATA, IntPtr.Zero, ref size);
        if (size == 0) return null;
        IntPtr data = Marshal.AllocHGlobal((int)size);
        if ((int)Native.GetRawInputDeviceInfo(device, Native.RIDI_PREPARSEDDATA, data, ref size) <= 0) { Marshal.FreeHGlobal(data); return null; }
        pad = new Pad { Prepared = data };
        pads[device] = pad;
        return pad;
    }

    void Forget(IntPtr device)
    {
        Pad pad;
        if (!pads.TryGetValue(device, out pad)) return;
        pads.Remove(device);
        Marshal.FreeHGlobal(pad.Prepared);
    }
}
