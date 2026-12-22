// Where the mouse is and when a button goes down, anywhere on screen, from raw input.
using System;
using System.Drawing;
using System.Windows.Forms;

/// <summary>
/// Mouse movement and presses anywhere on screen, for the hover layer, the popups' click-off and a side button that holds to read. A low-level mouse hook made the
/// cursor stutter everywhere whenever this thread was busy (painting a long popup, preparing a read, a garbage collection); raw
/// input can only delay a hover. Registered only while something is watching.
/// </summary>
class RawMouse : RawInputWindow
{
    /// <summary>The cursor moved; the point is where it is now.</summary>
    public Action<Point> OnMove;
    /// <summary>A left, right or middle button went down; the point is where the cursor is now.</summary>
    public Action<Point> OnPress;

    /// <summary>A side button went down, with its virtual-key code (VK_XBUTTON1 or 2).</summary>
    public Action<int> OnSideButton;

    bool moves, presses, sideButtons;
    Point last;

    public RawMouse() : base("mouse", new ushort[] { 2 }, 64, 0) { }

    public void WatchMoves(bool on)
    {
        if (on && !moves) last = new Point(int.MinValue, int.MinValue);
        moves = on;
        Register(moves || presses || sideButtons);
    }

    public void WatchPresses(bool on)
    {
        presses = on;
        Register(moves || presses || sideButtons);
    }

    /// <summary>On as long as the hold key is a side button, so every mouse movement gets here too: WndProc does little then.</summary>
    public void WatchSideButtons(bool on)
    {
        sideButtons = on;
        Register(moves || presses || sideButtons);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Native.WM_INPUT)
        {
            int flags = presses || sideButtons ? ButtonFlags(m.LParam) : 0;
            if (presses || moves)
            {
                Native.POINT c;
                Native.GetCursorPos(out c);
                var p = new Point(c.x, c.y);
                if (presses && OnPress != null && (flags & 0x15) != 0) OnPress(p); // RI_MOUSE_LEFT/RIGHT/MIDDLE_BUTTON_DOWN
                if (moves && OnMove != null && p != last) { last = p; OnMove(p); }
            }
            if (sideButtons && OnSideButton != null)
            {
                if ((flags & 0x40) != 0) OnSideButton(0x05); // RI_MOUSE_BUTTON_4_DOWN: VK_XBUTTON1
                if ((flags & 0x100) != 0) OnSideButton(0x06); // RI_MOUSE_BUTTON_5_DOWN: VK_XBUTTON2
            }
        }
        base.WndProc(ref m); // DefWindowProc frees the input
    }

    /// <summary>RAWMOUSE.usButtonFlags of one WM_INPUT, or 0 when it is not mouse input.</summary>
    int ButtonFlags(IntPtr input)
    {
        byte[] raw = Read(input, 0); // RIM_TYPEMOUSE
        return raw == null ? 0 : BitConverter.ToUInt16(raw, HeaderSize + 4); // RAWMOUSE: usFlags, 2 bytes of padding, then usButtonFlags
    }
}
