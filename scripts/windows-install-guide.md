# Font Manage on Windows

English · [简体中文](#windows-安装)

Download `Font-Manage-1.1.2-windows-x64.zip` from the GitHub v1.1.2 Release and extract the entire ZIP. Windows 10/11 x64, Node.js LTS on PATH and Microsoft Edge WebView2 Runtime are required. The .NET runtime is included.

1. Double-click `install-windows.bat` in the extracted folder.
2. Open the `Font Manage` desktop shortcut.
3. Enable the local MCP scripting interface in Affinity, then select a text layer.
4. Choose a font in the panel and click `应用字体`. `转曲` stores the original text inside its curves, so `逆向` can recover it.

Installation uses `%LOCALAPPDATA%\Font Manage`. Preferences and collections use `%APPDATA%\Font Manage`. Keep the whole installed folder together.

The Windows font engine, local service, installer and WebView2 shell are checked on a Windows CI runner. Affinity for Windows application and recorded restoration still require testing in the actual host. To recover ordinary single-line outlines, install their original font, select the curves and click **逆向**. Windows compares the curves with local glyphs and checks their spacing and size. If the panel offers several matches, select the intended spelling and face. Windows glyph previews use WPF and can differ in complex-script shaping. Install fonts before opening the panel, then restart Font Manage after adding fonts.

If the window reports a WebView2 error, install the Evergreen Runtime from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) and reopen the app. Node.js is available from [nodejs.org](https://nodejs.org/).

# Windows 安装

从 GitHub v1.1.2 Release 下载 `Font-Manage-1.1.2-windows-x64.zip`，完整解压。需要 Windows 10/11 x64、PATH 中可用的 Node.js LTS 和 Microsoft Edge WebView2 Runtime。包内含 .NET 运行时。

1. 双击解压文件夹中的 `install-windows.bat`。
2. 打开桌面的 `Font Manage` 快捷方式。
3. 在 Affinity 中启用本机 MCP 脚本接口，并选择文字层。
4. 在面板中选字款，点击「应用字体」。「转曲」会在曲线中保存文字原稿，之后可用「逆向」取回。

安装目录是 `%LOCALAPPDATA%\Font Manage`。偏好设置和字体收藏位于 `%APPDATA%\Font Manage`。请保留完整的安装目录。

Windows 字体引擎、本地服务、安装器和 WebView2 外壳会在 Windows CI 运行器中检查。Affinity for Windows 的实际应用字体与带记录还原仍需宿主测试。对于没有保存原稿的文字，请先安装原字体，选中整行曲线，点击「逆向」。Windows 会核对本机字形、字号与间距；有多个候选时，请核对原文和字款。Windows 字体预览采用 WPF，复杂文字的连笔排版可能不同。请在打开面板前安装所需字体，新增字体后重启 Font Manage。

遇到 WebView2 错误时，请从 [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/) 安装 Evergreen Runtime 后重新打开。Node.js 可从 [nodejs.org](https://nodejs.org/) 安装。
