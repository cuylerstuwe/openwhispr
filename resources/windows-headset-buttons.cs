using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// Reads only Consumer and Telephony HID collections through Windows Raw Input.
internal sealed class HeadsetButtons : NativeWindow, IDisposable
{
    const int WM_INPUT = 0x00ff, WM_DEVICE_CHANGE = 0x00fe, WM_CLOSE = 0x0010;
    const uint RID_INPUT = 0x10000003, RIDI_PREPARSEDDATA = 0x20000005, RIDI_DEVICEINFO = 0x2000000b;
    const uint INPUTSINK = 0x100, PAGEONLY = 0x20, DEVNOTIFY = 0x2000;
    static readonly uint HeaderSize = (uint)(8 + 2 * IntPtr.Size);

    [StructLayout(LayoutKind.Sequential)]
    struct Registration { public ushort Page, Usage; public uint Flags; public IntPtr Window; }
    [StructLayout(LayoutKind.Sequential)]
    struct Button { public ushort Usage, Page; }

    [DllImport("user32", SetLastError=true)]
    static extern bool RegisterRawInputDevices(Registration[] entries, uint count, uint size);
    [DllImport("user32")]
    static extern uint GetRawInputData(IntPtr input, uint command, IntPtr data, ref uint size, uint header);
    [DllImport("user32", EntryPoint="GetRawInputDeviceInfoW")]
    static extern uint DeviceInfo(IntPtr device, uint command, IntPtr data, ref uint size);
    [DllImport("hid")]
    static extern uint HidP_MaxUsageListLength(int reportType, ushort page, IntPtr descriptor);
    [DllImport("hid")]
    static extern int HidP_GetUsagesEx(int reportType, ushort link, [Out] Button[] buttons,
        ref uint count, IntPtr descriptor, IntPtr report, uint size);
    [DllImport("user32")]
    static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    sealed class Device : IDisposable
    {
        public IntPtr Descriptor;
        public Button[] Buttons;
        public string Identity;

        public static Device Open(IntPtr handle)
        {
            uint size = 32; // RID_DEVICE_INFO is 32 bytes on both architectures.
            IntPtr info = Marshal.AllocHGlobal((int)size);
            var device = new Device();
            try {
                Marshal.WriteInt32(info, (int)size);
                if (DeviceInfo(handle, RIDI_DEVICEINFO, info, ref size) == uint.MaxValue ||
                    Marshal.ReadInt32(info, 4) != 2) return null;
                int page = (ushort)Marshal.ReadInt16(info, 20);
                if (page != 0x0b && page != 0x0c) return null;
                device.Identity = String.Format(CultureInfo.InvariantCulture, "{0:x4}:{1:x4}:{2:x4}:{3:x4}",
                    Marshal.ReadInt32(info, 8), Marshal.ReadInt32(info, 12), page,
                    (ushort)Marshal.ReadInt16(info, 22));
                size = 0;
                if (DeviceInfo(handle, RIDI_PREPARSEDDATA, IntPtr.Zero, ref size) == uint.MaxValue ||
                    size == 0 || size > 1024 * 1024) return null;
                device.Descriptor = Marshal.AllocHGlobal((int)size);
                if (DeviceInfo(handle, RIDI_PREPARSEDDATA, device.Descriptor, ref size) != uint.MaxValue) {
                    uint count = HidP_MaxUsageListLength(0, 0, device.Descriptor);
                    if (count > 0 && count <= 4096) {
                        device.Buttons = new Button[count];
                        return device;
                    }
                }
                return null;
            } finally {
                Marshal.FreeHGlobal(info);
                if (device.Buttons == null) device.Dispose();
            }
        }

        public void Dispose() {
            if (Descriptor != IntPtr.Zero) Marshal.FreeHGlobal(Descriptor);
            Descriptor = IntPtr.Zero;
        }
    }

    readonly Dictionary<IntPtr, Device> devices = new Dictionary<IntPtr, Device>();

    HeadsetButtons() {
        CreateHandle(new CreateParams { Parent = new IntPtr(-3) }); // HWND_MESSAGE
        var entries = new Registration[2];
        for (int i = 0; i < entries.Length; i++)
            entries[i] = new Registration { Page = (ushort)(0x0b + i),
                Flags = INPUTSINK | PAGEONLY | DEVNOTIFY, Window = Handle };
        if (!RegisterRawInputDevices(entries, (uint)entries.Length, (uint)Marshal.SizeOf(typeof(Registration))))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }

    void ReadInput(IntPtr message) {
        uint size = 0;
        if (GetRawInputData(message, RID_INPUT, IntPtr.Zero, ref size, HeaderSize) != 0 ||
            size < HeaderSize + 8 || size > 1024 * 1024) return;
        IntPtr raw = Marshal.AllocHGlobal((int)size);
        try {
            if (GetRawInputData(message, RID_INPUT, raw, ref size, HeaderSize) != size ||
                Marshal.ReadInt32(raw) != 2) return;
            IntPtr handle = Marshal.ReadIntPtr(raw, 8);
            Device device;
            if (!devices.TryGetValue(handle, out device)) {
                // Windows can deliver input before the descriptor is available on reconnect.
                // Retry on the next report rather than caching a failed open until restart.
                device = Device.Open(handle);
                if (device == null) return;
                devices.Add(handle, device);
            }
            int start = (int)HeaderSize + 8;
            int reportSize = Marshal.ReadInt32(raw, start - 8);
            int reports = Marshal.ReadInt32(raw, start - 4);
            if (reportSize <= 0 || reports <= 0 || (long)reportSize * reports > size - start) return;
            for (int i = 0; i < reports; i++) {
                IntPtr report = IntPtr.Add(raw, start + i * reportSize);
                uint count = (uint)device.Buttons.Length;
                if (HidP_GetUsagesEx(0, 0, device.Buttons, ref count, device.Descriptor, report,
                    (uint)reportSize) != 0x00110000) continue;
                var active = new List<string>();
                for (int n = 0; n < count; n++) {
                    Button b = device.Buttons[n];
                    if (b.Page == 0x0b || b.Page == 0x0c)
                        active.Add(String.Format("{0:x4}:{1:x4}", b.Page, b.Usage));
                }
                // Some call-control adapters emit one empty telephony report per tap.
                // Distinguish an all-zero payload from an unparsed value or vendor field.
                bool empty = reportSize > 1;
                for (int n = 1; n < reportSize && empty; n++)
                    empty = Marshal.ReadByte(report, n) == 0;
                string state = active.Count > 0 ? String.Join(",", active) : empty ? "zero" : "other";
                Console.WriteLine("state {0:x} {1}:{2:x2} {3}", handle.ToInt64(), device.Identity,
                    Marshal.ReadByte(report), state);
            }
        } finally { Marshal.FreeHGlobal(raw); }
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == WM_INPUT) ReadInput(m.LParam);
        if (m.Msg == WM_DEVICE_CHANGE) {
            Device device;
            if (devices.TryGetValue(m.LParam, out device) && device != null) device.Dispose();
            devices.Remove(m.LParam);
            Console.WriteLine("device {0:x}", m.LParam.ToInt64());
        }
        if (m.Msg == WM_CLOSE) { Application.ExitThread(); return; }
        base.WndProc(ref m);
    }

    public void Dispose() {
        foreach (Device device in devices.Values) if (device != null) device.Dispose();
        DestroyHandle();
    }

    [STAThread]
    static int Main() {
        try {
            using (var receiver = new HeadsetButtons()) {
                IntPtr hwnd = receiver.Handle;
                var parent = new Thread(() => {
                    while (Console.ReadLine() != null) { }
                    PostMessage(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                });
                parent.IsBackground = true;
                parent.Start();
                Console.WriteLine("ready");
                Application.Run();
            }
            return 0;
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
