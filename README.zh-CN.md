# Font Manage 字体管家

[English](README.md) · 简体中文 · [1.1.2 发布页](https://github.com/luoboruodai/font-manage-affinity/releases/tag/v1.1.2)

[![Windows build](https://github.com/luoboruodai/font-manage-affinity/actions/workflows/windows.yml/badge.svg?branch=main)](https://github.com/luoboruodai/font-manage-affinity/actions/workflows/windows.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-3b7089)](LICENSE)

在一块面板里用自己的文案预览本机字体，把选中的字款应用到 Affinity 文字层。需要交付曲线时，可以把可编辑原稿随曲线一起保存。

**[下载 macOS 版](https://github.com/luoboruodai/font-manage-affinity/releases/download/v1.1.2/Font-Manage-1.1.2-macos.zip)** · **[下载 Windows x64 版](https://github.com/luoboruodai/font-manage-affinity/releases/download/v1.1.2/Font-Manage-1.1.2-windows-x64.zip)** · [SHA-256 校验值](https://github.com/luoboruodai/font-manage-affinity/releases/download/v1.1.2/SHA256SUMS.txt)

<img src="docs/images/workspace-1.1.2.png" alt="macOS 实际面板，四个字体家族预览 North Studio；当前选择了转曲文字，可以点击逆向" width="520">

*图中使用专门创建的演示文档，蓝色「逆向」对应当前选中的曲线。*

## 从一个文字层开始

1. 打开 **Affinity 3**，启用本机 MCP 脚本接口。启动 Font Manage，在画布中选中一个可编辑文字层。
2. 在预览栏输入自己的文案，按家族、字款或 PostScript 名称搜索。展开字体卡片的字款菜单，选好后点 **应用字体**。
3. 点 **转曲**，插件会把可编辑原稿保存在结果里。需要改字时，选中这些曲线，点 **逆向** 即可取回文字层。
4. 在 Windows 和 macOS 上，都可以选中已有的单行文字轮廓，点 **逆向**。插件会用本机字款核对字形、间距和字号。如果多个拼写或字款产生相同轮廓，面板会列出候选供核对。经过改形的轮廓、缺失的字体和复杂排版可能无法确认原稿。

常用字体可以加入 **收藏** 或 **分组**。文字类型筛选按实际字符覆盖工作，点开字款详情可以查看缺字。

## 安装 1.1.2

| | macOS | Windows |
| --- | --- | --- |
| 系统 | macOS 14 或更高，Apple 芯片及 Intel | Windows 10/11，x64 |
| 依赖 | 安装 Node.js LTS，并确保桌面应用能找到 `node` | 安装 Node.js LTS 并加入 PATH，另需 Microsoft Edge WebView2 Runtime |
| 安装 | 解压 macOS 压缩包，双击 `install-macos.command`，也可以把 `Font Manage.app` 拖入「应用程序」 | 完整解压 Windows 压缩包，双击 `install-windows.bat`，通过桌面快捷方式启动 |
| 字体预览 | CoreText 原生渲染 | Windows 字体引擎（WPF） |
| 逆向范围 | 取回插件保存的原稿，也可匹配已有文字轮廓 | 取回插件保存的原稿，也可匹配已有文字轮廓 |
| 验证范围 | Apple 芯片 Mac 上通过 Affinity 3.3.1 文字往返实测，安装包也包含 Intel 架构 | Windows CI 验证轮廓匹配、安装、原生字体渲染和桌面启动。Windows 版 Affinity 内的实际文字编辑仍待实机确认。 |

升级前请关闭 Font Manage。收藏与分组保存在 macOS 的 `~/Library/Application Support/Font Manage` 或 Windows 的 `%APPDATA%\Font Manage`。需要备份时，可在设置中导出。macOS 包采用临时签名，未经公证。Windows 包未签名。安装请使用发布页 **Assets** 下对应系统的 ZIP。

## 从源码构建

macOS 安装 Node.js LTS 和命令行开发工具后运行以下命令。

```sh
npm ci
npm run build
npm run check
npm test
npm run test:ui
```

界面测试使用 Google Chrome。Windows 构建采用 .NET 8，步骤见 [Windows 工作流](.github/workflows/windows.yml)。两个平台均通过 Affinity 的本机脚本接口连接。没有打开文档时也可以浏览字体。

[版本记录](CHANGELOG.md) · [反馈问题](https://github.com/luoboruodai/font-manage-affinity/issues) · [MIT 许可证](LICENSE)
