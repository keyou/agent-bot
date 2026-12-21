export function setupDeviceRegistrationGuide() {
  const command = 'agentbot login --server "' + window.location.origin + '"';
  const commands = document.getElementById('device-registration-commands');
  const prompt = document.getElementById('device-registration-prompt');
  commands.textContent = [
    '# 首次使用时初始化；已初始化可跳过',
    'agentbot init --skip-feishu',
    '',
    '# 注册当前电脑，打开输出的链接并完成授权',
    command,
    '',
    '# 授权成功后启动服务并检查状态',
    'agentbot server start',
    'agentbot device status',
    'agentbot server status',
  ].join('\n');
  prompt.textContent = [
    '请帮我把运行你的这台电脑注册到 AgentBot：' + window.location.origin,
    '',
    '1. 检查 Node.js（需要 22 或更高版本）以及 agentbot --help，确认客户端支持 login --server。若命令不存在，说明需要安装支持设备登录的客户端，先报告缺少的条件。',
    '2. 检查已有配置和 agentbot device status；已有效注册到这个站点时复用现有注册。仅在首次使用时运行 agentbot init --skip-feishu，按提示配置本机已安装并登录的 Codex 或 TraeX。保留现有 Profile 和配置，不使用 --reset。',
    '3. 需要注册时运行：' + command,
    '   保持命令运行，把输出的授权链接、设备名称和密钥指纹交给我。我会在浏览器核对账号并授权；在另一台电脑或手机上打开时选择“在其他设备上授权”。等命令确认成功后再继续。',
    '4. 执行 agentbot server start、agentbot device status 和 agentbot server status。登录会为已运行的服务安排安全重启，等待它生效，不强制中断任务。',
    '5. 确认 device status 的 valid 为 true、server 与目标站点一致，并在我的设备页面显示在线。报告设备名称、设备 ID 和检查结果；若仍离线，继续排查连接原因，不把凭据存在当作注册成功。',
  ].join('\n');
  for (const [id, source, label] of [['copy-device-commands', commands, '命令'], ['copy-device-prompt', prompt, 'Prompt']]) {
    const button = document.getElementById(id), status = document.getElementById(id + '-status');
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(source.textContent);
        status.textContent = label + '已复制';
      } catch {
        const range = document.createRange(); range.selectNodeContents(source);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
        status.textContent = '请复制已选中的' + label;
      }
    };
  }
}
