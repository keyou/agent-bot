using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

sealed class SetupError : Exception
{
    public readonly string Title;
    public SetupError(string title, string detail) : base(detail) { Title = title; }
}

sealed class Installer
{
    public readonly string Package, Id, Name, Version, InitialPath, Previous;
    readonly string key;
    readonly long unpacked, archive;
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const long MiB = 1024 * 1024;
#if COMPLETE
    const bool Complete = true;
#else
    const bool Complete = false;
#endif

    public Installer(string[] args)
    {
        Package = args[0];
        key = @"HKEY_CURRENT_USER\Software\" + args[1];
        Id = args[2];
        Name = args[3];
        Version = args[4];
        unpacked = long.Parse(args[5]) * 1024;
        archive = new FileInfo(Package).Length;
        string location = RegisteredPath();
        Previous = string.IsNullOrEmpty(location) ? "" : (string)Registry.GetValue(
            @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\" + args[1], "DisplayVersion", "");
        InitialPath = string.IsNullOrEmpty(location) ? args[6] : location;
    }

    string RegisteredPath() { return (string)Registry.GetValue(key, "InstallLocation", ""); }
    string App(string folder) { return Path.Combine(folder, Name + ".exe"); }
    static string Quoted(string path) { return "\"" + path + "\""; }
    static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }

    public object State()
    {
        var home = Environment.GetEnvironmentVariable("AGENT_BOT_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".agent-bot");
        string config = Environment.GetEnvironmentVariable("AGENT_BOT_CONFIG") ?? Path.Combine(home, "config.yaml");
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        return new {
            type = "ready", version = Version, previous = Previous, path = InitialPath, complete = Complete,
            profile = File.Exists(config), shortcut = string.IsNullOrEmpty(Previous) || File.Exists(Path.Combine(desktop, Name + ".lnk")),
            login = Same(Registry.GetValue(@"HKEY_CURRENT_USER\" + RunKey, Id, null) as string, Quoted(App(InitialPath)))
        };
    }

    // NSIS uninstallation owns the whole target directory. Never let a new install claim an existing tree.
    public string Validate(string input)
    {
        var path = (input ?? "").Trim().TrimEnd('\\');
        if (path.Length > 220 || !Regex.IsMatch(path, @"^[A-Za-z]:\\[^\\]") ||
            path.Substring(3).Split('\\').Any(part => part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") ||
                part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || part.Contains("'") ||
                Regex.IsMatch(part, @"^(con|aux|nul|prn|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase)))
            throw new SetupError("安装位置无效", @"请选择本机磁盘上的文件夹，例如 D:\Apps\AgentBot Workspace。");
        path = Path.GetFullPath(path);
        var drive = new DriveInfo(path.Substring(0, 3));
        if (!drive.IsReady || drive.DriveType != DriveType.Fixed)
            throw new SetupError("无法使用此磁盘", "请选择可写的本机磁盘。");
        string current = RegisteredPath();
        bool installed = !string.IsNullOrEmpty(current);
        if (installed && !Same(current, path))
            throw new SetupError("安装位置已变更", "请重新打开安装包，升级当前设备上的 Workspace。");
        for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent)
            if ((dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0) || File.Exists(dir.FullName))
                throw new SetupError("安装位置无效", "请使用普通文件夹，避开文件、快捷方式和目录链接。");
        if (Directory.Exists(path) && Directory.EnumerateFileSystemEntries(path).Any() &&
            !(installed && File.Exists(App(path)) && File.Exists(Path.Combine(path, "Uninstall " + Name + ".exe"))))
            throw new SetupError("安装目录不为空", "请选择空文件夹，以免覆盖已有文件。");
        long scratch = unpacked + archive + 32 * MiB;
        var temp = new DriveInfo(Path.GetPathRoot(Path.GetTempPath()));
        long required = unpacked + 32 * MiB + (Same(temp.Name, drive.Name) ? scratch : 0);
        if (drive.AvailableFreeSpace < required || temp.AvailableFreeSpace < scratch)
            throw new SetupError("磁盘空间不足", "安装目录需约 " + Size(unpacked) + "，临时目录另需 " + Size(scratch) + "。请清理磁盘后重试。");
        return path;
    }

    static string Size(long n) { return Math.Ceiling(n / (double)MiB).ToString("N0") + " MB"; }

    public string SpaceHint(string input)
    {
        var drive = new DriveInfo(Path.GetPathRoot(Validate(input)));
        return "约需 " + Size(unpacked) + " · 可用 " + Size(drive.AvailableFreeSpace);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Counters { public ulong reads, writes, other, bytesRead, bytesWritten, extra; }

    [DllImport("kernel32.dll")]
    static extern bool GetProcessIoCounters(IntPtr process, out Counters counters);

    public string Install(string input, bool shortcut, bool login, Action<int,string> progress)
    {
        string target = Validate(input);
        foreach (var p in Process.GetProcessesByName(Name))
        using (p)
        {
            if (!p.HasExited)
                throw new SetupError("请先退出 Workspace", "请从托盘菜单退出 Workspace 后重试。本机服务和运行中的任务可以继续。");
        }
        Directory.CreateDirectory(target);
        using (File.Create(Path.Combine(target, Path.GetRandomFileName()), 1, FileOptions.DeleteOnClose)) {}
        var start = new ProcessStartInfo(Package) {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(Package),
            // /D must be the final, unquoted argument. No command shell is involved.
            Arguments = "/S /currentuser " + (shortcut ? "" : "--no-desktop-shortcut ") + "/D=" + target
        };
        var token = @"Local\WorkspaceSetup-" + Guid.NewGuid().ToString("N");
        start.EnvironmentVariables["AGENTBOT_SETUP_EVENT"] = token;
        progress(5, "正在准备安装文件");
        using (var finished = new EventWaitHandle(false, EventResetMode.ManualReset, token))
        using (var process = Process.Start(start))
        {
            // NSIS writes the archive, expands it in TEMP, then copies the tree to the selected drive.
            int last = 5;
            while (!process.WaitForExit(180))
            {
                Counters io;
                if (!GetProcessIoCounters(process.Handle, out io)) continue;
                long written = (long)io.bytesWritten;
                int percent = (int)Math.Min(94, 5 + 89 * written / (2 * unpacked + archive));
                if (percent <= last) continue;
                last = percent;
                progress(percent, written <= archive + unpacked ? "正在解压应用文件" : "正在安装 Workspace");
            }
            if (process.ExitCode != 0 || !finished.WaitOne(0) || !Same(RegisteredPath(), target) ||
                !File.Exists(App(target)) || !File.Exists(Path.Combine(target, "resources", "app.asar")) ||
                !File.Exists(Path.Combine(target, "Uninstall " + Name + ".exe")))
                throw new SetupError("安装未完成", "请检查目录权限、磁盘空间和文件占用后重试。安装返回码 " + process.ExitCode + "。");
        }
        progress(98, "正在应用启动设置");
        try
        {
            using (var run = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                string command = Quoted(App(target));
                if (login) run.SetValue(Id, command);
                else if (Same(run.GetValue(Id) as string, command)) run.DeleteValue(Id);
            }
        }
        catch (UnauthorizedAccessException) { return "已安装。请在 Workspace 菜单中设置登录时启动。"; }
        catch (IOException) { return "已安装。请在 Workspace 菜单中设置登录时启动。"; }
        return "";
    }

    public void Launch()
    {
        var folder = RegisteredPath();
        Process.Start(new ProcessStartInfo(App(folder)) { WorkingDirectory = folder, UseShellExecute = false });
    }
}
