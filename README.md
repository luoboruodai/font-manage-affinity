# Font Manage for Affinity

English · [简体中文](README.zh-CN.md) · [Release 1.1.2](https://github.com/luoboruodai/font-manage-affinity/releases/tag/v1.1.2)

[![Windows build](https://github.com/luoboruodai/font-manage-affinity/actions/workflows/windows.yml/badge.svg?branch=main)](https://github.com/luoboruodai/font-manage-affinity/actions/workflows/windows.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-3b7089)](LICENSE)

Preview a line of your own copy in installed typefaces, apply a face to the selected Affinity text, and turn lettering into curves with an editable original attached.

**[Download for macOS](https://github.com/luoboruodai/font-manage-affinity/releases/download/v1.1.2/Font-Manage-1.1.2-macos.zip)** · **[Download for Windows x64](https://github.com/luoboruodai/font-manage-affinity/releases/download/v1.1.2/Font-Manage-1.1.2-windows-x64.zip)** · [SHA-256 checksums](https://github.com/luoboruodai/font-manage-affinity/releases/download/v1.1.2/SHA256SUMS.txt)

<img src="docs/images/workspace-1.1.2.png" alt="Font Manage showing the North Studio sample in four font families and the Reverse action for outlined text" width="520">

*The macOS panel with a sample document. The interface uses Chinese labels. The walkthrough below includes the labels on the buttons.*

## Try it on a text layer

1. Open **Affinity 3** and enable its local MCP scripting interface. Launch Font Manage and select an editable text layer on the canvas.
2. Enter your own preview text. Search by family, style or PostScript name. Pick a style from its family card and click **应用字体** (Apply Font).
3. Click **转曲** (Convert to Curves). Font Manage keeps the editable text inside the result. Select those curves and click **逆向** (Reverse) to bring the text back.
4. On macOS and Windows, select an existing line of outlined text and choose **逆向**. Font Manage checks the shapes, spacing and size against locally installed faces. If multiple spellings or faces fit the same shapes, review the candidates before applying. Modified outlines, missing fonts or complex layouts can prevent a verified match.

Keep frequently used faces in **收藏** (Favorites) or create a **分组** (Group). Script filters help find fonts that cover the writing system you need. Open a card’s details to inspect missing characters.

## Install 1.1.2

| | macOS | Windows |
| --- | --- | --- |
| System | macOS 14 or later, Apple silicon or Intel | Windows 10/11, x64 |
| Requirements | Node.js LTS on the application’s PATH | Node.js LTS on PATH and Microsoft Edge WebView2 Runtime |
| Install | Extract the macOS ZIP and run `install-macos.command`, or copy `Font Manage.app` into Applications | Extract the Windows ZIP and run `install-windows.bat`; launch from the desktop shortcut |
| Font rendering | CoreText | Windows font engine (WPF) |
| Reverse | Recorded text and matching of existing outlines | Recorded text and matching of existing outlines |
| Verification | Live Affinity 3.3.1 text round-trip on Apple silicon; Intel slice included | Windows CI checks real outline matches, installation, native font rendering and desktop startup. A live Windows Affinity editing session is still unverified. |

Close Font Manage before updating. Favorites and groups live in `~/Library/Application Support/Font Manage` on macOS and `%APPDATA%\Font Manage` on Windows. Export them from Settings for a portable backup. The macOS build is ad-hoc signed and unnotarized. The Windows package is unsigned. Use the platform ZIP under **Assets** on the release page.

## Build and check

With Node.js LTS and the macOS Command Line Tools installed, run:

```sh
npm ci
npm run build
npm run check
npm test
npm run test:ui
```

The UI suite uses Google Chrome. Windows builds use .NET 8 and the [Windows workflow](.github/workflows/windows.yml). Both desktop packages connect through Affinity’s loopback scripting endpoint. Previewing fonts works without an open document.

[Version history](CHANGELOG.md) · [Report an issue](https://github.com/luoboruodai/font-manage-affinity/issues) · [MIT license](LICENSE)
