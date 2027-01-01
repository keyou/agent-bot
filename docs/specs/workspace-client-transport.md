# 移除桌面 HTTP Gateway 后的 Workspace 客户端架构

2027-01-01 · 架构与实施记录 · 涵盖 Web、PWA、Electron、iOS 和 Android

现状以[通信分层](../workspace-communication.md)及代码为准。本文细化[跨端连接和认证架构](workspace-connectivity-and-auth.md)第 6 节。开发版已接入公共 SDK、原生传输和受保护的局域网入口。移动 App 属于第七阶段。

## 九个模块与实施范围

| 模块 | 代码归属与技术选择 | 对外约定 |
| --- | --- | --- |
| 公共前端 | web、assets，Web Components、HTML、CSS、Rsbuild | 只依赖平台能力与业务 SDK |
| 公共 SDK | web/client | 每个目标独立持有任务、文件、终端和订阅 |
| 公共协议 | src/protocol、web/protocol | 版本协商、SSE、消息帧、重试与流控 |
| 桌面端 | desktop、web/platform | 内置资源、受限 IPC、MessagePort 和系统集成 |
| 移动端 | 规划为 Capacitor 和系统网络插件 | 可复用 NativeTransport，移动 App 在第七阶段 |
| 网页端 | Web 与 PWA | 站点入口、HttpOnly 会话、同源防护和浏览器上传 |
| 本机服务 | AgentBot Host、CLI 控制通道 | Profile 持有运行状态，客户端退出后执行不受影响 |
| 云端服务 | src/cloud、src/connection | 账号、设备目录、信令、设备授权、中继 |
| 远程连接 | 云端 HTTPS/WSS、WebRTC 与局域网 TLS 两个独立授权域 | 配对、撤销、路径选择和断线恢复 |

实施按七个阶段推进。本轮覆盖第一至第六阶段，依次为共享平台和 SDK、原生传输、内置资源和子页面、移除窗口网关、统一 Profile 账号、局域网 TLS 与扫码配对。第七阶段再交付移动 App。局域网连接属于远程连接模块，保留独立配对与证书信任边界。

## 1. 先划清进程边界

**一套 Workspace UI 和业务协议，每个已授权的执行目标一个客户端实例。** 页面从哪里加载、用户在哪台设备执行任务、这次请求走哪条网络路径，分别由启动入口、执行环境目录、传输层决定。切换路径不会改变任务归属。

[windows.ts](../../desktop/src/windows.ts) 为各目标创建独立的受信任窗口。静态资源由自定义协议提供，动态请求和终端升级由主进程接管。窗口生命周期不再创建 HTTP 监听。

| 职责 | 浏览器与 PWA | Electron | 移动 App |
| --- | --- | --- | --- |
| 加载 UI | Host 或云站点的同源页面 | `agentbot-app://workspace/` 只读内置资源 | App 内置同一份 Web 构建，原生 WebView 加载 |
| 启动上下文 | 站点入口、路径及会话 | preload 返回受限的窗口、目标、能力信息 | 原生插件返回设备目录和能力 |
| 普通请求和流 | 同源 Fetch、XHR、WebSocket | 受限 IPC、MessagePort → 主进程 → Host 或 Cloud | 原生插件 → 系统网络栈 → Host 或 Cloud |
| 账户与设备目录 | 浏览器会话 | 主进程对接本机 Profile 或纯远程账号 | 移动安装实例管理授权 |
| 打开外站 | iframe 受站点策略限制，可新开页面 | 独立 WebContentsView 和独立浏览分区 | 系统浏览器视图 |

删除的只有 Electron **每个窗口额外创建的 HTTP Server**。本机 Host 继续服务 CLI、浏览器和已授权客户端。桌面 OAuth 登录期间的临时回调监听单独管理。退出桌面只释放窗口资源，Host 继续运行任务。

```mermaid
flowchart TB
  UI["共用 UI · 任务、对话、批注、文件、终端"] --> C["每个目标独立的 WorkspaceClient"]
  UI --> S["账号、执行环境目录、平台功能"]
  S --> C
  C --> P["WorkspaceProtocol · 能力、请求、SSE、恢复"]
  P --> T["Transport 契约"]
  T --> W["浏览器 HttpTransport"]
  T --> N["NativeTransport"]
  N --> E["Electron 主进程"]
  N --> M["iOS / Android 原生网络"]
  W --> H["Host 入口 · 校验会话和目标"]
  E -->|"本机 HTTP/WS 或局域网 TLS"| H
  M -->|"配对后的局域网 TLS"| H
  W --> G["云端账号、设备目录、信令、中继"]
  E --> G
  M --> G
  G -->|"通过 Host 主动建立的设备通道"| H
  T -. "经云授权的可选 WebRTC" .-> H
  H --> A["同一套任务、文件、终端、事件服务"]
```

## 2. 代码怎么共享

保留 [web/workspace.js](../../web/workspace.js) 和 [Rsbuild](../../rsbuild.config.ts) 的公共入口。桌面开发版读取构建目录，发行版读取安装包内资源。只在启动时装配不同的依赖，远程登录后无需重新下载或执行云端 UI。

| 现有代码 | 处理方式 | 具体边界 |
| --- | --- | --- |
| [workspace-sessions.js](../../assets/workspace-sessions.js)、[workspace.js](../../assets/workspace.js)、[workspace-drafts.js](../../assets/workspace-drafts.js)、[workspace-search.js](../../assets/workspace-search.js) | 共享业务和交互 | 任务列表、对话、增量合并、编辑器、批注引用、文件树、搜索和草稿模型保留。提取 URL 拼装、桌面通知和草稿落盘 |
| [WorkspaceClient](../../web/client/WorkspaceClient.js)、[WorkspaceProtocol](../../web/protocol/WorkspaceProtocol.js)、[EventSubscription](../../web/protocol/EventSubscription.js) | 共享核心 | 已支持注入 Transport，保留协商、请求消费、事件解码、重连和关闭语义。将模块级默认实例改为按目标持有 |
| [WorkspaceContract](../../src/protocol/WorkspaceContract.ts)、[EventStreamDecoder](../../src/protocol/EventStreamDecoder.ts)、[WorkspaceAttachments](../../src/protocol/WorkspaceAttachments.ts) | 直接共享 | API 版本、能力、SSE 编解码、附件限额。新增字段仍由协议层协商 |
| [HttpTransport](../../web/transport/HttpTransport.js)、[WorkspaceEndpoint](../../web/transport/WorkspaceEndpoint.js) | 保留 Web 实现 | 同源 Cookie、浏览器上传、站点前缀和历史链接留在 Web 侧。原生端不依赖 `window.location` 推导 Host |
| [RoutedTransport](../../web/transport/RoutedTransport.js)、[RtcTransport](../../web/transport/RtcTransport.js)、[MultiplexConnection](../../web/protocol/MultiplexConnection.js) | 共享路由规则及可用的 RTC 实现 | 将信令请求和页面生命周期注入。Web 和桌面继续使用 Chromium 能力。无 RTC 的客户端可用中继 |
| [bootstrap.js](../../web/bootstrap.js)、[ExecutionTargets](../../web/client/ExecutionTargets.js)、[AccountClient](../../web/client/AccountClient.js) | 拆分接口和实现 | 目标选择器和登录状态展示共享。浏览器的同源请求、原生账号代理、设备注册各自适配 |
| [terminal-controller.js](../../web/terminal-controller.js)、[viewer.js](../../web/viewer.js)、[turn-preview.js](../../web/turn-preview.js)、[PreviewData](../../web/client/PreviewData.js) | 共享渲染，替换入口 | 终端保留 xterm 和消息语义。去掉从地址栏推导 socket、直接 fetch 预览数据、依靠网关注入启动参数的假设 |
| [targets.ts](../../desktop/src/targets.ts)、[drafts.ts](../../desktop/src/drafts.ts)、[sidebarBrowser.ts](../../desktop/src/sidebarBrowser.ts) | 桌面专属 | 本机发现、本机草稿、原生侧栏、系统菜单与窗口。移动端单独接系统存储、分享、文件选择和生命周期 |

### 2.1 组合入口和实例

新增 `PlatformServices`，只包含账号、目标目录、打开目标、文件选择、外链、通知等能力。平台入口注入依赖。协议层不 import Electron，UI 不检查操作系统来决定网络路径。账号目录在选择目标之前就能使用，连接失败时仍能显示登录、重连和更换目标。

```ts
// 当前窗口已经绑定目标。以直连工作台为例。
const client = new WorkspaceClient({openPort: platform.openPort})
await client.negotiate('/workspace')
const tasks = new TaskClient(client, '/workspace')
const controller = new AbortController()
const {data} = await tasks.request('/session', {}, controller.signal)
const events = tasks.subscribe(crypto.randomUUID())
// 卸载或切换会话时释放订阅。
events.close()
controller.abort()
```

`TaskClient` 是从现有任务组件逐步提取的共享业务方法。第一阶段允许保留已有的 `client.readJson`、`client.fetch`、`client.events`、`client.socket`。不必一次重写所有组件。独立窗口先各持一个实例，同一页面要展示多个目标时由上层按目标注入实例，禁止反复改写同一个全局客户端。

- 已验证的 `hostId + profileId` 标识执行目标，任务再加 Host 的本地任务 ID。实例 ID 表示一次运行，IP 和云端设备编号用于寻址。旧 Host 无法证明跨路径身份时保留独立目标。
- 账号、草稿、缓存和最近任务另按授权主体隔离。Profile 偏好仍归原 Profile。切换账号不得重置偏好，也不得展示其他账号的远程草稿。
- 在新建任务时选择目标。提交前固定目标及请求 ID，已有任务保持归属。跨目标切换保留原目标的目录、附件和暂存，不能把原机路径直接带给另一台电脑。

## 3. 怎么拆通信层

### 3.1 保持上层接口，限制跨进程权限

[createWorkspaceTransport](../../web/transport/createWorkspaceTransport.js) 是组合入口。浏览器继续组装 HttpTransport，桌面和移动增加共享的 `NativeTransport`，分别注入 Electron 端口或移动插件。协议层只依赖现有契约。

| 接口 | 原生适配器应交付的语义 |
| --- | --- |
| `request(input, options, consume, { replayable })` | 原生适配器在渲染端重建 `Response`，返回 `consume(response)` 的结果。响应头到达即可开始读取，不等整个响应结束 |
| `socket(input, protocols)` | 立即返回连接中的消息对象，保留 open、message、error、close、readyState 和 send。终端双向传输 |
| `preferred / subscribePreferred / responsePath` | 区分首选路径和本次实际路径。只有有效路径发生变化时迁移订阅 |
| `start(revalidate) / close(error)` | 连接恢复时重新协商。关闭取消读取、上传和 socket，释放监听器和句柄 |
| `endpoint / connection` | 维护逻辑路径、能力、资源引用和诊断。真实的服务地址、设备前缀和凭证由原生层持有 |

渲染进程只提交逻辑路径。主进程按窗口、目标前缀和角色校验方法与路由，用白名单重建请求头。工作台可以请求任务数据，终端仅可执行终端操作及协议协商，预览页只读。远端的 RTC 信令使用受限连接路由。查询参数、任务输入、CSRF 和修订号由 Host 继续校验。外部网站不能访问桥接、Host 凭据或这些端口。

### 3.2 Electron 桥接

1. 在 app ready 前将 `agentbot-app` 注册为标准、安全的自定义协议。为受信任窗口的每个 Electron Session 安装 [protocol.handle](https://www.electronjs.org/docs/latest/api/protocol)，只提供构建清单内的资源。校验主机、路径、MIME 和 CSP。协议不转发业务 API。保留沙箱、上下文隔离和 Web 安全。
2. [preload](../../desktop/src/preload.cts) 和 [ownedFrame](../../desktop/src/windows.ts) 改为验证受信任的入口及主框架。主进程用窗口、frame、文档代次和授权主体绑定不透明目标句柄。导航、换号、撤销、关闭或渲染进程崩溃时，关闭相应端口并取消上游 IO。
3. 低频控制操作如列出目标、登录和打开会话使用受限 `invoke/handle`。为已授权会话建立 [MessagePort](https://www.electronjs.org/docs/latest/tutorial/message-ports)，通过 `postMessage` 移交端口，校验来源和接收文档。每个流帧只在已绑定端口内解释。遵守 [Electron 上下文隔离建议](https://www.electronjs.org/docs/latest/tutorial/context-isolation)，不暴露 `ipcRenderer`。
4. 普通 JSON、搜索 NDJSON、SSE 和大文件都走同一套请求流。每个终端有独立的双向端口。主进程只转发字节、白名单响应头及状态，不解析对话或决定 UI 怎么合并消息。

```text
渲染端 → 原生端    workspace-port({kind, path, method?, headers?}, port)
HTTP 请求体        credit(bytes, consumed) → data(bytes) → end
HTTP 响应体        headers(status, headers) → pull → data(bytes) → end
双向终端           open → message(value) / credit(bytes) → close(code)
取消或异常         cancel / error / 关闭端口
```

端口必须有流量上限。[共享流控常量](../../src/protocol/StreamLimits.ts)规定上传分块最大 32 KiB、流量窗口 256 KiB、每个页面最多 32 个并发操作。下载按消费需求逐块拉取。按消费确认补充额度，限制总排队字节，控制消息和终端交互优先。对 IPC 可以用二进制块，避免再为每个块套一层 Base64。不要直接把云端帧的 `accountId`、`sessionId`、`expiresAt` 当作渲染端的授权证明。

渲染端持有回调、`AbortSignal` 和 `ReadableStream`，把取消翻译成 `cancel`。下载端停止拉取时暂停上游，上传端等待可写额度。超时、取消和 EOF 分开处理，端口意外关闭时拒绝所有未完成的 Promise。不能把 IPC 入队进度当作上传完成。保留现有 50 MiB 图片和文件合计限制与服务端 JSON 编码开销。现有协议仍然有 Base64 正文，单换桥接不能消除全部内存峰值。以后增加附件句柄上传需先协商能力。

### 3.3 资源路径与子页面

`img.src`、媒体 Range、下载、终端子页和签名预览不会全部经过 SDK 的 JSON 请求。拆开 `pageUrl`、业务操作和资源读取三个概念。

- 可分享的链接由站点或深链生成，不能把包内地址或临时授权作为可分享 URL。
- 图片、附件和大媒体通过窗口所属 Session 的受限协议读取。路径由窗口目标和批准的资源路由约束，Host 验证原有签名或文件作用域。保留 Range、206、内容类型和取消。响应拒绝可执行脚本、JSON 和事件流，文档按沙箱处理。
- 可信终端或预览外壳由内置资源加载，父页面提供限于当次启动的消息端口。签名预览在无完整 Workspace 会话时仅可访问授权文档。用户 HTML、SVG 和外部网站均不获得桌面桥接。保留现有侧栏独立浏览分区。

## 4. Electron 如何连接本机 AgentBot

**本机控制通道用于发现和签发授权，已有 Host 回环端口负责业务数据。** 沿用 [DesktopAccess](../../src/cli/DesktopAccess.ts)、[desktop_connect](../../src/index.ts)、[targets.ts](../../desktop/src/targets.ts) 和 [WorkspaceSessions](../../src/local-files/WorkspaceSessions.ts)，不新增一套任务服务，不在 Electron 中读写任务 SQLite。

```mermaid
sequenceDiagram
  participant UI as 内置工作台
  participant Main as Electron 主进程
  participant Ctrl as CLI 控制通道
  participant Host as AgentBot Host
  UI->>Main: 打开默认 Profile
  Main->>Main: 读取 Profile 的 data/desktop.json
  Main->>Ctrl: desktop_connect(proof)
  Ctrl-->>Main: profileId, workspaceUrl, instance, secret, expires
  Main->>Main: 校验 Profile、回环地址、端口与路径
  Main-->>UI: 目标句柄和已绑定的端口
  UI->>Main: 协商协议并取得 Workspace 会话
  Main->>Host: GET /workspace/protocol 和 /workspace/session，附本机 Bearer
  Host-->>Main: 版本、能力、运行实例与会话状态
  Main-->>UI: 返回协议和会话数据，不含 Bearer
  UI->>Main: 订阅当前页面事件
  Main->>Host: GET /workspace/events，附本机 Bearer
  Host-->>Main: SSE 字节流
  Main-->>UI: 分块交给共享解码器
```

图中省略 Host 路径前缀。Windows 使用命名管道，macOS 和 Linux 使用 Unix Domain Socket。发现文件由运行中的服务生成，proof 在 worker 启动时轮换。它只证明本机控制通道访问权，不能用作云端凭证。文件缺失时先区分服务未启动、旧服务未支持和配置禁用，不因缺文件而初始化新 Profile。只对已识别的旧服务保留现有受限兼容路径，拒绝授权不能触发降级。

Host 目前给本机授权设置 8 小时有效期。主进程持有 secret，按 Host 要求设置本机 Origin 和 Bearer，拒绝带凭证的重定向。保留 Workspace 写请求的 `X-Workspace-CSRF` 和版本校验。现有 UI 会读取会话和 sync 中的 CSRF 值，第一阶段可保留。CSRF 不能单独换取 Host 访问权。云端用户令牌、刷新令牌和本机 proof 均不传给业务组件。

多个并发请求共用一次授权续期。Host 重启、proof 或实例变更导致重新发现和协商。更新会话及 CSRF 后再恢复写入。旧订阅的回包按会话代次丢弃。遇到 Profile 不匹配、访问被禁用或授权撤销时停止，保留草稿并提示处理。

## 5. 多端认证与路径选择

浏览器的账号写入沿用 `X-AgentBot-CSRF`，Workspace 写入沿用 `X-Workspace-CSRF`。原生云端走服务已有的 Bearer 校验，移除模拟 `/auth/session` 返回占位 CSRF 的逻辑。保留 Host 的 Workspace 会话校验。

保持一个账号入口，单独记录本机访问权、当前云账号、本机设备注册及远程访问权。未登录时可用本机。桌面登录按现有产品流程自动注册本机。远程设备使用自己的 Host 身份上线，设备注册凭证不充当用户登录凭证。

| 场景 | 认证和连接 | 断线后的处理 |
| --- | --- | --- |
| 桌面本机 | Profile 控制通道签发授权，主进程连接回环 HTTP、SSE 和 WS | 重读发现信息，检查 Profile，重新协商 |
| 本地或云端 Web、PWA | 浏览器访问所属站点，同源 HttpOnly Cookie、Origin、写请求 CSRF，保留 WS 握手检查 | 在本站恢复登录。云端网页不扫描或直接调用用户电脑的 localhost |
| 原生云端 | 系统浏览器授权码、PKCE S256、state 和精确回调。原生层管理 Bearer 与轮换刷新令牌。云端验证账号与设备归属，转发到 Host 主动建立的设备通道 | 在原授权域内合并刷新。用户授权失效不影响独立本机授权 |
| 原生 LAN，规划中 | 显式开启独立 HTTPS/WSS 入口。扫码核验 Host 信任锚、一次性邀请、电脑端确认新控制端。签发绑定安装实例和 Profile 的可撤销授权 | 同一信任锚下重新发现。可在无公网、无云登录时使用。身份不符或撤销立即停止 |
| 浏览器 LAN，规划中 | 仅使用浏览器已信任、名称匹配的 HTTPS 站点，在本站配对后建立独立 Cookie 会话 | 只在该站点恢复，不能继承移动 App 的配对信任 |

[ProfileAccount](../../desktop/src/profileAccount.ts) 当前已经区分本机账号状态与远程访问。CLI 和 Electron 通过 Profile 账号模块共用身份，用进程间互斥锁协调刷新。纯远程客户端及手机各自保存会话。网页注册、账号维护可跳转系统浏览器，完成后重新读取认证状态。原生 OAuth 参照 [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) 和 [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700)，不能把回调中的显示资料当作登录证明。

**网络路径分两级选择。** 第一级由用户允许的访问方式决定，本机固定回环，手机可只用 LAN、只用云端，或显式允许同一设备在两者间切换。跨授权域切换先验证 Host、Profile、用户关联，重新取得会话，不能把局域网 Token 发到云端。第二级只在云授权内选择中继或 WebRTC。WebRTC 仍需云信令，不能代替离线 LAN 配对。

桌面云端建议复用 `RoutedTransport`。主进程负责 HTTPS/WSS 中继及受限的 `/connection` 信令。可信工作台渲染进程沿用 Chromium 的 `RTCPeerConnection` 和现有数据通道，仅获得会话范围、短期 ICE 配置与协商结果，不获得账号 Bearer 或刷新令牌。直连数据绕开主进程 HTTP 转发，必须保留 [RtcHost](../../src/connection/RtcHost.ts) 对每条流的授权范围、到期和撤销检查。换号或撤销立即关闭 RTC。首版移动 App 先用原生 HTTPS/WSS 和独立 LAN，按能力增加 RTC。

## 6. 三条端到端链路

### 6.1 在远程设备新建任务

1. 输入框选择已授权的设备 A 和 Profile。目录解析、模型能力、缓存和草稿都切到该目标。提交时冻结目标，生成稳定的业务 `request`。IPC 的 streamId 只标识本次通信。
2. 共享任务层发出 `POST /workspace/tasks`。Web 走同源路径，原生端提交白名单操作。云端由受信任层添加设备和 Profile 前缀，Host 保留现有业务、输入和修订号检查。
3. 得到任务 ID 后保存 `createdId`，再通过 `POST /workspace/operation` 发送首条消息。这两步分别确认。首条消息结果不明时按原请求 ID 查询 `GET /workspace/operation?request=…`，继续使用同一任务。
4. 创建响应丢失且支持 `task-creation-query` 时，在相同目标以原 request 查询 `GET /workspace/task-creation`，临时任务带上临时标记。无法确定结果时保留草稿和待确认状态。传输层不能自动重发 POST、上传或终端输入。已执行写入不因取消读取而回滚。

### 6.2 接收 Agent 增量回复

当前 [WorkspaceSessions](../../src/local-files/WorkspaceSessions.ts) 为每条主事件流重新计数。每次连接先发 `sync`，其中是实例、版本及会话等信息。对话正文由聚焦请求和后续 `tail` 提供。主事件流没有可永久回放的全局 token 序列。

```text
Host  GET /workspace/events?page=…&delta=1
  → HTTP 响应字节 / WebRTC 数据流
  → 桌面中继或本机经 MessagePort，Web 和 RTC 直接读流
  → Response.body → EventStreamDecoder → EventSubscription
  → sync / tasks / task-activity / tail / heartbeat
  → 共享任务状态 → 当前会话局部渲染
```

- 主流建立或重连时复用 `WorkspaceProtocol.events(url, {status:true})` 的协商和会话刷新流程。每个视图用唯一 page ID，切任务通常保留连接，通过 `POST /workspace/focus` 更新选中的任务和 generation。
- 收到 `sync` 后清空旧增量基线，核对运行实例、更新 CSRF，并用当前聚焦任务快照对齐页面。只接受当前连接代次、任务和 generation 的 `tail`。完整值建立新基线，补丁还需匹配 base 版本。失配则重取快照，不把残缺文本拼到新对话。
- 网络中断时沿用退避、Retry-After 和心跳检测。只有支持游标的流，如部分 Turn Preview，才依赖 `Last-Event-ID` 补读。不得假设所有 SSE 均能从上一个 ID 恢复。移动端回到前台先复核会话并同步快照，不依赖后台长连接一直存活。
- 读取普通 JSON、搜索 NDJSON、SSE 的解码逻辑各保留一份。字节块可能截断中文字符，也可能包含多条事件。按协议在共享层解析，避免每个字符都跨 IPC。切换任务时立即发起必要请求，历史补读与装饰不阻塞首屏。

### 6.3 打开远程终端

原有 [终端控制器](../../web/terminal-controller.js) 生成 browserKey，通过 `POST /terminal/api/request` 获取 requestId，再连接 `/terminal/socket`，首帧用 requestId 和 browserKey 认证。保留这层终端授权和 Host 现有审批规则。

Web 适配器创建 WebSocket，原生适配器把有界的消息通道映射到主进程 WS/WSS 连接，RTC 复用 [ProtocolSocket](../../web/protocol/ProtocolSocket.js)。握手由对应网络层附加目标凭证，不能把 Bearer 放进 URL。按顺序传递输入、输出、尺寸变化和退出事件。断线后先停用输入，按 Host 能力恢复会话及输出。无法确认是否执行过的按键、粘贴和中断命令一律不重放。

## 7. 客户端与 Host 的落地边界

[PlatformServices](../../web/platform/PlatformServices.js) 把账号、执行环境、浏览器和原生端口注入前端。[TaskClient](../../web/client/TaskClient.js)、[FileClient](../../web/client/FileClient.js)、[TerminalClient](../../web/client/TerminalClient.js) 复用同一个窗口的 WorkspaceClient。各目标使用独立实例，恢复订阅和重试都在原目标内完成。已有组件可以继续调用通用的 WorkspaceClient 接口。

前端只传相对路径、方法和业务字段。[NativeTransport](../../web/transport/NativeTransport.js) 用一次性 MessagePort 封装响应流和双向终端。[workspaceRoutes](../../desktop/src/workspaceRoutes.ts) 按页面角色和窗口目标检查路径、前缀、请求类型与请求头。[workspacePorts](../../desktop/src/workspacePorts.ts) 负责限流、超时、关闭与取消。Host 校验请求正文、查询参数、会话、CSRF 和修订号。静态资源和只读媒体走 [appResources](../../desktop/src/appResources.ts)，可执行外站走隔离的 WebContentsView。

### 7.1 用户身份和设备身份

[ProfileCloud](../../src/connection/ProfileCloud.ts) 与 [ProfileVault](../../src/connection/ProfileVault.ts) 由 CLI、Host 和桌面主进程共用。系统凭据库按 Profile 规范路径和云服务源隔离，锁只覆盖兑换和刷新。并发客户端重读同一授权下的最新凭证，换号则清理旧窗口授权。系统凭据库不可用时只在当前进程保留，退出后需重新授权。设备私钥继续归 Host 管理。

在本机用 CLI 提供的 Profile 链接完成浏览器登录，桌面端可使用同一授权。跨机确认和旧服务的设备登录仅注册执行设备。已有设备授权不能签发远程用户访问权，首次访问其他设备时需要浏览器授权。桌面和 CLI 退出同一 Profile 会清除用户凭证并注销该设备。网站会话、其他 Profile 和独立 LAN 配对各自撤销。

### 7.2 局域网直连

[LanService](../../src/lan/LanService.ts) 由 Host 管理。默认不监听。显式绑定一个私网 IPv4，配置保存在 Profile 的 `lan.yaml`。回环地址供隔离测试。已有非回环 HTTP 免登录入口时拒绝启用，先收回旧权限。TLS 证书独立于用户账号。可信 HTTPS 浏览器入口需要提供自己的证书和私钥，自有证书模式沿用服务器证书指纹校验。

[LanCertificates](../../src/lan/LanCertificates.ts) 为每个 Profile 管理长期 CA。私钥存入系统凭据库，标识绑定 Profile 规范路径、Host ID 和 Profile ID。Linux 使用 Secret Service。`data/lan/identity.json` 仅保存版本、两项身份标识与 CA 公共证书。凭据库不可用、私钥缺失或不匹配时拒绝签发。

自动签发的 CA 有效期为 3650 天。服务启动时签发与所选 IP 匹配的 30 天服务器证书，证书有效期受 CA 截止时间限制。服务器私钥只在内存中使用。运行期间每小时检查一次，剩余 7 天时通过 `setSecureContext` 热更新证书。续签失败时保留当前证书并记录告警，下一次检查重试。证书到期后客户端仍会拒绝连接。

第 2 版原生邀请携带 CA 公共证书和 SHA-256 公钥指纹。客户端验证 CA、主机与 Profile 的绑定关系，在 HTTPS 和 WSS 连接上校验证书链、有效期、服务器地址与签名。信任只对该连接生效。新 IP 或端口可由用户手动更新。客户端始终使用原配对保存的 CA，只有凭据刷新成功且返回的 Host ID、Profile ID、配对 ID 均一致，才保存新地址和刷新令牌。

1. 在执行电脑运行 `agentbot lan enable --host 192.168.1.20 --port 8443`。将示例地址替换成本机网卡地址。使用 `agentbot lan invite` 获取链接和二维码，或加 `--output pairing.png` 写入新文件。邀请在 5 分钟内有效，不要转发或提交二维码。
2. 在新建任务的执行环境菜单中点击「配对局域网电脑」，粘贴链接或导入图片。浏览器需要启用时指定 `--cert chain.pem --key key.pem --hostname host.example.com`，随后使用 `agentbot lan invite --browser` 的 HTTPS 链接。浏览器需要信任该证书，且域名应解析到选定网卡。
3. 在执行电脑运行 `agentbot lan status`，比对申请 ID 和设备名，确认后执行 `agentbot lan approve <id>`。配对授予完整 Workspace 访问权，包含终端、文件和设置。选择目标后再发出任务。离线和握手失败时保留原目标，禁止自动换电脑。
4. 原生客户端的访问令牌有效期 10 分钟，刷新时轮换，闲置 30 天后失效。浏览器使用 8 小时 Secure、HttpOnly、SameSite=Strict Cookie，保留 Origin 与 CSRF 校验。Host 只持久化令牌摘要。新建授权、刷新与领取分开校验。
5. `agentbot lan revoke <id>` 撤销授权并中断其流。客户端移除记录仅清除本端。执行 `agentbot lan disable` 关闭监听并断开当前连接，重新启用后可继续管理保留的配对。局域网入口不转发 CLI 控制命令。任务由执行电脑独立运行。
6. 在执行电脑重新绑定新地址后，运行 `agentbot lan status`，复制 `origin`。关闭该设备的工作台窗口，在执行环境菜单点相应设备旁的「更新局域网地址」，填入新地址并验证。

## 8. 实施顺序与验收


| 顺序 | 可单独评审的交付 | 验收依据 |
| --- | --- | --- |
| 1 | 抽出平台入口、逻辑路径、账号和目标目录。Web 继续使用现有 Transport | Web、现有桌面行为一致。浏览器包无 Electron 依赖。两个目标的缓存与请求不串用 |
| 2 | 用模拟原生端实现 Transport 契约，再接入真实主进程与本机 Host | 一组测试覆盖 JSON、NDJSON、SSE、socket、取消、超时、背压、错误和路径切换。不能伪造窗口、目标和凭证 |
| 3 | 内置资源协议、受限子页、附件和媒体。完成云端中继与 RTC 后切换开发版 | 本地及云端都验证登录、任务、草稿、首条消息、流式回复、终端、文件、Range 和 50 MiB 边界。卸载窗口后无挂起流 |
| 4 | 删除窗口网关和相应密钥、代理转发及 HTML 注入依赖，保留工作台对外站请求的隔离 | 打开多个桌面窗口无新增常驻监听。保留 Host 端口和临时授权回调。服务重启、兼容旧 Host、禁用回环和错配均得到明确结果 |
| 5 | CLI、Desktop、Host 共享 Profile 账号模块 | 首次登录、设备授权、刷新互斥、撤销、换号和纯远程模式，独立网站 Cookie 保持有效 |
| 6 | 局域网 HTTPS/WSS、邀请二维码、批准与撤销 | 无云账号配对、任务访问、来源与指纹校验、过期和重放、撤销时关闭流。可信浏览器另用站点会话 |
| 7 | 移动 App 和跨网络切换，后续实施 | 真机验证网络权限、切 Wi-Fi、后台恢复、丢失设备、同名设备和跨路径发送 |

复用 [TransportContract](../../tests/cloud/TransportContract.test.mjs)、[Workspace 浏览器测试](../../tests/browser/workspace-product.mjs)和[Electron 工作台测试](../../desktop/tests/workspace.mjs)。增加端口泄漏、异常关闭和授权隔离断言。只有可重试且尚未对业务交付结果的 GET/HEAD 才能自动换路一次。401 在同一授权域最多刷新一次，403、证书或身份不符、撤销不换路，426 提示升级。用无飞书和飞书投递失败两种配置验收核心流程。

性能以原始点击至真实内容首次绘制计时。长会话、重复切换和停顿后再切换都要测。缓存命中目标 30 ms，未命中 100 ms，分别记录 IPC 排队、网络、Host、解码和首绘耗时。移除 HTTP Gateway 的收益要通过同机对照测试确认。

## 9. 验证与边界

- 根目录执行 `npm run typecheck`、`npm test`、`npm run build`。开发版桌面执行 `npm --prefix desktop run build` 和 `npm --prefix desktop test`。启动使用 `npm --prefix desktop run dev`，无需制作安装包。
- `npm --prefix desktop run test:workbench` 使用独立临时 Profile。设置 `AGENTBOT_TEST_LAN=1` 覆盖导入邀请图片、批准、直连、切回与移除。设置 `AGENTBOT_TEST_TOOLBAR_LOGIN=1` 覆盖标题栏登录和共享凭证。另一次设置 `AGENTBOT_TEST_RELAY=1` 与 `AGENTBOT_TEST_LARGE_UPLOAD=1` 覆盖中继和附件边界。
- 根目录和桌面端构建后，运行 `node scripts/smoke-lan.mjs`。它以临时 Profile 启动测试控制通道和回环 TLS 监听，调用编译后的 CLI 并检查二维码、申请、批准、撤销和禁用。
- 测试机回环 TLS 能验证协议和授权，仍需实际网卡、路由器、防火墙、受信任域名和其他操作系统的互通测试。自动发现、移动端安全存储与跨网络迁移留在第七阶段。当前 LAN 和云端各显示为独立入口。
- 平台边界参考 Electron 的 [MessagePorts](https://www.electronjs.org/docs/latest/tutorial/message-ports)、[自定义协议](https://www.electronjs.org/docs/latest/api/protocol)和[安全建议](https://www.electronjs.org/docs/latest/tutorial/security)。证书校验参考 [Node.js TLS](https://nodejs.org/api/tls.html#tlscheckserveridentityhostname-cert)。
