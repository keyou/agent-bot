# AgentBot Workspace 桌面端

客户端与默认 Profile 的本机服务共用一个账号。本机服务已经登录时，打开客户端直接进入工作台，标题栏显示该账号的头像。未登录时，可在系统浏览器中登录，也可点击「跳过登录」直接在本机工作。之后点击标题栏右上角的「登录」即可。授权期间可点击「取消」或按 Esc，当前任务和草稿都会保留。登录后点击同一位置的头像可管理账号或退出登录。

新建任务时，点击输入框上方「选择项目目录」左侧的设备名，选择本机或远程设备。项目、模型、目录、权限和终端属于所选设备。已有任务的执行设备固定。使用「☰ → 窗口 → 新窗口」可保留并排视图。

退出 Workspace 时，只有终端正在执行命令才会显示确认框。按 Esc 或点击「返回工作台」可继续使用终端。空闲终端、上传、未发送的草稿和普通 Agent 任务都不会触发确认。退出后设备上的 Agent 任务继续运行。旧版服务无法提供命令状态时，客户端会直接退出。

普通任务和新任务的输入内容、附件、批注与引用会保存在本机。再次进入同一本机 Profile，或用原账号打开同一远程设备，即可继续编辑。临时任务不保留草稿。客户端不会自动重发消息或续传附件。启用托盘驻留后，关闭窗口会隐藏到托盘，可从主菜单选择「退出 Workspace」完全退出。

## 标题栏和菜单

Windows 和 Linux 的菜单收在标题栏左上角，按 `Alt+F` 可展开。使用方向键选择菜单项，按回车执行，按 Esc 逐级收起。拖动标题栏空白处移动窗口，右键打开窗口操作。macOS 保留系统菜单栏和左上角的窗口控制按钮。

点击侧栏按钮旁的放大镜，或按 `Ctrl+P`（macOS 为 `⌘P`）打开命令面板。通过「☰ → 视图 → 终端」打开终端。

右侧默认固定文件工作区。展开「…」可查看用量、连接、主题和桌宠等工具。可在标题栏与「更多」之间拖动图标，在两处分别排序，或用右键固定和移回。布局自动保存，窗口较窄时放不下的图标会暂时收进「更多」。通过「☰ → 视图 → 重置标题栏工具」可恢复默认布局。

开启咔咔后，左侧的「咔咔的家」会随窗口宽度收起说明文字和部分装饰，点击小屋仍可打开收纳。Windows 11 22H2 及以上版本使用系统 Mica 窗框和阴影，较早版本沿用系统默认窗框效果。

## 侧栏网页

打开文件工作区的新标签，输入 HTTP 或 HTTPS 地址即可在侧栏浏览。地址栏会跟随网页跳转，支持后退、前进和刷新。外站在当前电脑上加载，即使当前任务运行在远程设备上，也使用这台电脑的网络。

侧栏使用独立的浏览会话，不继承系统浏览器或 Workspace 的登录状态。同一执行目标的网页标签在客户端运行期间共享网站会话。需要下载、设备权限或网站要求独立浏览器登录时，点击地址栏右侧的「在系统浏览器中打开」。

## Windows 安装

已有运行中的 AgentBot 服务，或只连接远程设备时，可以使用客户端版。需要在本机配置服务时，选择一体化版。两个安装包使用同一个应用标识，在同一账号下会升级同一份桌面应用。升级前选择「☰ → 退出 Workspace」即可，本机服务可以继续运行。右键单击 Windows 托盘图标也会显示窗口并展开主菜单。

首次安装可在「安装选项」选择位置、桌面快捷方式和登录 Windows 时启动。请使用本机磁盘上的空目录。升级沿用原目录，快捷方式和启动选项可调整。登录启动只影响桌面应用。本机服务的自启动单独管理。

安装时可以最小化窗口、浏览图文技巧。安装完成后停在当前页，可以继续翻页，选择「打开 Workspace」或「稍后再说」。安装和卸载都不会初始化或删除 CLI Profile。

Windows x64 的当前用户安装界面使用系统 WebView2 和 .NET Framework。透明的 WPF 窗口通过 WebView2 合成控件显示页面，圆角由页面绘制，保留边缘的半透明像素。安装包内含页面和素材，安装时无需下载网页或运行时。若 WebView2 无法启动，则使用内置 NSIS 向导。静默安装、应用更新器和已有的全机安装走 NSIS 原流程。桌面应用自身使用 Electron。

## 本地开发

在仓库根目录使用 Node 24 和 npm 执行下列命令。

```powershell
npm ci
npm run build
npm --prefix desktop ci
npm --prefix desktop run dev
```

日常开发默认运行 `npm --prefix desktop run dev`。如果改动了共享前端资源，或缺少 `dist/web`，先在仓库根目录运行 `npm run build:web`。开发模式直接启动 Electron，无需安装。

本机默认使用 CLI 的 Profile（`AGENT_BOT_HOME` 或 `~/.agent-bot`），沿用 CLI 的 `AGENT_BOT_CONFIG`。两端连接同一服务，任务、历史、项目、模型和设置共用。启动页不提供 Profile 选择器。桌面窗口状态保存在应用目录。CLI 和桌面主进程共用系统凭据库中的 Profile 授权。桌面端使用内置资源和 MessagePort，主进程直接连接目标服务。局域网配对步骤见[连接指南](../README.zh.md#桌面端与局域网连接)。

- 新版 CLI 服务启动后发布私有的 `data/desktop.json`，桌面端自动发现服务并获取短期授权。此文件会随服务更新，不要手工创建、复制或分享。
- 服务停止时自动用原配置启动，不会重置现有数据。首次使用一体化版且没有配置时，自动启用检测到的可用 Agent，以检测顺序中的首个为默认。创建本机工作台需要已安装的 Agent 和本机服务。仅客户端版可以复用系统 CLI。
- 旧版 CLI 缺少桌面授权且允许本机自动访问时，自动使用兼容连接。主进程从 CLI 查询本机端口，只连接 IPv4 回环地址，临时会话 Cookie 仅保存在内存中，保留 Origin 和 CSRF 校验。不会读取浏览器 Cookie、加载服务端页面或向渲染进程交付凭据。
- 如果服务已支持原生授权，但文件损坏、权限不足或授权被拒，请检查服务状态和 Profile 目录权限，必要时通过 CLI 安全重启。不会自动降级为兼容连接。

Cloud 需要支持桌面授权协议。优先使用当前 Host 发布的服务源，默认服务为 `https://agentkaka.com`，启动前可设置 `AGENTBOT_DESKTOP_SERVER` 为自建 HTTPS 源。开发版还接受 `http://127.0.0.1:端口`。

首次在客户端登录会自动注册本机，设备密钥由本机服务保管。原本已登录本机服务的用户若尚未授予客户端跨设备访问权限，选择远程设备时会通过浏览器为同一账号授权。其他账号不能覆盖本机账号。无本机服务时可单独使用远程设备。

「退出登录」会在确认后同时退出客户端与本机服务，其他设备将无法远程连接本机。浏览器登录、Profile 配置和本机任务保持不变。「退出 Workspace」只关闭应用，保留登录。

## 开发验证

```powershell
npm --prefix desktop run build
npm --prefix desktop test
npm --prefix desktop run test:installer
node desktop/tests/profiles.mjs
npm --prefix desktop run test:workbench
```

`profiles.mjs` 验证跳过登录及授权文件损坏后的重试不会重置已有配置。工作台集成用例创建两个临时 Profile、测试账号和独立 Electron 用户目录，模拟 Agent 与 PTY，使用实际数据库、设备连接、浏览器回调和 Workspace 传输。测试结束后删除自己的临时目录。默认覆盖跳过后从执行环境选择器登录。设置 `AGENTBOT_TEST_TOOLBAR_LOGIN=1` 验证标题栏登录、取消后重试、草稿保留和头像菜单退出。设置 `AGENTBOT_TEST_FIRST_LOGIN=1` 验证启动页登录、自动注册和 Windows 再次启动。设置 `AGENTBOT_CHROME_CHANNEL=chrome` 会在隔离的 Chrome 中操作真实授权页，配合 `AGENTBOT_TEST_BROWSER_SIGNIN=1` 可从未登录的浏览器走完整的测试账号登录流程。默认用测试请求模拟浏览器。设置 `AGENTBOT_TEST_LEGACY=1` 验证没有桌面授权文件的旧版 CLI（需要系统 CLI 或已构建的内置运行时），`AGENTBOT_TEST_REMOTE_ONLY=1` 验证无本机 Host 的纯远程启动，`AGENTBOT_TEST_RELAY=1` 强制使用中继，`AGENTBOT_TEST_LARGE_UPLOAD=1` 额外验证 50 MiB 边界。

安装界面源码在 `desktop/installer/`。`test:installer` 使用本机 Chrome 在离线页面中模拟宿主消息，不执行安装。Windows x64 打包时使用系统 .NET Framework 的 C# 编译器和 tar.exe。首次构建从 NuGet 下载固定版本的 WebView2 SDK，校验 SHA-256 后缓存在 `desktop/out/setup`。只把宿主、接口库和许可文件加入 Windows 安装包，不额外打包浏览器内核。

## 打包与分发

仅在明确需要打包时执行。客户端版默认输出在 `desktop/out/client`，包括安装包、更新元数据及 SHA256SUMS。

```powershell
npm --prefix desktop run release
```

用以下命令生成包含 Node 和 Host 的版本，输出在 `desktop/out/complete`。

```powershell
npm --prefix desktop run bundle
$env:AGENTBOT_INCLUDE_HOST='1'
npm --prefix desktop run release
```

生成运行包后，可在已安装至少一个支持的 Agent 的电脑上执行 `node desktop/tests/host.mjs desktop/bundle`，验证独立 Profile 的初始化、启动、授权和关闭。

一体化版封装 npm 客户端及当前架构依赖。首次选择「设置本机服务」，确认 Profile 目录和系统已安装的 Agent 后初始化。Agent 本身和授权由用户准备。运行时复制到桌面用户目录下的 runtimes，按清单校验，私有 npm 前缀与系统安装分开。更新和恢复使用 Host 的安全更新流程。桌面更新和服务更新分别确认。桌面退出或卸载不会自动停止 Supervisor 或删除 Profile。卸载前如需停用托管服务，先关闭服务自启动并在任务完成后停止对应 Profile。

手动工作流 `.github/workflows/desktop.yml` 独立生成 Windows NSIS、macOS DMG 与 ZIP、Linux AppImage。默认生成未签名预览包。正式打包使用受保护环境 desktop-release，按平台提供 WINDOWS_CERT / WINDOWS_CERT_PASSWORD 或 MAC_CERT / MAC_CERT_PASSWORD，苹果公证另需 APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD 和 APPLE_TEAM_ID。DESKTOP_FEED 指定受信任的 HTTPS 更新根地址。CI 会按 client 或 complete 和构建系统名称追加子目录，发布更新元数据时应使用相同目录。签名构建启用桌面更新器。未签名预览版和 Linux 打开发布页进行手动更新。工作流仅上传构建制品，不部署云服务，也不向 npm 发布。
