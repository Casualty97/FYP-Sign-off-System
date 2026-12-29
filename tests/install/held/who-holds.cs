using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Which programs have something open in a folder. Two ways: the list that Windows keeps for each file and folder, and the
// Restart Manager, which only takes files.
public static class WhoHolds
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint how, uint flags, IntPtr template);
    [StructLayout(LayoutKind.Sequential)]
    struct IoStatus { public IntPtr Status; public IntPtr Information; }
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationFile(SafeFileHandle file, out IoStatus io, IntPtr buffer, int length, int what);

    public static int Asked, Refused;
    public static bool Whole;
    public static string LastError = "";

    public static int[] Of(string path)
    {
        Asked++;
        using (SafeFileHandle file = CreateFileW(path, 0x80, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero))
        {
            if (file.IsInvalid) { Refused++; LastError = "open " + Marshal.GetLastWin32Error() + " " + path; return new int[0]; }
            IntPtr buffer = Marshal.AllocHGlobal(4096);
            try
            {
                IoStatus io;
                int status = NtQueryInformationFile(file, out io, buffer, 4096, 47);
                if (status != 0) { Refused++; LastError = "0x" + status.ToString("X8") + " " + path; return new int[0]; }
                int count = Marshal.ReadInt32(buffer);
                int[] pids = new int[count];
                for (int i = 0; i < count; i++) pids[i] = (int)Marshal.ReadIntPtr(buffer, IntPtr.Size + i * IntPtr.Size).ToInt64();
                return pids;
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
    }

    // Quick: is it open anywhere? An opening for itself alone (no share) that asks for no contents is refused then
    static bool IsHeld(string path)
    {
        Asked++;
        using (SafeFileHandle file = CreateFileW(path, 0x10000, 0, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero))
        {
            if (!file.IsInvalid) return false;
            int error = Marshal.GetLastWin32Error();
            if (error == 32) return true;
            if (error != 2 && error != 3) { Refused++; LastError = "open " + error + " " + path; }
            return false;
        }
    }
    // the same answer as In, but only what the quick look finds is asked about
    public static string[] Quick(string folder)
    {
        Asked = 0; Refused = 0; LastError = ""; Whole = true;
        List<string> held = new List<string>();
        Stack<string> todo = new Stack<string>();
        todo.Push(folder);
        while (todo.Count > 0)
        {
            string dir = todo.Pop();
            if (IsHeld(dir)) held.Add(dir);
            try
            {
                foreach (string file in Directory.GetFiles(dir)) if (IsHeld(file)) held.Add(file);
                foreach (string sub in Directory.GetDirectories(dir)) todo.Push(sub);
            }
            catch (Exception e) { Refused++; LastError = e.GetType().Name + " " + dir; }
        }
        List<string> found = new List<string>();
        foreach (string path in held)
        {
            int[] pids = Of(path);
            if (pids.Length == 0) found.Add("0|" + path);
            foreach (int pid in pids) found.Add(pid + "|" + path);
        }
        return found.ToArray();
    }

    // "process id|path" of everything that is open in the folder
    public static string[] In(string folder, int maxMs)
    {
        Asked = 0; Refused = 0; LastError = ""; Whole = false;
        Stopwatch clock = Stopwatch.StartNew();
        List<string> found = new List<string>();
        Stack<string> todo = new Stack<string>();
        todo.Push(folder);
        while (todo.Count > 0)
        {
            string dir = todo.Pop();
            foreach (int pid in Of(dir)) found.Add(pid + "|" + dir);
            if (clock.ElapsedMilliseconds > maxMs) return found.ToArray();
            try
            {
                foreach (string file in Directory.GetFiles(dir)) foreach (int pid in Of(file)) found.Add(pid + "|" + file);
                foreach (string sub in Directory.GetDirectories(dir)) todo.Push(sub);
            }
            catch (Exception e) { Refused++; LastError = e.GetType().Name + " " + dir; }
        }
        Whole = true;
        return found.ToArray();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct UniqueProcess { public int Id; public System.Runtime.InteropServices.ComTypes.FILETIME Started; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ProcessInfo
    {
        public UniqueProcess Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string App;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
        public int Type; public uint Status; public uint Session;
        [MarshalAs(UnmanagedType.Bool)] public bool CanRestart;
    }
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint session, int flags, string key);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, uint files, string[] names, uint apps, IntPtr app, uint services, string[] service);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] list, ref uint reasons);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint session);

    public static string[] ByRestartManager(string[] files)
    {
        uint session;
        int error = RmStartSession(out session, 0, Guid.NewGuid().ToString("N"));
        if (error != 0) return new[] { "error start " + error };
        try
        {
            error = RmRegisterResources(session, (uint)files.Length, files, 0, IntPtr.Zero, 0, null);
            if (error != 0) return new[] { "error register " + error };
            uint needed, count = 64, reasons = 0;
            ProcessInfo[] list = new ProcessInfo[64];
            error = RmGetList(session, out needed, ref count, list, ref reasons);
            if (error != 0) return new[] { "error list " + error };
            List<string> found = new List<string>();
            for (int i = 0; i < count; i++) found.Add(list[i].Process.Id + "|" + list[i].App + "|" + list[i].Service);
            return found.ToArray();
        }
        finally { RmEndSession(session); }
    }
}
