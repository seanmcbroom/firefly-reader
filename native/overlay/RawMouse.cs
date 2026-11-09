// Where the mouse is and when a button goes down, anywhere on screen, from raw input.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/// <summary>
/// Mouse movement and presses anywhere on screen, for the hover layer and the popup's click-off. Raw input (WM_INPUT with
/// RIDEV_INPUTSINK, to this message-only window) is posted. A low-level mouse hook, by contrast, is called by Windows, which waits
/// for it before it moves the pointer, so a busy UI thread (painting a long popup, preparing a read) or a garbage collection made
/// the cursor stutter everywhere. Here they can only delay a hover. Registered only while something is watching.
/// </summary>
class RawMouse : NativeWindow
{
    /// <summary>The cursor moved; the point is where it is now.</summary>
    public Action<Point> OnMove;
    /// <summary>A left, right or middle button went down; the point is where the cursor is now.</summary>
    public Action<Point> OnPress;
    public Action<string> OnError;

    static readonly int HeaderSize = Marshal.SizeOf(typeof(Native.RAWINPUTHEADER));
    readonly byte[] buffer = new byte[64]; // a mouse RAWINPUT is 40 bytes (32-bit) or 48 (64-bit)
    bool moves, presses, registered;
    Point last;

    public RawMouse()
    {
        CreateHandle(new CreateParams { Parent = new IntPtr(-3) }); // HWND_MESSAGE
    }

    public void WatchMoves(bool on)
    {
        if (on && !moves) last = new Point(int.MinValue, int.MinValue);
        moves = on;
        Update();
    }

    public void WatchPresses(bool on)
    {
        presses = on;
        Update();
    }

    void Update()
    {
        bool want = moves || presses;
        if (want == registered) return;
        var device = new Native.RAWINPUTDEVICE
        {
            usUsagePage = 1, usUsage = 2, // generic desktop: mouse
            dwFlags = want ? 0x100u : 0x1u, // RIDEV_INPUTSINK (in the background too) / RIDEV_REMOVE
            hwndTarget = want ? Handle : IntPtr.Zero,
        };
        if (Native.RegisterRawInputDevices(new[] { device }, 1, (uint)Marshal.SizeOf(typeof(Native.RAWINPUTDEVICE)))) registered = want;
        else if (OnError != null) OnError("raw mouse input: RegisterRawInputDevices failed (" + Marshal.GetLastWin32Error() + ")");
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x00FF) // WM_INPUT
        {
            Native.POINT c;
            Native.GetCursorPos(out c);
            var p = new Point(c.x, c.y);
            if (presses && OnPress != null && (ButtonFlags(m.LParam) & 0x15) != 0) OnPress(p); // RI_MOUSE_LEFT/RIGHT/MIDDLE_BUTTON_DOWN
            if (moves && OnMove != null && p != last) { last = p; OnMove(p); }
        }
        base.WndProc(ref m); // DefWindowProc frees the input
    }

    /// <summary>RAWMOUSE.usButtonFlags of one WM_INPUT, or 0 when it is not mouse input.</summary>
    int ButtonFlags(IntPtr input)
    {
        uint size = (uint)buffer.Length;
        if (Native.GetRawInputData(input, 0x10000003, buffer, ref size, (uint)HeaderSize) == uint.MaxValue) return 0; // RID_INPUT
        if (BitConverter.ToInt32(buffer, 0) != 0) return 0; // RAWINPUTHEADER.dwType: RIM_TYPEMOUSE
        return BitConverter.ToUInt16(buffer, HeaderSize + 4); // RAWMOUSE: usFlags, 2 bytes of padding, then usButtonFlags
    }
}
