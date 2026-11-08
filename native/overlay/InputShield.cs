// The free cursor: an almost invisible full-screen window that takes the focus from a game that has captured the mouse.
using System;
using System.Drawing;
using System.Windows.Forms;

/// <summary>
/// A free cursor for games that capture the mouse (hidden, clipped, re-centred every frame). While you read, this almost invisible
/// window covers the screen and takes focus: the game stops getting mouse input (so the camera does not spin), the game's cursor
/// clipping is released, and the system arrow shows. Focus goes back to the game afterwards.
/// </summary>
class InputShield : Form
{
    public InputShield()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        BackColor = Color.Black;
        Opacity = 0.01; // see-through, but not click-through: it has to receive the mouse
        Cursor = Cursors.Arrow;
    }

    protected override CreateParams CreateParams
    {
        get { var cp = base.CreateParams; cp.ExStyle |= 0x00000080; return cp; } // TOOLWINDOW: no taskbar button, no Alt+Tab entry
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x20) { Cursor.Current = Cursors.Arrow; m.Result = (IntPtr)1; return; } // WM_SETCURSOR: always the arrow
        base.WndProc(ref m);
    }
}
