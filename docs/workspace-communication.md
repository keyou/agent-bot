# Workspace 通信分层

[跨端连接和认证架构](specs/workspace-connectivity-and-auth.md)与[客户端实现](specs/workspace-client-transport.md)分别描述连接决策与模块边界。Web 使用 HttpTransport。桌面端从 agentbot-app 协议加载内置资源，经 NativeTransport 与主进程交换数据。局域网 TLS 入口默认关闭，通过 CLI 配对管理。

Workspace 的业务界面仅使用 Client SDK。启动入口负责选定访问端点，传输层负责连接路径，协议层负责同一套消息语义。本机直连保持 HTTP / WebSocket、免账号登录，不增加本地 TLS。

```mermaid
flowchart TB
  UI[工作台、文件预览、Turn Preview、终端] --> SDK[WorkspaceClient]
  SDK --> Protocol[WorkspaceProtocol · 版本、能力、请求、订阅]
  Protocol --> Transport[传输契约]
  Transport --> HTTP[HttpTransport · Web 和 PWA]
  Transport --> Native[NativeTransport · MessagePort]
  Native --> Main[主进程 · 目标授权与请求校验]
  Main --> Host
  Main --> LAN[局域网 HTTPS / WSS]
  HTTP --> LAN
  LAN --> Host
  Transport --> Router[RoutedTransport · 首选路径与安全回退]
  Router --> Native
  Router --> HTTP
  Router --> RTC[RtcTransport · WebRTC 建连与恢复]
  RTC --> Mux[MultiplexConnection · 多路复用协议]
  Mux --> DC[DataChannelTransport · 字节载体]
  HTTP --> Host[本机服务 / 云端设备中继]
  DC --> Host
```

## 代码所有权

| 模块 | 职责 | 不应承担 |
| --- | --- | --- |
| web/platform/PlatformServices.js | 组合客户端能力、账号操作、设备目录、草稿和原生外壳 | 代替 Host 做授权决策 |
| desktop/src/workspacePorts.ts、workspaceRoutes.ts | 绑定窗口、目标和操作，转发请求流与双向终端 | 解释任务内容或保存分支业务状态 |
| src/lan/ | 管理 TLS 入口和配对身份，连接既有 Host | 复制工作台业务接口 |
| web/client/WorkspaceClient.js | 面向业务的统一 facade、资源与能力入口 | 网络路径选择、帧解析 |
| web/protocol/WorkspaceProtocol.js | API 版本和能力校验、请求语义、订阅生命周期 | 判断本地/公网、创建网络连接 |
| web/protocol/EventSubscription.js | SSE 消息分发、游标恢复、重试与停止规则 | 判断 HTTP 或 WebRTC |
| web/protocol/MultiplexConnection.js、ProtocolSocket.js | 请求流复用、流控、终端消息协议 | 直接访问 RTCPeerConnection 或 RTCDataChannel |
| web/transport/ | 地址和凭据作用域、HTTP/WebSocket、RTC 协商、路由切换、连接诊断 | 任务和页面业务 |
| src/protocol/ | 浏览器和 Node 共用的 schema、帧/SSE/终端 codec；Node 多路复用实现 | 启动网络连接、渲染页面 |
| src/transport/ | Node 消息载体契约及 DataChannel 适配 | 任务或协议字段含义 |
| src/connection/、src/cloud/ | 组装设备连接、认证授权、本机桥接和云端中继 | 复制协议编解码 |

只有组合入口 createWorkspaceTransport 根据端点模式选择适配器。业务通过 accountAccess、hostAssets 等能力决定账号操作及资源更新策略，不通过 local、relay、webrtc 判断业务行为。WebRTC 的信令、候选与连接诊断属于其适配器。

## 传输契约

WorkspaceProtocol 接受注入的 transport，WorkspaceClient.configure({ transport }) 可替换实现。现有契约如下：

| 接口 | 语义 |
| --- | --- |
| request(input, options, consume, { replayable }) | 发送请求并消费响应；返回 consume 的结果。重放资格由协议层确定，路径选择由传输层确定 |
| socket(input, protocols) | 提供消息 socket；终端业务使用同一接口 |
| preferred() / subscribePreferred(listener) | 返回首选路径标识，路径实际改变时通知协议层迁移订阅 |
| responsePath(response) | 提供响应实际使用的路径，用于连接状态展示 |
| start(revalidate) / close(error) | 启动或关闭适配器；恢复前可调用协议校验 |
| endpoint | 管理 URL、设备/profile 前缀、受信任资源 origin、凭据和产品能力 |
| connection | 发布连接诊断；业务展示快照，不控制具体载体 |

底层多路复用协议也通过载体契约工作。浏览器载体提供 available、send、onMessage、onClose、close；Node 载体提供 FrameTransport。两端复用 FrameCodec 和 SocketMessages，保留各自的流与取消机制。

## 恢复、流控与安全边界

- 主 Workspace 事件流在初次连接及重连时重新校验 API 描述，并刷新本机 session。签名文件与 Turn 预览可独立运行，不要求本机必须挂载任务 Workspace；它们仍使用统一 SSE 解析、取消和恢复机制。
- WebRTC 可用后，已有订阅取消旧 reader，携带已消费的 Last-Event-ID 在新路径恢复；仅统计信息变化不会重建订阅。
- HTTP 和 WebRTC 共用订阅退避、Retry-After 与永久错误停止规则。登录失效、权限不足、协议不兼容交给统一恢复策略生成相应操作。
- 只有 GET/HEAD 可在可重试的传输故障后回退一次。写请求、上传和终端输入不会因为路径切换自动重放。调用方取消也不会触发回退。已返回失败状态的业务响应不会触发重放。
- 原有设备、账号、浏览器会话与 profile 授权作用域继续生效；路由不能访问未经信任的 origin。云端保留 HTTPS/WSS、CSRF、设备认证和 WebRTC DTLS。本机直连继续使用未加密 HTTP/WS。
- 多路复用保留窗口流控、背压、流数量/帧大小限制、期限与取消；终端长度前缀消息使用统一大小校验。
- 工作台每条消息的图片和文件合计最多 50 MiB。发送、编辑重发、创建计划和保存暂存草稿时，浏览器、云端中继和本机桥接共用 `src/protocol/WorkspaceAttachments.ts` 定义的限制。请求体为 Base64 编码后的数据另加 1 MiB 的 JSON 和正文空间，上传超时为 5 分钟。其他中继请求仍按 18 MiB 和 60 秒处理。

## 扩展规则与验证

设置 `AGENTBOT_TEST_LARGE_UPLOAD=1` 运行 `npx tsx tests/browser/workspace-product.mjs`，可验证桌面与手机上的超限提示，并分别通过 WebRTC 和云端中继提交 50 MiB 附件。

增加传输方式时，实现传输契约并在组合入口注册；如果载体只有有序消息，复用现有多路复用协议并实现消息载体。不要在任务、文件、终端业务中添加路径分支。新增协议字段或能力放入 src/protocol，由 WorkspaceProtocol 校验，不要复制进各个适配器。

协议编码边界由 tests/protocol/Codecs.test.ts 覆盖。tests/cloud/TransportContract.test.mjs 对本机、中继和 WebRTC 使用相同断言，并检查上层依赖边界；BrowserConnection、BrowserRecovery、WorkspaceCompatibility 和 Relay.integration 覆盖取消、重放限制、协议拒绝及中继。tests/browser/workspace-product.mjs 覆盖真实浏览器中的路由迁移、重启、终端和鉴权恢复，workspace-account 与 workspace-share 覆盖账号操作和独立分享页面。
