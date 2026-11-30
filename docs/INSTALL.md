# Font Manage 1.1.2 · Installation / 安装

## English

1. Quit any running copy of Font Manage. Install Node.js LTS, confirm `node --version` works, then extract the entire ZIP.
2. **macOS 14+ (Apple silicon or Intel)** — run `install-macos.command` or copy `Font Manage.app` to Applications. The bundle uses an ad-hoc signature and has no Apple notarization.
3. **Windows 10/11 x64** — install Microsoft Edge WebView2 Runtime if needed, then run `install-windows.bat`. Open the desktop shortcut. The included native programs contain the .NET runtime. The installer is unsigned.
4. Open Affinity 3, enable its local MCP scripting interface, then select a text layer. Use **应用字体** to apply the chosen face, **转曲** to outline while saving the original, and **逆向** to recover it. For a line of curves without a saved original, install the original font, select the complete line and choose **逆向**. Both platforms can match its glyphs and spacing. Review the candidates if more than one fits.
5. Export favorites and groups in Settings before a reinstall if you need a backup. To uninstall, close the panel and remove the app or its Windows installation folder `%LOCALAPPDATA%\Font Manage` and the desktop shortcut. Settings are in `~/Library/Application Support/Font Manage` or `%APPDATA%\Font Manage`.

## 简体中文

1. 关闭已打开的 Font Manage，安装 Node.js LTS，确认可以运行 `node --version`，完整解压下载的 ZIP。
2. **macOS 14 或更新版本（Apple 芯片和 Intel）** — 双击 `install-macos.command`，也可以将 `Font Manage.app` 拖入「应用程序」。安装包采用临时签名，未经 Apple 公证。
3. **Windows 10/11 x64** — 如有需要请先安装 Microsoft Edge WebView2 Runtime，再双击 `install-windows.bat`。从桌面快捷方式打开。原生程序已包含 .NET 运行时，安装器未签名。
4. 打开 Affinity 3，启用本机 MCP 脚本接口，选中文字层。**应用字体** 更换字款，**转曲** 保存原稿并生成曲线，选中曲线点 **逆向** 可取回文字。如果只有曲线，请先安装原字体，再选中一整行文字轮廓，点 **逆向**。两个平台都会核对字形和间距；出现多个候选时，请选择与原稿一致的一项。
5. 重装前可在设置中导出收藏和分组。卸载时关闭面板，移除应用或 Windows 安装目录 `%LOCALAPPDATA%\Font Manage`，再删除快捷方式。个人设置位于 `~/Library/Application Support/Font Manage` 或 `%APPDATA%\Font Manage`。

[Version 1.1.2 / 本版发布页](https://github.com/luoboruodai/font-manage-affinity/releases/tag/v1.1.2) · [Online support / 在线反馈](https://github.com/luoboruodai/font-manage-affinity/issues)
