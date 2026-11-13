// What you hear, kept for card clips ({sentence-audio}): WASAPI loopback of the default playback device, mixed down to mono
// 16 kHz 16-bit samples in a 60 s ring buffer, in memory only. Runs only while a card field uses the token (SetEnabled), on its
// own thread that sleeps on the device's event (or 100 ms at most: loopback sends nothing while nothing plays). Silence is
// padded in by the clock, so a position (Now) stays a point in time. Follows a change of default device; a lost device is
// reopened after a second.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

sealed class GameAudio
{
    /// <summary>Samples per second of the ring and of every clip (src/shared/wav.ts CLIP_RATE).</summary>
    public const int Rate = 16000;
    const int RingSeconds = 60;
    const long BufferHns = 10000000; // the device buffer: 1 s, in 100 ns units (plenty for a 100 ms wake-up)

    public Action<string> OnLog;

    readonly short[] ring = new short[Rate * RingSeconds];
    readonly object ringLock = new object();
    long written; // samples ever put in the ring; the newest is at written - 1
    readonly Stopwatch clock = new Stopwatch();

    Thread thread;
    volatile bool running;
    readonly AutoResetEvent wake = new AutoResetEvent(false); // stop, or the default device changed
    volatile bool deviceChanged;

    // Mixing down and resampling: the running sum of the source frames that make the next output sample.
    double acc;
    int accN;
    long phase;
    long lastPacketMs = -1000; // when the device last sent anything (clock ms)
    float[] floats = new float[0]; // one packet's samples, reused
    short[] shorts = new short[0];

    public bool Enabled { get { return running; } }

    public void SetEnabled(bool on)
    {
        if (on == running) return;
        if (on)
        {
            lock (ringLock) { Array.Clear(ring, 0, ring.Length); written = 0; lastPacketMs = -1000; }
            clock.Restart();
            running = true;
            thread = new Thread(Run) { IsBackground = true, Name = "GameAudio" };
            thread.Start();
        }
        else
        {
            running = false;
            wake.Set();
            if (thread != null && !thread.Join(2000)) Log("game audio: the capture thread did not stop");
            thread = null;
            clock.Stop();
            Log("game audio: stopped");
        }
    }

    /// <summary>The position of the newest sample: a point in time to cut a clip around.</summary>
    public long Now()
    {
        lock (ringLock) { PadToClock(); return written; }
    }

    /// <summary>The samples from position `from` to `to`, cut to what the ring still holds (empty when none).</summary>
    public short[] Clip(long from, long to)
    {
        lock (ringLock)
        {
            PadToClock();
            from = Math.Max(from, Math.Max(0, written - ring.Length));
            to = Math.Min(to, written);
            if (to <= from) return new short[0];
            var o = new short[to - from];
            for (long p = from; p < to; p++) o[p - from] = ring[p % ring.Length];
            return o;
        }
    }

    void Log(string msg) { var l = OnLog; if (l != null) l(msg); }

    // ---- ring ----

    void Put(short s) { ring[written % ring.Length] = s; written++; }

    /// <summary>
    /// Nothing plays (loopback sends no packets for a while): fill silence up to the clock, less 50 ms of slack for packets on
    /// their way. While packets come, the ring follows the device's own clock, so a long playback gets no gaps. Under ringLock.
    /// </summary>
    void PadToClock()
    {
        if (!running || clock.ElapsedMilliseconds - lastPacketMs < 200) return;
        long due = (long)(clock.Elapsed.TotalSeconds * Rate) - Rate / 20;
        if (due - written > Rate / 10) while (written < due) Put(0);
    }

    /// <summary>One source frame (all channels mixed to one), resampled to Rate by averaging the frames each output sample covers.</summary>
    void Add(double mono, int sourceRate)
    {
        acc += mono; accN++;
        phase += Rate;
        if (phase < sourceRate) return;
        short v = (short)Math.Max(-32768, Math.Min(32767, Math.Round(acc / accN * 32767.0)));
        acc = 0; accN = 0;
        while (phase >= sourceRate) { phase -= sourceRate; Put(v); } // more than once only for a source under Rate
    }

    // ---- capture ----

    void Run()
    {
        while (running)
        {
            try { Capture(); }
            catch (Exception e) { Log("game audio: " + e.Message); }
            if (running && !deviceChanged) wake.WaitOne(1000); // no device, or it went away: try again in a second
            deviceChanged = false;
        }
    }

    /// <summary>Record the default playback device until stopped or the default changes. Throws when the device fails.</summary>
    void Capture()
    {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
        var notify = new DeviceNotify(this);
        IMMDevice device = null;
        IAudioClient client = null;
        IAudioCaptureClient capture = null;
        IntPtr format = IntPtr.Zero;
        var data = new AutoResetEvent(false);
        bool started = false;
        try
        {
            enumerator.RegisterEndpointNotificationCallback(notify);
            Check(enumerator.GetDefaultAudioEndpoint(0, 0, out device), "Finding the playback device"); // eRender, eConsole
            client = Activate(device);
            Check(client.GetMixFormat(out format), "GetMixFormat");
            int channels = Marshal.ReadInt16(format, 2);
            int sourceRate = Marshal.ReadInt32(format, 4);
            int bits = Marshal.ReadInt16(format, 14);
            bool isFloat = IsFloat(format);
            if (!(isFloat && bits == 32) && !(!isFloat && bits == 16))
                throw new Exception("unsupported mix format (" + bits + "-bit" + (isFloat ? " float" : "") + ")");
            // Event driven where Windows supports it for loopback; otherwise the 100 ms wake-up reads what came in.
            bool events = client.Initialize(0, Loopback | EventCallback, BufferHns, 0, format, IntPtr.Zero) == 0;
            if (events) Check(client.SetEventHandle(data.SafeWaitHandle.DangerousGetHandle()), "SetEventHandle");
            else
            {
                Marshal.ReleaseComObject(client);
                client = Activate(device);
                Check(client.Initialize(0, Loopback, BufferHns, 0, format, IntPtr.Zero), "Initialize");
            }
            object o;
            Guid iid = IidCaptureClient;
            Check(client.GetService(ref iid, out o), "GetService");
            capture = (IAudioCaptureClient)o;
            Check(client.Start(), "Start");
            started = true;
            acc = 0; accN = 0; phase = 0;
            Log("game audio: recording " + sourceRate + " Hz, " + channels + " ch" + (events ? "" : " (polled)"));
            var waits = new WaitHandle[] { wake, data };
            while (running && !deviceChanged)
            {
                if (WaitHandle.WaitAny(waits, 100) == 0) break; // stop, or the default device changed
                Drain(capture, channels, sourceRate, isFloat);
            }
        }
        finally
        {
            if (started) client.Stop();
            try { enumerator.UnregisterEndpointNotificationCallback(notify); } catch (Exception) { }
            if (format != IntPtr.Zero) Marshal.FreeCoTaskMem(format);
            if (capture != null) Marshal.ReleaseComObject(capture);
            if (client != null) Marshal.ReleaseComObject(client);
            if (device != null) Marshal.ReleaseComObject(device);
            Marshal.ReleaseComObject(enumerator);
            data.Dispose();
        }
    }

    /// <summary>Everything the device has captured, into the ring; then silence up to the clock if it sent nothing.</summary>
    void Drain(IAudioCaptureClient capture, int channels, int sourceRate, bool isFloat)
    {
        uint next;
        Check(capture.GetNextPacketSize(out next), "GetNextPacketSize");
        lock (ringLock)
        {
            while (next > 0)
            {
                IntPtr buf; uint frames; int flags; ulong devPos, qpcPos;
                Check(capture.GetBuffer(out buf, out frames, out flags, out devPos, out qpcPos), "GetBuffer");
                bool silent = (flags & 2) != 0; // AUDCLNT_BUFFERFLAGS_SILENT
                int count = (int)frames * channels;
                if (!silent && isFloat) { if (floats.Length < count) floats = new float[count]; Marshal.Copy(buf, floats, 0, count); }
                if (!silent && !isFloat) { if (shorts.Length < count) shorts = new short[count]; Marshal.Copy(buf, shorts, 0, count); }
                for (int f = 0; f < frames; f++)
                {
                    double sum = 0;
                    if (!silent)
                        for (int c = 0, i = f * channels; c < channels; c++, i++) sum += isFloat ? floats[i] : shorts[i] / 32768.0;
                    Add(sum / channels, sourceRate);
                }
                Check(capture.ReleaseBuffer(frames), "ReleaseBuffer");
                lastPacketMs = clock.ElapsedMilliseconds;
                Check(capture.GetNextPacketSize(out next), "GetNextPacketSize");
            }
            PadToClock();
        }
    }

    static IAudioClient Activate(IMMDevice device)
    {
        object o;
        Guid iid = IidAudioClient;
        Check(device.Activate(ref iid, 0x17, IntPtr.Zero, out o), "Activate"); // CLSCTX_ALL
        return (IAudioClient)o;
    }

    /// <summary>Is the mix format 32-bit float (WAVE_FORMAT_IEEE_FLOAT, or EXTENSIBLE with the float subtype)?</summary>
    static bool IsFloat(IntPtr format)
    {
        int tag = (ushort)Marshal.ReadInt16(format, 0);
        if (tag == 3) return true;
        if (tag != 0xFFFE) return false;
        var sub = new byte[16];
        Marshal.Copy(new IntPtr(format.ToInt64() + 24), sub, 0, 16);
        return new Guid(sub) == FloatSubtype;
    }

    static void Check(int hr, string what)
    {
        if (hr == unchecked((int)0x88890004)) throw new Exception("the playback device went away"); // AUDCLNT_E_DEVICE_INVALIDATED
        if (hr != 0) throw new Exception(what + " failed (0x" + hr.ToString("x8") + ")");
    }

    const int Loopback = 0x00020000, EventCallback = 0x00040000; // AUDCLNT_STREAMFLAGS_*
    static readonly Guid IidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    static readonly Guid IidCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
    static readonly Guid FloatSubtype = new Guid("00000003-0000-0010-8000-00aa00389b71"); // KSDATAFORMAT_SUBTYPE_IEEE_FLOAT

    /// <summary>Told by Windows when the default device changes: the capture restarts on the new one.</summary>
    sealed class DeviceNotify : IMMNotificationClient
    {
        readonly GameAudio owner;
        public DeviceNotify(GameAudio owner) { this.owner = owner; }
        public void OnDeviceStateChanged(string deviceId, int newState) { }
        public void OnDeviceAdded(string deviceId) { }
        public void OnDeviceRemoved(string deviceId) { }
        public void OnDefaultDeviceChanged(int flow, int role, string defaultDeviceId)
        {
            if (flow != 0 || role != 0) return; // eRender, eConsole
            owner.deviceChanged = true;
            owner.wake.Set();
        }
        public void OnPropertyValueChanged(string deviceId, PropertyKey key) { }
    }

    // ---- Core Audio COM interfaces (mmdeviceapi.h, audioclient.h), only the methods used, in vtable order ----

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorCom { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IMMNotificationClient client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IMMNotificationClient client);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint frames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr format);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr handle);
        [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out int flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PropertyKey { public Guid FormatId; public int PropertyId; }

    [ComImport, Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMNotificationClient
    {
        void OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string deviceId, int newState);
        void OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string deviceId);
        void OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string deviceId);
        void OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string defaultDeviceId);
        void OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string deviceId, PropertyKey key);
    }
}
