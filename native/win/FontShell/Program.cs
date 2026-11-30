using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    private const string MutexName = "FontManage.Workspace.SingleInstance";
    private static readonly string DataDir = Environment.GetEnvironmentVariable("FONT_MANAGE_DATA") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Font Manage");
    private static readonly string StateFile = Path.Combine(DataDir, "window-win.json");
    private static Mutex _mutex;

    [STAThread]
    private static int Main(string[] args)
    {
        _mutex = new Mutex(true, MutexName, out bool createdNew);
        if (!createdNew) return 0; // existing instance owns the workspace
        if (args.Length == 0 || !Uri.TryCreate(args[0], UriKind.Absolute, out var url) ||
            url.Scheme != "http" || url.Host != "127.0.0.1" || !string.IsNullOrEmpty(url.UserInfo))
        {
            MessageBox.Show("Usage: font-workspace <workspace-url>", "Font Manage", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 2;
        }
        ApplicationConfiguration.Initialize();
        var form = new Form
        {
            Text = "Font Manage",
            Width = 560,
            Height = 840,
            MinimumSize = new Size(400, 540),
            StartPosition = FormStartPosition.CenterScreen
        };
        var webView = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(webView);

        RestorePlacement(form);

        bool allowClose = false, closeRequested = false;
        int exitCode = 0;
        var closeReady = new TaskCompletionSource<bool>();
        webView.WebMessageReceived += (_, e) =>
        {
            if (e.TryGetWebMessageAsString() != "close-ready") return;
            closeReady.TrySetResult(true);
            allowClose = true;
            form.Close();
        };
        form.FormClosing += async (_, e) =>
        {
            if (allowClose || webView.CoreWebView2 == null)
            {
                SavePlacement(form);
                return;
            }
            e.Cancel = true;
            if (closeRequested) return;
            closeRequested = true;
            try
            {
                var handled = await webView.CoreWebView2.ExecuteScriptAsync(
                    "typeof window.fontManageClose === 'function' ? (window.fontManageClose(), true) : false");
                if (handled == "false")
                {
                    allowClose = true;
                    form.Close();
                    return;
                }
                await Task.WhenAny(closeReady.Task, Task.Delay(2000));
            }
            catch
            {
                allowClose = true;
                form.Close();
            }
            finally { closeRequested = false; }
        };

        form.Load += async (_, _) =>
        {
            try
            {
                Console.Error.WriteLine("WebView2 Runtime " + CoreWebView2Environment.GetAvailableBrowserVersionString());
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(DataDir, "webview2"));
                await webView.EnsureCoreWebView2Async(env);
                Console.Error.WriteLine("WebView2 initialized " + env.BrowserVersionString);
                await webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                    "window.webkit = { messageHandlers: { close: { postMessage: function(){ window.chrome.webview.postMessage('close-ready'); } } } };");
                webView.CoreWebView2.Navigate(url.ToString());
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.ToString());
                MessageBox.Show("Font Manage requires Microsoft Edge WebView2 Runtime.\n" +
                    "请安装 Microsoft Edge WebView2 Runtime，然后重新打开 Font Manage。\n\n" +
                    error.Message, "Font Manage", MessageBoxButtons.OK, MessageBoxIcon.Error);
                exitCode = 2;
                allowClose = true;
                form.Close();
            }
        };

        Application.Run(form);
        _mutex.ReleaseMutex();
        return exitCode;
    }

    private static void RestorePlacement(Form form)
    {
        try
        {
            if (!File.Exists(StateFile)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(StateFile));
            var r = doc.RootElement;
            int x = r.GetProperty("x").GetInt32(), y = r.GetProperty("y").GetInt32();
            int w = r.GetProperty("width").GetInt32(), h = r.GetProperty("height").GetInt32();
            if (w >= 400 && h >= 540 && Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(new Rectangle(x, y, 40, 40))))
            {
                form.StartPosition = FormStartPosition.Manual;
                form.Bounds = new Rectangle(x, y, w, h);
            }
        }
        catch { /* default placement */ }
    }

    private static void SavePlacement(Form form)
    {
        try
        {
            Directory.CreateDirectory(DataDir);
            var bounds = form.WindowState == FormWindowState.Normal ? form.Bounds : form.RestoreBounds;
            File.WriteAllText(StateFile, JsonSerializer.Serialize(new { x = bounds.X, y = bounds.Y, width = bounds.Width, height = bounds.Height }));
        }
        catch { /* best effort */ }
    }
}
