// Key presses anywhere, from raw input, for the desktop hold key.
using System;
using System.Windows.Forms;

/// <summary>
/// Keys going down and up anywhere. RegisterHotKey would take the key away from every other program (Shift would stop typing
/// capitals); raw input only watches it. Registered only while the desktop key is on.
/// </summary>
class RawKeys : RawInputWindow
{
    /// <summary>A key went down (true) or up (false), with its virtual-key code (generic: VK_SHIFT, not left or right).</summary>
    public Action<int, bool> OnKey;

    public RawKeys() : base("keyboard", new ushort[] { 6 }, 64, 0) { }

    public void Watch(bool on) { Register(on); }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Native.WM_INPUT && OnKey != null)
        {
            byte[] raw = Read(m.LParam, 1); // RIM_TYPEKEYBOARD
            if (raw != null)
            {
                // RAWKEYBOARD: MakeCode, Flags, Reserved, VKey (2 bytes each)
                int flags = BitConverter.ToUInt16(raw, HeaderSize + 2);
                int vk = BitConverter.ToUInt16(raw, HeaderSize + 6);
                if (vk != 0xFF) OnKey(vk, (flags & 1) == 0); // 0xFF: part of an escape sequence; RI_KEY_BREAK: up
            }
        }
        base.WndProc(ref m); // DefWindowProc frees the input
    }
}
