using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Forms = System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

sealed class SetupWindow : Window, Forms.IWin32Window
{
    const int NoRuntime = 50;
    const int DesignWidth = 928, DesignHeight = 536;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 4096 };
    readonly WebView2CompositionControl browser = new WebView2CompositionControl {
        AllowExternalDrop = false, DefaultBackgroundColor = System.Drawing.Color.Transparent
    };
    readonly Installer setup;
    readonly DispatcherTimer deadline = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
    bool ready, busy, installed, closed, broken;
    int result = NoRuntime;
    public IntPtr Handle { get { return new WindowInteropHelper(this).Handle; } }

    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp);

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 7) return 1;
        bool first;
        using (var mutex = new Mutex(true, @"Local\AgentBot-Setup-" + args[1], out first))
        {
            if (!first)
            {
                MessageBox.Show("安装程序已经打开。", "AgentBot Workspace");
                return 1;
            }
            try
            {
                var application = new Application();
                var window = new SetupWindow(new Installer(args));
                application.Run(window);
                return window.result;
            }
            catch (Exception) { return NoRuntime; }
        }
    }

    SetupWindow(Installer installer)
    {
        setup = installer;
        Title = setup.Name + " 安装程序";
        using (var icon = System.Drawing.Icon.ExtractAssociatedIcon(Forms.Application.ExecutablePath))
            Icon = Imaging.CreateBitmapSourceFromHIcon(icon.Handle, Int32Rect.Empty, System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions());

        // Keep per-pixel alpha from the page all the way to the desktop compositor.
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.CanMinimize;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Width = DesignWidth;
        Height = DesignHeight;
        Opacity = 0;
        Content = browser;
        Loaded += Initialize;
        DpiChanged += (sender, e) => Dispatcher.BeginInvoke(new Action(LayoutWindow));
        deadline.Tick += (sender, e) => { if (!ready) Close(); };
        Closing += (sender, e) => { if (busy) e.Cancel = true; };
        Closed += (sender, e) => { closed = true; deadline.Stop(); browser.Dispose(); };
    }

    void LayoutWindow()
    {
        if (closed) return;
        double dpi = VisualTreeHelper.GetDpi(this).DpiScaleX;
        var area = Forms.Screen.FromHandle(Handle).WorkingArea;
        var scale = Math.Min(1.0, Math.Min((area.Width - 16) / (dpi * DesignWidth), (area.Height - 16) / (dpi * DesignHeight)));
        Width = DesignWidth * scale;
        Height = DesignHeight * scale;
        if (!ready)
        {
            Left = (area.Left + area.Width / 2.0) / dpi - Width / 2;
            Top = (area.Top + area.Height / 2.0) / dpi - Height / 2;
        }
        if (browser.CoreWebView2 != null) browser.ZoomFactor = scale;
    }

    async void Initialize(object source, RoutedEventArgs args)
    {
        Loaded -= Initialize;
        deadline.Start();
        try
        {
            var profile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "view");
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            if (closed) return;
            await browser.EnsureCoreWebView2Async(env);
            if (closed) return;
            LayoutWindow();
            var view = browser.CoreWebView2;
            view.Settings.AreDefaultContextMenusEnabled = false;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.AreBrowserAcceleratorKeysEnabled = false;
            view.Settings.AreHostObjectsAllowed = false;
            view.Settings.IsZoomControlEnabled = false;
            view.Settings.IsStatusBarEnabled = false;
            // NavigateToString starts a data: navigation, then exposes the page as about:blank.
            bool initialNavigation = true;
            view.NavigationStarting += (sender, e) => {
                e.Cancel = !initialNavigation;
                initialNavigation = false;
            };
            view.NewWindowRequested += (sender, e) => { e.Handled = true; };
            view.WebMessageReceived += MessageReceived;
            view.ProcessFailed += (sender, e) => {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                    e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                {
                    if (!busy) Close();
                    else broken = true;
                }
            };
            using (var input = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("setup.html")))
                view.NavigateToString(input.ReadToEnd());
        }
        catch (Exception) { if (!closed) Close(); }
    }

    void Send(object data)
    {
        if (broken || closed) return;
        browser.CoreWebView2.PostWebMessageAsJson(json.Serialize(data));
    }

    sealed class Request
    {
        public string action { get; set; }
        public string path { get; set; }
        public bool shortcut { get; set; }
        public bool login { get; set; }
    }

    void MessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (e.Source != "about:blank") return;
        Request request;
        try { request = json.Deserialize<Request>(e.WebMessageAsJson); }
        catch (ArgumentException) { return; }
        if (request == null) return;
        if (!ready)
        {
            if (request.action != "ready") return;
            Send(setup.State());
            ready = true;
            deadline.Stop();
            result = 1;
            Opacity = 1;
            Activate();
            return;
        }
        if (request.action == "minimize") { WindowState = WindowState.Minimized; return; }
        if (request.action == "drag")
        {
            Dispatcher.BeginInvoke(new Action(() => { ReleaseCapture(); SendMessage(Handle, 0xA1, (IntPtr)2, IntPtr.Zero); }));
            return;
        }
        if (busy) return;
        switch (request.action)
        {
            case "close": Dispatcher.BeginInvoke(new Action(Close)); break;
            case "launch":
                if (!installed) return;
                try { setup.Launch(); Dispatcher.BeginInvoke(new Action(Close)); }
                catch (Exception) { Send(new { type = "complete", warning = "无法打开 Workspace，请从开始菜单启动。" }); }
                break;
            case "browse":
                if (!installed) Dispatcher.BeginInvoke(new Action(() => Browse(request.path)));
                break;
            case "check":
                if (!installed) Check(request.path);
                break;
            case "install":
                if (!installed) Install(request);
                break;
        }
    }

    void Browse(string path)
    {
        using (var picker = new Forms.FolderBrowserDialog { Description = "选择 Workspace 安装位置", SelectedPath = path })
        {
            if (picker.ShowDialog(this) != Forms.DialogResult.OK) return;
            var folder = picker.SelectedPath;
            if (!string.Equals(Path.GetFileName(folder), setup.Name, StringComparison.OrdinalIgnoreCase))
                folder = Path.Combine(folder, setup.Name);
            Send(new { type = "folder", path = folder });
        }
    }

    void Check(string path)
    {
        string hint;
        bool valid = false;
        try { hint = setup.SpaceHint(path); valid = true; }
        catch (SetupError error) { hint = error.Title; }
        catch (Exception) { hint = "无法访问此目录，请更改安装位置。"; }
        Send(new { type = "check", path, valid, hint });
    }

    async void Install(Request request)
    {
        busy = true;
        try
        {
            var warning = await Task.Run(() => setup.Install(request.path, request.shortcut, request.login,
                (percent, phase) => Dispatcher.BeginInvoke(new Action(() => Send(new { type = "progress", percent, phase })))));
            installed = true;
            result = 0;
            Send(new { type = "complete", warning });
        }
        catch (SetupError error) { Send(new { type = "error", title = error.Title, detail = error.Message }); }
        catch (Exception error)
        {
            Send(new { type = "error", title = "无法完成安装", detail = error is UnauthorizedAccessException
                ? "无法写入此位置，请选择可写入的文件夹。" : "请检查文件夹、磁盘空间和安装包后重试。错误码 " + error.HResult });
        }
        finally
        {
            busy = false;
            if (broken) Close();
        }
    }
}
