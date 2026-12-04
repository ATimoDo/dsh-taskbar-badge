using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace DshTaskbarBadge {
    public sealed class Snapshot {
        public int Count;
        public int Windows;
        public int VerifiedWindows;
        public bool Foreground;
        public int OwnerPid;
        public bool IconFound;
        public bool TaskbarVisible;
        public int AnchorX;
        public int AnchorY;
        public int AnchorScore;
        public int BadgeSize;
        public bool FormVisible;
        public bool Cloaked;
        public int FormLeft;
        public int FormTop;
        public int FormWidth;
        public int FormHeight;
        public long FormHandle;
        public long LocateCount;
        public long KeeperTicks;
        public string KeeperError;
        public bool Dragging;
    }

    sealed class BadgeForm : Form {
        public Action Repaint;

        public BadgeForm() {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            Size = new System.Drawing.Size(24, 24);
            SetStyle(ControlStyles.Opaque, true);
            SetStyle(ControlStyles.UserPaint, true);
        }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override void OnPaintBackground(PaintEventArgs e) { }
        protected override void OnPaint(PaintEventArgs e) { }

        // A layered window painted by UpdateLayeredWindow keeps its surface, but
        // anything that invalidates it erases the redirection surface to blank.
        // Handle WM_PAINT ourselves: re-apply the bitmap and return without ever
        // letting DefWindowProc paint (which would present one blank frame).
        protected override void WndProc(ref Message message) {
            if (message.Msg == 0x0014) { message.Result = (IntPtr)1; return; } // WM_ERASEBKGND
            if (message.Msg == 0x000F) {                                       // WM_PAINT
                if (Repaint != null) Repaint();
                message.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref message);
        }

        protected override CreateParams CreateParams {
            get {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW
                cp.ExStyle |= 0x00080000; // WS_EX_LAYERED
                cp.ExStyle |= 0x00000020; // WS_EX_TRANSPARENT
                cp.ExStyle |= 0x00000008; // WS_EX_TOPMOST
                return cp;
            }
        }
    }

    public sealed class Controller : IDisposable {
        const uint ProcessSnapshot = 2;
        const uint Owner = 4;
        const uint RootOwner = 3;
        const int SwHide = 0;
        const int SwShowNoActivate = 4;
        const uint SwpNoActivate = 0x0010;
        const uint SwpNoMove = 0x0002;
        const uint SwpNoSize = 0x0001;
        const uint SwpShowWindow = 0x0040;
        const uint UlwAlpha = 0x00000002;
        const int MaxCount = 9999;
        const int IconMatchThreshold = 60;
        static readonly IntPtr HwndTopmost = new IntPtr(-1);

        readonly int hostPid;
        int ownerPid;
        string ownerPath;
        Bitmap ownerIcon;
        BadgeForm form;
        int count;
        int badgeSize;
        int badgeX;
        int badgeY;
        int anchorScore;
        long locateCount;
        long keeperTicks;
        string keeperError = "";
        bool iconFound;
        bool hasLastIcon;
        int lastIconLeft;
        int lastIconTop;
        int lastIconSize;
        bool taskbarVisible;
        bool shown;
        bool disposed;
        Thread keeper;
        volatile bool keepKeeper;
        Thread uiThread;
        readonly ManualResetEventSlim uiReady = new ManualResetEventSlim(false);
        IntPtr surfaceDc;
        IntPtr surfaceBitmap;
        IntPtr surfaceOld;
        int surfaceCount = -1;
        int surfaceSize;

        [StructLayout(LayoutKind.Sequential)]
        struct NativePoint { public int X; public int Y; public NativePoint(int x, int y) { X = x; Y = y; } }
        [StructLayout(LayoutKind.Sequential)]
        struct NativeSize { public int Cx; public int Cy; public NativeSize(int x, int y) { Cx = x; Cy = y; } }
        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        struct BlendFunction { public byte BlendOp; public byte BlendFlags; public byte SourceConstantAlpha; public byte AlphaFormat; }
        [StructLayout(LayoutKind.Sequential)]
        struct NativeRect { public int Left; public int Top; public int Right; public int Bottom; }

        delegate bool WindowCallback(IntPtr window, IntPtr parameter);

        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

        // Per Monitor V2 keeps the badge aligned with the taskbar on mixed-DPI
        // desktops; fall back to the system-aware default when unavailable.
        static void EnablePerMonitorDpi() {
            try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { }
        }

        [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int virtualKey);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out NativePoint point);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string className, string windowName);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
        [DllImport("user32.dll", SetLastError=true)] static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
        [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
        [DllImport("user32.dll", SetLastError=true)] static extern bool UpdateLayeredWindow(IntPtr window, IntPtr destinationDc, ref NativePoint destination, ref NativeSize size, IntPtr sourceDc, ref NativePoint source, uint colorKey, ref BlendFunction blend, uint flags);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
        [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, EntryPoint="Process32FirstW")] static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, EntryPoint="Process32NextW")] static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        struct ProcessEntry {
            public uint Size;
            public uint Usage;
            public uint ProcessId;
            public UIntPtr HeapId;
            public uint ModuleId;
            public uint Threads;
            public uint ParentId;
            public int Priority;
            public uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Name;
        }

        public Controller(int hostProcessId) {
            SetProcessDPIAware();
            EnablePerMonitorDpi();
            hostPid = hostProcessId;
            ResolveOwner();
            StartKeeper();
        }

        static int[] Ancestors(int processId) {
            var parents = new Dictionary<int, int>();
            var snapshot = CreateToolhelp32Snapshot(ProcessSnapshot, 0);
            if (snapshot == new IntPtr(-1)) throw new Win32Exception();
            try {
                var entry = new ProcessEntry();
                entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry));
                if (Process32First(snapshot, ref entry)) {
                    do { parents[(int)entry.ProcessId] = (int)entry.ParentId; }
                    while (Process32Next(snapshot, ref entry));
                }
            } finally { CloseHandle(snapshot); }
            var result = new List<int>();
            var visited = new HashSet<int>();
            while (processId > 0 && visited.Add(processId) && result.Count < 32) {
                result.Add(processId);
                if (!parents.TryGetValue(processId, out processId)) break;
            }
            return result.ToArray();
        }

        static bool HasMainWindow(int processId) {
            bool found = false;
            EnumWindows(delegate(IntPtr window, IntPtr unused) {
                uint candidate;
                GetWindowThreadProcessId(window, out candidate);
                if ((int)candidate != processId || !IsWindowVisible(window) || GetWindow(window, Owner) != IntPtr.Zero) return true;
                var name = new StringBuilder(256);
                GetClassName(window, name, name.Capacity);
                if (name.ToString() != "Chrome_WidgetWin_1") return true;
                found = true;
                return false;
            }, IntPtr.Zero);
            return found;
        }

        static int CountMainWindows(int processId) {
            if (processId <= 0) return 0;
            int found = 0;
            EnumWindows(delegate(IntPtr window, IntPtr unused) {
                uint candidate;
                GetWindowThreadProcessId(window, out candidate);
                if ((int)candidate != processId || !IsWindowVisible(window) || GetWindow(window, Owner) != IntPtr.Zero) return true;
                var name = new StringBuilder(256);
                GetClassName(window, name, name.Capacity);
                if (name.ToString() == "Chrome_WidgetWin_1") found++;
                return true;
            }, IntPtr.Zero);
            return found;
        }

        static int FindOwnerPid(int hostProcessId) {
            foreach (var processId in Ancestors(hostProcessId)) {
                if (HasMainWindow(processId)) return processId;
            }
            return 0;
        }

        static string FindOwnerPath(int processId) {
            if (processId <= 0) return null;
            try {
                using (var process = Process.GetProcessById(processId)) return process.MainModule.FileName;
            } catch { return null; }
        }

        static Bitmap LoadOwnerIcon(string path) {
            if (string.IsNullOrEmpty(path)) return null;
            try {
                using (var icon = Icon.ExtractAssociatedIcon(path)) {
                    if (icon == null) return null;
                    return icon.ToBitmap();
                }
            } catch { return null; }
        }

        void ResolveOwner() {
            if (ownerPid > 0 && ownerIcon != null) return;
            var candidatePid = FindOwnerPid(hostPid);
            if (candidatePid <= 0) return;
            var candidatePath = FindOwnerPath(candidatePid);
            var candidateIcon = LoadOwnerIcon(candidatePath);
            if (candidateIcon == null) return;
            if (ownerIcon != null) ownerIcon.Dispose();
            ownerPid = candidatePid;
            ownerPath = candidatePath;
            ownerIcon = candidateIcon;
        }

        void StartKeeper() {
            keepKeeper = true;
            keeper = new Thread(delegate() {
                var sinceCheck = 0;
                var sinceLocate = 0;
                while (keepKeeper) {
                    try {
                        keeperTicks++;
                        if (shown && form != null && form.IsHandleCreated) {
                            // Taskbar buttons move when the user reorders them. A badge
                            // pinned to the old coordinates then floats over the wrong
                            // icon. Track every ~16 ms while a button drag is in progress
                            // (that is when the icon actually moves) and every ~256 ms
                            // otherwise, so idle CPU stays near zero.
                            var drag = IsTaskbarDrag();
                            if (++sinceLocate >= (drag ? 1 : 16)) {
                                sinceLocate = 0;
                                RepositionBadge();
                            }
                            OnUi(delegate() {
                                SetWindowPos(form.Handle, HwndTopmost, 0, 0, 0, 0,
                                    SwpNoActivate | SwpNoMove | SwpNoSize);
                                // Re-push the cached surface: shell animations can
                                // blank the layered content while the window stays
                                // visible, and a blank frame is user-visible.
                                RepaintBadge();
                            }, false);
                        } else {
                            sinceLocate = 0;
                        }
                        // The worker blocks on stdin, so nothing else can notice a
                        // dead parent: without this check an orphan lingers forever.
                        if (++sinceCheck >= 60) {
                            sinceCheck = 0;
                            // Kill rather than Environment.Exit: the main thread is
                            // blocked in ReadLine, so a graceful shutdown never runs.
                            if (!ParentAlive()) Process.GetCurrentProcess().Kill();
                        }
                    } catch (Exception keeperFailure) {
                        keeperError = keeperFailure.GetType().Name + ": " + keeperFailure.Message;
                    }
                    Thread.Sleep(16);
                }
            });
            keeper.IsBackground = true;
            keeper.Priority = ThreadPriority.AboveNormal;
            keeper.Start();
        }

        // Keep the overlay glued to the icon when the taskbar is rearranged or
        // scales. A temporarily missing icon (mid-drag) keeps the last position
        // rather than hiding, so the badge does not blink during the gesture.
        void RepositionBadge() {
            if (!shown || form == null || !form.IsHandleCreated || count <= 0) return;
            int x, y, score, size;
            if (!FindIcon(out x, out y, out score, out size)) return;
            locateCount++;
            int left, top, badge;
            ComputePlacement(x, y, size, out left, out top, out badge);
            anchorScore = score;
            iconFound = true;
            if (left == badgeX && top == badgeY && badge == badgeSize) return;
            badgeX = left;
            badgeY = top;
            badgeSize = badge;
            var value = count;
            OnUi(delegate() {
                ApplyBitmap(value, badge, left, top);
                SetWindowPos(form.Handle, HwndTopmost, left, top, badge, badge,
                    SwpNoActivate | SwpShowWindow);
            }, false);
        }

        static void ComputePlacement(int x, int y, int size, out int left, out int top, out int badge) {
            var screen = Screen.PrimaryScreen.Bounds;
            // Match the Codex badge: a compact disc that sits mostly inside the
            // icon's lower-right corner instead of hanging off it.
            badge = Math.Max(14, (int)Math.Round(size * 0.50));
            left = x + size - (int)Math.Round(size * 0.47);
            top = y + size - (int)Math.Round(size * 0.55);
            if (left + badge > screen.Right) left = screen.Right - badge;
            if (top + badge > screen.Bottom) top = screen.Bottom - badge;
        }

        bool ParentAlive() {
            try {
                using (var parent = Process.GetProcessById(hostPid)) return !parent.HasExited;
            } catch {
                return false;
            }
        }

        static int[] ReadPixels(Bitmap bitmap) {
            var data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height),
                ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try {
                var pixels = new int[bitmap.Width * bitmap.Height];
                var stride = Math.Abs(data.Stride);
                for (var row = 0; row < bitmap.Height; row++) {
                    var sourceRow = data.Stride > 0 ? row : bitmap.Height - 1 - row;
                    Marshal.Copy(IntPtr.Add(data.Scan0, sourceRow * stride), pixels, row * bitmap.Width, bitmap.Width);
                }
                return pixels;
            } finally {
                bitmap.UnlockBits(data);
            }
        }

        static Bitmap CaptureTaskbar(NativeRect rect) {
            var bitmap = new Bitmap(rect.Right - rect.Left, rect.Bottom - rect.Top, PixelFormat.Format32bppArgb);
            using (var graphics = Graphics.FromImage(bitmap)) {
                graphics.CopyFromScreen(rect.Left, rect.Top, 0, 0, bitmap.Size, CopyPixelOperation.SourceCopy);
            }
            return bitmap;
        }

        bool GetTaskbarRect(out NativeRect rect) {
            rect = new NativeRect();
            var taskbar = FindWindow("Shell_TrayWnd", null);
            if (taskbar == IntPtr.Zero || !IsWindowVisible(taskbar)) return false;
            if (!GetWindowRect(taskbar, out rect)) return false;
            if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) return false;
            var screen = Screen.PrimaryScreen.Bounds;
            return (rect.Right - rect.Left) > 200 && (rect.Bottom - rect.Top) < 200
                && Math.Abs(rect.Bottom - screen.Bottom) <= 4;
        }

        // True while the user is holding the left button down near the taskbar,
        // which is how a button drag/reorder looks from the outside.
        bool IsTaskbarDrag() {
            if ((GetAsyncKeyState(0x01) & 0x8000) == 0) return false;
            NativeRect rect;
            if (!GetTaskbarRect(out rect)) return false;
            NativePoint point;
            if (!GetCursorPos(out point)) return false;
            return point.Y >= rect.Top - 32;
        }

        // Mean absolute RGB difference between the icon template and one candidate
        // position in the captured taskbar strip. `step` trades accuracy for speed.
        static int ScoreAt(int[] pixels, int width, int[] template, int iconSize,
            int left, int top, int skipX, int skipY, int step) {
            long difference = 0;
            var sampled = 0;
            for (var ty = 0; ty < iconSize; ty += step) {
                var row = (top + ty) * width + left;
                for (var tx = 0; tx < iconSize; tx += step) {
                    var pixel = template[ty * iconSize + tx];
                    if ((pixel >> 24 & 255) < 200) continue;
                    if (tx >= skipX && ty >= skipY) continue;
                    var candidate = pixels[row + tx];
                    difference += Math.Abs((pixel >> 16 & 255) - (candidate >> 16 & 255));
                    difference += Math.Abs((pixel >> 8 & 255) - (candidate >> 8 & 255));
                    difference += Math.Abs((pixel & 255) - (candidate & 255));
                    sampled += 3;
                }
            }
            return sampled == 0 ? Int32.MaxValue : (int)(difference / sampled);
        }

        void RememberIcon(int left, int top, int size) {
            hasLastIcon = true;
            lastIconLeft = left;
            lastIconTop = top;
            lastIconSize = size;
        }

        // Re-locates the icon around the previous hit and captures only that
        // neighbourhood. `left`/`top` are relative to the taskbar rect.
        bool TryFastPath(NativeRect taskbar, int[] template, int iconSize, int skipX, int skipY,
            out int x, out int y, out int score) {
            x = 0;
            y = 0;
            score = Int32.MaxValue;
            if (!hasLastIcon || lastIconSize != iconSize) return false;
            var width = taskbar.Right - taskbar.Left;
            var height = taskbar.Bottom - taskbar.Top;
            var fromLeft = Math.Max(0, lastIconLeft - 180);
            var toLeft = Math.Min(width - iconSize, lastIconLeft + 180);
            var fromTop = Math.Max(0, lastIconTop - 24);
            var toTop = Math.Min(height - iconSize, lastIconTop + 40);
            if (toLeft < fromLeft || toTop < fromTop) return false;
            var region = new NativeRect {
                Left = taskbar.Left + fromLeft,
                Top = taskbar.Top + fromTop,
                Right = taskbar.Left + toLeft + iconSize,
                Bottom = taskbar.Top + toTop + iconSize
            };
            using (var capture = CaptureTaskbar(region)) {
                var pixels = ReadPixels(capture);
                var regionWidth = capture.Width;
                var regionHeight = capture.Height;
                var best = Int32.MaxValue;
                var bestLeft = -1;
                var bestTop = -1;
                for (var top = 0; top <= regionHeight - iconSize; top += 2) {
                    for (var left = 0; left <= regionWidth - iconSize; left += 2) {
                        var candidateScore = ScoreAt(pixels, regionWidth, template, iconSize, left, top, skipX, skipY, 2);
                        if (candidateScore < best) {
                            best = candidateScore;
                            bestLeft = left;
                            bestTop = top;
                        }
                    }
                }
                if (bestLeft < 0 || best > IconMatchThreshold) return false;
                for (var top = Math.Max(0, bestTop - 2); top <= Math.Min(regionHeight - iconSize, bestTop + 2); top++) {
                    for (var left = Math.Max(0, bestLeft - 2); left <= Math.Min(regionWidth - iconSize, bestLeft + 2); left++) {
                        var candidateScore = ScoreAt(pixels, regionWidth, template, iconSize, left, top, skipX, skipY, 1);
                        if (candidateScore < score) {
                            score = candidateScore;
                            x = region.Left + left;
                            y = region.Top + top;
                        }
                    }
                }
                if (score > IconMatchThreshold) return false;
                RememberIcon(x - taskbar.Left, y - taskbar.Top, iconSize);
                return true;
            }
        }

        bool FindIcon(out int x, out int y, out int score, out int size) {
            x = 0; y = 0; score = Int32.MaxValue; size = 0;
            taskbarVisible = false;
            if (ownerIcon == null) return false;
            NativeRect rect;
            if (!GetTaskbarRect(out rect)) return false;
            taskbarVisible = true;

            var iconSize = (int)Math.Round((rect.Bottom - rect.Top) * 0.64);
            iconSize = Math.Max(24, Math.Min(48, iconSize));
            size = iconSize;

            using (var scaled = new Bitmap(iconSize, iconSize, PixelFormat.Format32bppArgb))
            using (var graphics = Graphics.FromImage(scaled)) {
                graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                graphics.Clear(Color.Transparent);
                graphics.DrawImage(ownerIcon, new Rectangle(0, 0, iconSize, iconSize));
                var template = ReadPixels(scaled);
                // The overlay sits on the icon's bottom-right corner, so those
                // template pixels always contain our own badge instead of the
                // icon. Ignore exactly that footprint or re-locating the icon
                // fails while the badge is visible.
                var skipX = iconSize - (int)Math.Round(iconSize * 0.45);
                var skipY = iconSize - (int)Math.Round(iconSize * 0.62);
                // Steady state: the button has not moved, so a small capture around
                // the previous hit is enough. This keeps 30 Hz tracking cheap.
                if (TryFastPath(rect, template, iconSize, skipX, skipY, out x, out y, out score)) return true;

                using (var taskbar = CaptureTaskbar(rect)) {
                    var pixels = ReadPixels(taskbar);
                    var width = taskbar.Width;
                    var height = taskbar.Height;
                    // Coarse pass at half resolution, then refine around the winner.
                    var bestLeft = -1;
                    var bestTop = -1;
                    var bestScore = Int32.MaxValue;
                    for (var top = 0; top <= height - iconSize; top += 2) {
                        for (var left = 0; left <= width - iconSize; left += 2) {
                            long difference = 0;
                            var sampled = 0;
                            for (var ty = 0; ty < iconSize; ty += 2) {
                                var row = (top + ty) * width + left;
                                for (var tx = 0; tx < iconSize; tx += 2) {
                                    var pixel = template[ty * iconSize + tx];
                                    if ((pixel >> 24 & 255) < 200) continue;
                                    if (tx >= skipX && ty >= skipY) continue;
                                    var candidate = pixels[row + tx];
                                    difference += Math.Abs((pixel >> 16 & 255) - (candidate >> 16 & 255));
                                    difference += Math.Abs((pixel >> 8 & 255) - (candidate >> 8 & 255));
                                    difference += Math.Abs((pixel & 255) - (candidate & 255));
                                    sampled += 3;
                                }
                            }
                            if (sampled == 0) continue;
                            var candidateScore = (int)(difference / sampled);
                            if (candidateScore < bestScore) {
                                bestScore = candidateScore;
                                bestLeft = left;
                                bestTop = top;
                            }
                        }
                    }
                    if (bestLeft >= 0) {
                        var fromLeft = Math.Max(0, bestLeft - 2);
                        var toLeft = Math.Min(width - iconSize, bestLeft + 2);
                        var fromTop = Math.Max(0, bestTop - 2);
                        var toTop = Math.Min(height - iconSize, bestTop + 2);
                        for (var top = fromTop; top <= toTop; top++) {
                            for (var left = fromLeft; left <= toLeft; left++) {
                                long difference = 0;
                                var sampled = 0;
                                for (var ty = 0; ty < iconSize; ty++) {
                                    var row = (top + ty) * width + left;
                                    for (var tx = 0; tx < iconSize; tx++) {
                                        var pixel = template[ty * iconSize + tx];
                                        if ((pixel >> 24 & 255) < 200) continue;
                                        if (tx >= skipX && ty >= skipY) continue;
                                        var candidate = pixels[row + tx];
                                        difference += Math.Abs((pixel >> 16 & 255) - (candidate >> 16 & 255));
                                        difference += Math.Abs((pixel >> 8 & 255) - (candidate >> 8 & 255));
                                        difference += Math.Abs((pixel & 255) - (candidate & 255));
                                        sampled += 3;
                                    }
                                }
                                if (sampled == 0) continue;
                                var candidateScore = (int)(difference / sampled);
                                if (candidateScore < score) {
                                    score = candidateScore;
                                    x = left + rect.Left;
                                    y = top + rect.Top;
                                }
                            }
                        }
                    }
                }
            }
            if (score <= IconMatchThreshold) RememberIcon(x - rect.Left, y - rect.Top, iconSize);
            return score <= IconMatchThreshold;
        }

        static Bitmap DrawBadge(int value, int size) {
            var label = value > 99 ? "99+" : value.ToString(System.Globalization.CultureInfo.InvariantCulture);
            // UpdateLayeredWindow with AC_SRC_ALPHA expects PREMULTIPLIED pixels.
            // A straight-alpha surface gives antialiased edges a dark halo, so the
            // badge is composed directly into a premultiplied surface.
            var bitmap = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
            using (var graphics = Graphics.FromImage(bitmap)) {
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                graphics.Clear(Color.Transparent);
                var bounds = new RectangleF(0.5f, 0.5f, size - 1f, size - 1f);
                // Same opaque disc as the shell overlay: the Windows 10 badge
                // background used by Chromium/Codex.
                using (var fill = new SolidBrush(Color.FromArgb(255, 38, 37, 45))) {
                    graphics.FillEllipse(fill, bounds);
                }
                // Chromium's Windows taskbar badge uses the regular-weight UI
                // font and shrinks the text until it fits a 10/16 box. Keep the
                // same proportions for the layered-window fallback.
                var fontSize = label.Length == 1 ? size * 0.84f : label.Length == 2 ? size * 0.60f : size * 0.46f;
                using (var font = new Font("Segoe UI", fontSize, FontStyle.Regular, GraphicsUnit.Pixel))
                using (var white = new SolidBrush(Color.White))
                using (var format = new StringFormat(StringFormat.GenericTypographic)) {
                    format.Alignment = StringAlignment.Center;
                    format.LineAlignment = StringAlignment.Center;
                    format.FormatFlags |= StringFormatFlags.NoWrap | StringFormatFlags.NoClip;
                    // GenericTypographic leaves room for descenders; pull the glyph up
                    // so single digits sit optically centred in the disc.
                    graphics.DrawString(label, font, white, new RectangleF(0, -size * 0.03f, size, size), format);
                }
            }
            return bitmap;
        }

        // The badge bitmap is cached in a persistent memory DC so a repaint is a
        // single UpdateLayeredWindow with no redraw/text layout work.
        void BuildSurface(int value, int size) {
            if (surfaceDc == IntPtr.Zero) {
                var screenDc = GetDC(IntPtr.Zero);
                surfaceDc = CreateCompatibleDC(screenDc);
                ReleaseDC(IntPtr.Zero, screenDc);
            }
            if (surfaceBitmap != IntPtr.Zero && surfaceCount == value && surfaceSize == size) return;
            using (var bitmap = DrawBadge(value, size)) {
                var next = bitmap.GetHbitmap(Color.FromArgb(0));
                var previous = SelectObject(surfaceDc, next);
                if (surfaceBitmap != IntPtr.Zero) DeleteObject(surfaceBitmap);
                else surfaceOld = previous;
                surfaceBitmap = next;
            }
            surfaceCount = value;
            surfaceSize = size;
        }

        void PaintSurface(int x, int y, int size) {
            if (surfaceBitmap == IntPtr.Zero) return;
            var screenDc = GetDC(IntPtr.Zero);
            try {
                var destination = new NativePoint(x, y);
                var bitmapSize = new NativeSize(size, size);
                var source = new NativePoint(0, 0);
                var blend = new BlendFunction { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
                if (!UpdateLayeredWindow(form.Handle, screenDc, ref destination, ref bitmapSize,
                    surfaceDc, ref source, 0, ref blend, UlwAlpha))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "UpdateLayeredWindow failed");
            } finally {
                ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        void ApplyBitmap(int value, int size, int x, int y) {
            BuildSurface(value, size);
            PaintSurface(x, y, size);
        }

        void EnsureForm() {
            if (form != null) return;
            // The worker thread blocks on stdin, so the form needs its own STA
            // thread running a message pump or WM_PAINT is never dispatched.
            uiThread = new Thread(delegate() {
                EnablePerMonitorDpi();
                form = new BadgeForm();
                form.Repaint = delegate() { RepaintBadge(); };
                form.CreateControl();
                var handle = form.Handle;
                ShowWindow(handle, SwHide);
                uiReady.Set();
                Application.Run(form);
            });
            uiThread.SetApartmentState(ApartmentState.STA);
            uiThread.IsBackground = true;
            uiThread.Name = "taskbar-badge-ui";
            uiThread.Start();
            if (!uiReady.Wait(5000)) throw new InvalidOperationException("badge UI thread did not start");
        }

        // Runs window work on the form's own STA thread. Called from the worker,
        // the keeper and WM_PAINT, so it must never block when already on it.
        void OnUi(Action action, bool wait) {
            if (form == null || !form.IsHandleCreated) return;
            if (!form.InvokeRequired) { action(); return; }
            if (wait) form.Invoke(action);
            else form.BeginInvoke(action);
        }

        // Re-applies the current bitmap without moving or re-showing the window.
        void RepaintBadge() {
            if (!shown || form == null || !form.IsHandleCreated || count <= 0) return;
            try {
                ApplyBitmap(count, badgeSize, badgeX, badgeY);
            } catch { }
        }

        void ShowBadge(int value, int x, int y, int size) {
            EnsureForm();
            badgeSize = size;
            badgeX = x;
            badgeY = y;
            shown = true;
            count = value;
            OnUi(delegate() {
                ApplyBitmap(value, size, x, y);
                ShowWindow(form.Handle, SwShowNoActivate);
                SetWindowPos(form.Handle, HwndTopmost, x, y, size, size, SwpNoActivate | SwpShowWindow);
            }, true);
        }

        void HideBadge() {
            if (form != null && form.IsHandleCreated) {
                OnUi(delegate() { ShowWindow(form.Handle, SwHide); }, true);
            }
            shown = false;
            count = 0;
        }

        public Snapshot Update(int requestedCount) {
            if (disposed) throw new ObjectDisposedException("Controller");
            ResolveOwner();
            if (requestedCount > MaxCount) requestedCount = MaxCount;
            if (requestedCount > 0) {
                int x, y, score, size;
                iconFound = FindIcon(out x, out y, out score, out size);
                anchorScore = score;
                if (iconFound) {
                    int left, top, badge;
                    ComputePlacement(x, y, size, out left, out top, out badge);
                    ShowBadge(requestedCount, left, top, badge);
                } else {
                    HideBadge();
                }
            } else if (requestedCount == 0) {
                HideBadge();
                iconFound = false;
            }
            // requestedCount < 0 is a status-only probe: report the current
            // state without changing what is on screen.

            NativeRect visibleTaskbar;
            taskbarVisible = GetTaskbarRect(out visibleTaskbar);

            var foregroundWindow = GetAncestor(GetForegroundWindow(), RootOwner);
            uint foregroundPid;
            GetWindowThreadProcessId(foregroundWindow, out foregroundPid);
            var formVisible = false;
            var cloaked = false;
            var formLeft = 0;
            var formTop = 0;
            var formWidth = 0;
            var formHeight = 0;
            if (form != null && form.IsHandleCreated) {
                formVisible = IsWindowVisible(form.Handle);
                int cloakedValue;
                if (DwmGetWindowAttribute(form.Handle, 14, out cloakedValue, sizeof(int)) == 0) cloaked = cloakedValue != 0;
                NativeRect formRect;
                if (GetWindowRect(form.Handle, out formRect)) {
                    formLeft = formRect.Left;
                    formTop = formRect.Top;
                    formWidth = formRect.Right - formRect.Left;
                    formHeight = formRect.Bottom - formRect.Top;
                }
            }
            return new Snapshot {
                Count = count,
                Windows = CountMainWindows(ownerPid),
                VerifiedWindows = count > 0 && shown ? 1 : 0,
                Foreground = ownerPid > 0 && (int)foregroundPid == ownerPid,
                OwnerPid = ownerPid,
                IconFound = iconFound,
                TaskbarVisible = taskbarVisible,
                AnchorX = badgeX,
                AnchorY = badgeY,
                AnchorScore = anchorScore,
                BadgeSize = badgeSize,
                FormVisible = formVisible,
                Cloaked = cloaked,
                FormLeft = formLeft,
                FormTop = formTop,
                FormWidth = formWidth,
                FormHeight = formHeight,
                FormHandle = form != null && form.IsHandleCreated ? form.Handle.ToInt64() : 0,
                LocateCount = locateCount,
                KeeperTicks = keeperTicks,
                KeeperError = keeperError,
                Dragging = IsTaskbarDrag(),
            };
        }

        public void Dispose() {
            if (disposed) return;
            disposed = true;
            keepKeeper = false;
            try {
                HideBadge();
                if (keeper != null) keeper.Join(1500);
                if (form != null) {
                    var closing = form;
                    form = null;
                    if (closing.IsHandleCreated) {
                        closing.Invoke(new Action(delegate() { closing.Close(); }));
                    }
                    closing.Dispose();
                    uiThread = null;
                }
                if (ownerIcon != null) {
                    ownerIcon.Dispose();
                    ownerIcon = null;
                }
                if (surfaceDc != IntPtr.Zero) {
                    if (surfaceBitmap != IntPtr.Zero) {
                        SelectObject(surfaceDc, surfaceOld);
                        DeleteObject(surfaceBitmap);
                        surfaceBitmap = IntPtr.Zero;
                    }
                    DeleteDC(surfaceDc);
                    surfaceDc = IntPtr.Zero;
                }
            } catch { }
        }
    }
}