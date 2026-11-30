# Font Manage 1.1.2 for Windows x64

[Download 1.1.2 / 下载 1.1.2](https://github.com/luoboruodai/font-manage-affinity/releases/tag/v1.1.2) · [English](README.md) · [简体中文](README.zh-CN.md)

Preview local font families in the same compact panel as macOS, apply a face to selected Affinity text and recover editable text from existing single-line outlines. Windows uses WPF for previews and WebView2 for the desktop window. Reverse checks the curves against installed glyphs and verifies the line layout before placing text. Text outlined with Font Manage can also be restored from the saved original.

Windows 版可预览本机字款、应用当前选中的字体，并将已有单行文字轮廓恢复成可编辑文字。预览使用 WPF，桌面窗口使用 WebView2。「逆向」会用本机字款核对轮廓和整行排版。由 Font Manage 转曲的文字也可以直接取回原稿。

The Windows CI checks exercise outline recovery, the installer and the native window. Live editing in Affinity for Windows remains unverified. Windows CI 覆盖轮廓逆向、安装器与原生窗口。Windows 版 Affinity 内编辑文字的路径仍待实机确认。

[Windows installation guide / Windows 安装指南](scripts/windows-install-guide.md)
