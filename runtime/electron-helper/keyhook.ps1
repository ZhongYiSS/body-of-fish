# keyhook.ps1 - global Alt+G down/up via WH_KEYBOARD_LL.
# The helper copies this file out of app.asar to a temp dir before spawning
# powershell.exe, because PowerShell cannot read a path inside app.asar.
# Prints "ready" then "down"/"up" for Alt+G; never swallows the key.
$ErrorActionPreference = 'Stop'

$src = @"
using System;
using System.Runtime.InteropServices;

public static class GKeyHook
{
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;
    private const int VK_G = 0x47;
    private const int VK_MENU = 0x12;
    private const int VK_LMENU = 0xA4;
    private const int VK_RMENU = 0xA5;
    private const int LLKHF_ALTDOWN = 0x20;

    private static IntPtr hookId = IntPtr.Zero;
    private static LowLevelKeyboardProc proc = HookCallback;
    private static bool gDown = false;
    private static bool gPhysDown = false;
    private static bool altDown = false;

    public static void Run()
    {
        hookId = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
        if (hookId == IntPtr.Zero)
        {
            Console.Error.WriteLine("hook-failed " + Marshal.GetLastWin32Error());
            return;
        }
        Console.Out.WriteLine("ready");
        Console.Out.Flush();
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
        }
        UnhookWindowsHookEx(hookId);
    }

    private static void EmitDown()
    {
        if (gDown) return;
        gDown = true;
        Console.Out.WriteLine("down");
        Console.Out.Flush();
    }

    private static void EmitUp()
    {
        if (!gDown) return;
        gDown = false;
        Console.Out.WriteLine("up");
        Console.Out.Flush();
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int msg = wParam.ToInt32();
            bool isDown = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            bool isUp = msg == WM_KEYUP || msg == WM_SYSKEYUP;
            bool isAlt = info.vkCode == VK_MENU || info.vkCode == VK_LMENU || info.vkCode == VK_RMENU;
            if (isAlt)
            {
                if (isDown)
                {
                    altDown = true;
                    // G may arrive just before Alt; emit now if G already held.
                    if (gPhysDown) EmitDown();
                }
                else if (isUp)
                {
                    altDown = false;
                    // Releasing Alt ends the combo even if G is still held.
                    EmitUp();
                }
            }
            else if (info.vkCode == VK_G)
            {
                if (isDown)
                {
                    gPhysDown = true;
                    if ((info.flags & LLKHF_ALTDOWN) != 0) altDown = true;
                    if (altDown) EmitDown();
                }
                else if (isUp)
                {
                    gPhysDown = false;
                    EmitUp();
                }
            }
        }
        return CallNextHookEx(hookId, nCode, wParam, lParam);
    }

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int x;
        public int y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
        public uint lPrivate;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll")]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);
}
"@

try {
  Add-Type -TypeDefinition $src -Language CSharp
  [GKeyHook]::Run()
} catch {
  [Console]::Error.WriteLine("fatal: " + $_.Exception.Message)
  exit 1
}
