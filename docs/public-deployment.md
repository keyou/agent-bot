# 公网部署包

从源码构建可离线传输的 Linux 部署包，目标机器只需要 Docker Engine、Compose v2 和 Python 3，不需要安装 Node.js/npm。包内含应用、Caddy、Coturn 三个镜像，Cloud 和 Admin 共用应用镜像。默认启动 gateway、cloud、admin 三个服务；启用内置 TURN 后是四个服务。SQLite 数据、配置和密钥保存在独立部署目录，升级不删除数据。

## 构建

在源码目录安装依赖并完成测试后运行：

~~~powershell
npm run build:public
# Windows 默认使用 AgentBot-Docker WSL；可指定另一发行版或输出目录
npm run build:public -- --platform linux/amd64 --wsl AgentBot-Docker --output D:/artifacts
~~~

Linux 直接使用本机 Docker。支持 linux/amd64、linux/arm64，跨架构构建需要构建机已配置相应 Docker 仿真能力。镜像内执行 Rsbuild 和 TypeScript 构建。构建时需要访问软件包和镜像仓库；部署时镜像从包内导入，使用不可变 image ID，禁止隐式拉取。

默认产物在 .tmp/public-builds/：包含部署目录、同名 .tar.gz 及其 .sha256。manifest.json 记录目标平台、应用版本、Git 提交、工作区是否有未提交改动，以及三个镜像 ID。SHA256SUMS 校验每个必需文件。通过可信的 SSH/SCP 等渠道传输压缩包和校验文件；校验和用于检查完整性，不代替发行者身份验证。

~~~sh
sha256sum -c agentbot-public-*.tar.gz.sha256
tar -xzf agentbot-public-<version>-<timestamp>-amd64.tar.gz
cd agentbot-public-<version>-<timestamp>-amd64
~~~

后续命令在解包目录运行。部署工具使用 root 权限设置数据文件 UID 和权限；不在应用容器中挂载 Docker socket。要求 Docker Engine 26+、Compose 2.27+、Python 3.9+，以及 Linux 的 groupadd、gpasswd（通常由 shadow-utils/passwd 包提供）。管理入口通过 Unix Socket 提供 HTTPS，不依赖 Docker 的回环端口映射。SSH 服务需支持本地 StreamLocal 转发；服务器安全组只需放行实际使用的公网端口。

## 初始化与启动

~~~sh
sudo sh deploy.sh init --directory /opt/agentbot \
  --origin https://203.0.113.10 --admin-email operator@example.com --admin-ssh-user admin
sudo sh deploy.sh up --directory /opt/agentbot
sudo sh deploy.sh check --directory /opt/agentbot
~~~

init 生成默认 settings.json、独立密钥和配置，不启动长期服务。up 校验包、平台、镜像、Compose 和 Caddy 配置，初始化管理员并启动服务，最后校验公网和管理端的真实 HTTPS。首次管理员密码、TOTP 设置链接和恢复码只写入权限 0600 的 exports/admin-bootstrap.json，不输出到终端。管理员登录必须同时提供密码和 TOTP/恢复码。

也可以先编辑随包附带的 settings.example.json，再使用 init --config /path/to/settings.json。示例中的公网 IP、宿主网卡 IP、管理员邮箱必须改为实际值。完整配置保存为 /opt/agentbot/settings.json；它是日后修改服务配置的入口。无需修改生成的 Compose 或 YAML。

公网 origin 必须是准确的 HTTPS origin，不含路径、尾部斜线、查询串或账号。IP 和域名都支持。默认绑定 0.0.0.0:443；不会自动开放防火墙或修改 SSH 服务。

## 同时使用 IP 和多个域名

保留原部署目录、数据库和主入口，在 settings.json 中添加同端口的完整 HTTPS 地址。首次部署也可以重复传入 `--additional-origin`。

```json
{
  "origin": "https://203.0.113.10",
  "additionalOrigins": ["https://workspace.example.com", "https://work.example.net"]
}
```

让各域名解析到服务器，再执行 validate、up 和 check。各入口共用账号、设备和在线连接，浏览器在新的主机名上需要单独登录。Cloud 对每个入口独立校验 Host 和请求来源。管理站点必须使用其他主机名。启用 OIDC 时，在身份服务登记各入口的 /auth/callback。自动签发模式支持一个 IP 和多个域名。自备证书必须覆盖所有入口。

**设备协议升级**。客户端与服务端一同升级。使用旧版设备凭据的本机 Profile 直接运行 `agentbot login --server https://workspace.example.com` 重新授权。登录成功后会自动绑定当前账号，再尝试撤销同一地址的旧注册。如果更换了服务器地址或无法确认撤销，请按命令行提示检查旧服务器的设备列表。

**后续换地址**。Cloud 把服务器身份密钥保存在 cloud.sqlite 中，迁移时必须连同数据库和配套密钥一起保留。新设备授权时记录该身份及服务器签名的入口列表，重连后更新。先添加新入口，保留至少一个设备已知的入口，待设备上线后再移除旧地址。单纯变更域名的 DNS 指向时保持同一域名和有效的 HTTPS 证书即可。使用内置 TURN 时同步更新公网地址及中继地址。

如果设备离线期间所有已知入口都已下线，运行 `agentbot device set-server --server https://work.example.net`。客户端会验证服务器身份及原有授权，验证通过后更新地址，运行中的服务会立即重新连接，无需重启。身份不符或授权失效时不写入。可用 `agentbot device status` 在线检查。

## Caddy 自动申请和续期 HTTPS

- tls.mode=acme：默认使用 Let's Encrypt，Caddy 自动申请、续期和加载 HTTPS 证书。IP 自动请求 shortlived profile，域名使用正常 ACME。入站 TCP 443 必须到达本机 Caddy，支持 TLS-ALPN-01 验证；不需要开放 80。域名的 A/AAAA 记录必须正确，不要让另一层代理截获证书验证流量。
- Caddy 的 /data 和 /config 绑定到部署目录的 data/gateway、data/gateway-config。ACME 账户、证书和续期状态随服务重启/升级保留，不需要额外 certbot 或定时重启任务。运行期间须保持 ACME 出站网络可用和系统时间正确，关注 gateway 日志中的续期错误；IP 短期证书尤其依赖持续自动续期。
- tls.mode=provided：先把完整证书链和私钥放入部署目录的 tls/fullchain.pem、tls/privkey.pem，再 init/up。校验证书有效期、域名/IP 和私钥匹配。最终健康检查使用系统可信根；私有 CA 必须由操作者事先安全地加入系统信任。支持自定义 HTTPS 端口。此模式续期由外部流程负责，替换证书后执行 up。
- tls.mode=internal：仅供隔离验收，使用本地 CA。不适合作为陌生用户直接访问的公网站点。不会自动加入系统信任，也不会关闭 TLS 校验。
- tls.staging=true：用于 ACME 签发调试。staging 证书不受系统信任，因此公网 HTTPS 健康检查会失败；正式验收应恢复 false。

服务器安全组/防火墙仅放行 SSH、公众 HTTPS，以及实际启用的 TURN 端口。8790 管理 API、8791 Admin、8787 Cloud 均只监听容器共享网络空间的回环地址，不发布到宿主机。

## 管理后台通过 SSH 隧道访问

链路为浏览器 HTTPS → SSH 隧道 → 服务器 Unix Socket → Caddy → Admin。管理入口在服务器上不监听或发布 TCP 9444；Caddy 仅在 /run/agentbot-admin/admin.sock 上提供管理 HTTPS，这个目录绑定到宿主机 /var/lib/agentbot-access/<project>/。公网 HTTPS 仍发布配置的公网端口。后台应用和签名管理 API 仅监听共享容器网络空间的回环地址。

admin.sshUsers 指定允许连接 Socket 的现有 Linux SSH 用户，和网页管理员邮箱是两套身份。CLI init 可重复传入 --admin-ssh-user；使用 sudo 执行 CLI 初始化、且未显式指定用户时，默认使用 SUDO_USER。使用 JSON 初始化则以 JSON 为准；空列表表示只允许 root，不会因此开启 SSH root 登录。脚本不创建 SSH 账号、不配置登录密钥，也不修改 sshd 配置。

每个部署创建独立的 ab-admin-<project-hash> 系统组，并同步该组的成员。Socket 目录由 root 持有，权限 2750；Socket 为 root:专用组、0660。SSH 用户只能连接，不能替换 Socket；数据库、私钥和 bootstrap 凭据目录仍为 root 私有。部署工具拒绝接管已有的无归属目录或系统组。目录位于持久化的 /var/lib 下，避免服务器重启后 /run 中宿主目录消失；Caddy 重建监听 Socket。

在服务器上生成客户端命令：

~~~sh
sudo sh deploy.sh tunnel --directory /opt/agentbot --ssh-target admin@203.0.113.10
# 在自己的电脑上运行它打印的命令，例如：
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -L 127.0.0.1:9444:/var/lib/agentbot-access/agentbot-public/admin.sock admin@203.0.113.10
~~~

默认访问地址为 https://localhost:9444。管理站点和公网站点使用不同主机名，隔离 Cookie，并保留 HTTPS、MFA、CSRF 和签名调用。admin.port 是客户端转发端口及浏览器 origin 的组成部分，不是服务器监听端口。转发端口必须与配置一致；若本机端口冲突，修改 admin.port 并执行 up。

如需从另一台设备访问 SSH 客户端电脑，设置 admin.origin 为该电脑的实际 HTTPS 地址，例如 https://192.168.1.8:9444，并将 admin.tunnelBindAddress 设为 0.0.0.0。执行 up 后重新生成 tunnel 命令。初次初始化也可使用 --admin-origin 和 --admin-bind-address。0.0.0.0 只表示本机监听所有 IPv4 网卡；浏览器必须使用 admin.origin。访问电脑需要信任管理 CA，路由和客户端电脑的防火墙需要允许该端口。管理账号的密码、MFA 和请求来源校验保持启用，服务器仍不开放管理 TCP 端口。IP 变化时同步更新 origin 并执行 up；可使用解析到客户端电脑的稳定主机名减少配置变动。

部署工具把 Caddyfile 转换为原生 caddy.json，并为管理 Socket 单独设置默认 TLS 主机名，确保浏览器以 IP 访问、不发送 SNI 时仍取得正确证书。公网监听器的证书选择保持独立。

SSH 使用正常的主机密钥验证。允许的 SSH 用户可通过可信的 SSH/SCP 渠道读取 /var/lib/agentbot-access/<project>/admin-root.crt；这只是管理 HTTPS 的公开根证书，权限 0440，不含私钥。核对证书 SHA-256 指纹后，在访问电脑/浏览器中显式信任它，再打开管理页面。不要关闭 TLS 证书校验。bootstrap 文件仍保存在私有 exports/admin-bootstrap.json，需要部署操作者通过安全渠道交付管理员。

服务端需允许 AllowStreamLocalForwarding local（或 yes），并保留 AllowTcpForwarding local（或 yes）：部分 OpenSSH 版本共享两种转发的授权状态，设置 AllowTcpForwarding no 也会阻止 Socket 转发。DisableForwarding、authorized_keys 的 no-port-forwarding/restrict、受限 PermitOpen 规则也可能阻断此链路。Socket 文件权限限制可连接者；脚本不修改服务器现有 SSH 策略。客户端默认监听 127.0.0.1，通过 admin.tunnelBindAddress 显式配置其他地址。

改变 admin.sshUsers 后执行 up。Linux 的已登录进程会保留旧附加组，删除访问者时还必须结束该用户已有的 SSH 会话/隧道，并撤销对应 SSH 凭据；脚本不会终止其他人的会话。新建 SSH 连接会使用更新后的成员列表。

## 常用配置

| 字段 | 作用 / 默认值 |
| --- | --- |
| project | Docker Compose 项目标识，默认 agentbot-public；初始化部署后禁止改名 |
| additionalOrigins | 额外的同端口 HTTPS 入口数组，默认为空 |
| origin、bindAddress | 公网 HTTPS 地址；宿主监听 IP 默认 0.0.0.0，支持指定 IPv4/IPv6 |
| tls.mode、tls.email、tls.staging | ACME / 自备证书 / 隔离测试 CA，联系邮箱、ACME 测试环境 |
| admin.email、admin.port | 首次创建管理员邮箱；客户端隧道端口默认 9444，服务器不监听此端口。改邮箱配置不会重置已有管理员 |
| admin.origin、admin.tunnelBindAddress | 浏览器使用的精确 HTTPS 管理地址及 SSH 客户端监听 IP；默认 https://localhost:9444 和 127.0.0.1；origin 端口必须与 admin.port 一致 |
| admin.sshUsers | 允许访问管理 Socket 的现有 Linux SSH 用户数组；默认空，仅 root 可连接 |
| admin.allowServiceRestart | 是否允许管理员通过受签名保护的 API 重启 Cloud，默认 true |
| accounts.enabled | 是否启用邮箱密码账户，默认 true；关闭时必须配置 OIDC |
| accounts.registration、accounts.invitations | 注册 open/closed，是否必须邀请码；默认 open、true |
| recovery.handshakesPerSecond、handshakeBurst、maxConcurrentHandshakes | 设备验证、设备连接和 RTC 协商的每秒准入、突发及并发上限，默认 20 / 20 / 32 |
| recovery.requestsPerSecond、requestBurst | 浏览器会话及设备工作台请求的每秒准入与突发上限，默认 100 / 100 |
| oidc.issuer、oidc.clientId、oidc.clientSecretFile | 可选 OIDC；secretFile 指向 secrets/ 下的私有文件，不直接写入 JSON |
| webrtc.enabled、webrtc.policy、webrtc.stunUrls | WebRTC 开关、all/relay、可选 STUN 地址；relay 必须配置 TURN |
| webrtc.turn.mode | disabled / embedded / external，默认 disabled |
| webrtc.turn.publicAddress、relayAddress | 内置 TURN 的公网 IPv4 和实际宿主网卡 IPv4（云 NAT 场景不同） |
| webrtc.turn.port、minPort、maxPort | TURN TCP/UDP 监听 3478，UDP 中继范围 49160–49179 |
| webrtc.turn.urls、secretFile | 外部 TURN URL 数组和 REST 共享密钥文件（32–512 字符），必须由服务端支持短期凭据 |
| webrtc.turn.ttlSeconds、userQuota、totalQuota、maxBytesPerSecond | 短期凭据寿命、内置 TURN 配额与带宽限制 |
| resources.cloudMiB、adminMiB、gatewayMiB、turnMiB | 容器内存限制，默认 256 / 192 / 128 / 64 MiB |
| resources.pids、logs.maxSizeMiB、logs.maxFiles | 进程上限 128；每容器日志默认最多 3 × 10 MiB |

内置 TURN 使用 Linux host network，正确处理 UDP 和 external-ip 公网/私网映射，不允许中继到内部网络。只有需要穿透复杂网络时才启用；它用短期 REST 凭据而非开放匿名中继。客户端到 TURN 的 UDP/TCP 传输仍承载 WebRTC 的 DTLS 加密内容。需要 TURN TLS 时使用配置好的外部 turns: 服务。

邮箱服务商校验与默认邀请码策略由应用实现。OIDC 指向现有可信身份服务；这不是新增 GitHub 原生 OAuth 登录实现。前端和本机 Agent 的登录/设备授权仍遵循现有流程：agentbot login --server https://公网地址。云端设备绑定不改变本机直连免登录工作台。

## 配置变更、升级与备份

~~~sh
# 编辑 settings.json 后
sudo sh deploy.sh validate --directory /opt/agentbot
sudo sh deploy.sh up --directory /opt/agentbot
# 修改已持久化的注册/邀请策略时显式应用；保留维护模式
sudo sh deploy.sh apply-policy --directory /opt/agentbot
sudo sh deploy.sh status --directory /opt/agentbot
sudo sh deploy.sh logs --directory /opt/agentbot --service cloud --tail 100
sudo sh deploy.sh backup --directory /opt/agentbot
~~~

注册和邀请码策略初始化后保存在 SQLite，up 不覆盖管理后台已修改的策略；apply-policy 才会把配置中的这两项应用到当前服务。维护模式不会被清除。添加入口或仅调整主入口顺序时可直接更新。下线已有入口前先核实设备有其他可用地址，再显式传入 --allow-origin-change。

升级时解包新的部署包，从新目录执行 up，指向原有 /opt/agentbot。工具先做 SQLite 在线一致性快照与私密归档，再按需更新服务。每个服务的配置指纹包含镜像、Compose 配置、只读挂载的配置/密钥/自备证书内容，不包含可写数据库与证书缓存。相同内容重新生成文件不会触发重建；无变化的 up 保留容器 ID 和启动时间。首次启用指纹会更新容器标签。

仅应用镜像更新时重建 Cloud 和 Admin（两者共用应用镜像），保留 Caddy 与 TURN；仅 Cloud 配置变化时只重建 Cloud。网关镜像或配置变化时，Cloud/Admin 因共享网关网络空间必须一起重建；TURN 独立更新。up 还检查运行中的实际网络空间：网关异常退出再启动可能留下仍在旧空间运行的 Cloud/Admin，仅重建这些失联服务来恢复连接。更换服务会短暂中断它承载的连接。SQLite 仅支持单 Cloud 写入实例，不要横向启动多个写入副本。

设备、页面初始化、事件流、WebRTC 与终端采用带随机抖动的指数退避，遵守 429/503 的 Retry-After 并在该等待时间后增加随机延迟。连续失败的随机窗口最大 15–30 秒；连接稳定 30 秒后才重置，避免短暂连上就再次集中重试。服务端使用常量内存的令牌桶及握手并发限制，超额请求直接返回 503 和等待时间，不积压无限队列。上表的 recovery 配置可按服务器容量调整。

Caddy 覆盖 X-AgentBot-Client-IP 为实际 TCP 客户端地址，Cloud 仅信任配置中的回环代理地址，防止所有用户共享代理 IP 的限流配额或伪造转发头。自定义反向代理时，必须同步配置 cloud.yaml 的 trustedProxies，并由可信代理覆盖该单值 IP 头；直接监听模式默认不信任转发头。

每次升级先运行 npm run build:public，上传新归档及其 .sha256 文件并校验，再从新发布目录执行 validate、up 和 check。不能只在旧发布目录执行 up：旧目录仍指向旧镜像。保留旧发布目录和升级前备份，检查通过后再更新服务器上固定发布路径的运维入口。

### 延迟清理旧版本

为每个部署使用独立的发布根目录，与持久化目录分开。例如把归档和校验文件直接上传至 `/opt/agentbot-releases/<UTC时间戳>/upload/`，校验后以 `tar --no-same-permissions --no-same-owner` 解包至它的上级目录。包目录为 `/opt/agentbot-releases/<UTC时间戳>/agentbot-public-<版本>-<同一时间戳>-amd64/`，时间戳来自包名，例如 `20261227T063445Z`。发布目录只允许受信任的部署用户写入。不要在 /tmp 或用户主目录再存一份。

在上述包目录首次执行 `sudo sh deploy.sh up --directory /opt/agentbot --retain-releases` 启用。后续普通 `up` 自动沿用，无需重复传参。只有 Compose 和包内 HTTPS 检查成功后才记录本次发布。当前版和此前两个成功版本完整保留，超出范围的版本再保留一个成功发布周期。依次部署 A、B、C、D 后仍保留四版，E 成功后才删除 A 的解包目录、上传归档及校验文件；失败或重复部署同一包不会触发清理。只回收淘汰包中无标签、无容器引用且保留版本不再使用的应用镜像，不做全局 Docker 清理。

记录保存在持久化目录的 `release-retention.json`。启用前的旧包、失败的上传和未登记目录不会自动纳入；不要按时间猜测上一次成功版本。备份、数据库、证书和密钥独立保留。遇到 `retention incomplete` 请检查发布目录、清单和固定入口，清理异常不会重启服务或回滚数据库。需要停用时，在没有部署运行时将该记录移出持久化目录并妥善保留。

账号登录会话与设备绑定持久化在数据库中；保持原部署目录、origin 和密钥时，正常升级无需重新注册或重新绑定，尚未到期且未被撤销的登录继续有效。浏览器的 WebSocket、事件流和 WebRTC/TURN 连接需要重新建立；页面会尝试恢复，必要时刷新。只读请求可有限回退，发送消息、文件上传和终端输入不会自动重放，遇到断线先核对是否已成功。当前部署没有滚动升级和自动回滚，不保证零断线。

云端重建不停止本机正在执行的 Agent 任务，本机保存的任务历史与项目文件也不在云端容器内。本机 AgentBot 更新是独立操作：npm 安装使用 agentbot update；源码或 npm link 安装完成构建后通过 agentbot server restart 安排安全重启。安全重启等待任务、最终消息投递和正在执行的终端命令；本机重启期间直连工作台也会断开，终端 Shell 不跨重启保留。

备份位于 backups/，归档包括 SQLite 在线快照、配置、密钥及网关证书状态，权限 0600。Socket 文件和系统组不作为数据备份，恢复时由部署工具根据配置重建。两个数据库的快照各自一致，但不提供跨数据库同一时刻事务；Caddy 证书缓存是运行时文件副本。备份应加密转移到独立存储并定期验证恢复。恢复时先 down，使用匹配的发布包，将快照恢复为 data/cloud/cloud.sqlite 和 data/admin/admin.sqlite，同时恢复 secrets/、配置、证书状态和原文件权限；不要把活跃的 SQLite WAL 拼到恢复的快照上。down 不删除数据。工具不自动执行破坏性回滚或数据库降级。

用户和管理员密码统一使用 scrypt N=32768、r=8、p=3，主要工作内存约 32 MiB；48 MiB maxmem 是含开销的上限。每进程最多并发两个哈希，超出返回 429。容器仍需要额外的 Node、连接和数据库内存，不能把整个服务限制为 32 MiB。哈希记录算法参数，未引入旧草稿密码格式兼容逻辑；旧开发数据不能直接作为新密码格式的验收数据。

不要发布整个部署目录、私钥或 bootstrap 文件。正式公网证书签发取决于公网路由和 CA 服务；使用 internal 模式通过隔离测试不代表已经完成公网签发验收。

邀请码再次查看功能使用云数据库旁的 cloud.sqlite.invitations.key 加密密钥。公网备份将它保存为 backups/cloud.sqlite.invitations.key；恢复时连同数据库放回 data/cloud/，保持文件名和仅服务用户可读权限。已有加密邀请码而密钥丢失时，服务会拒绝启动，须恢复原密钥。
