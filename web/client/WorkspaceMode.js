import { WORKSPACE_LOOPBACK_CHECK } from '../../src/protocol/WorkspaceContract.js';

// A remote browser's localhost is not necessarily the device serving this Workspace.
export async function workspaceModeTarget(sessions, online, signal) {
  if (!sessions?.csrf) return { reason: '工作台尚未连接，请连接后重试。' };
  const result = await sessions.fetch('/connection-mode', { signal, timeout: 4000 });
  if (result.reason) return { reason: result.reason };
  if (!online) {
    const target = new URL(result.online);
    if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
        || target.username || target.password || target.pathname !== '/workspace'
        || !target.searchParams.get('device') || !target.searchParams.get('profile')) {
      return { reason: '在线工作台地址无效，请检查设备注册状态。' };
    }
    return { target };
  }
  const target = new URL(result.local);
  if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
      || target.username || target.password || target.search || target.hash
      || !target.pathname.endsWith('/workspace') || !result.instance) {
    return { reason: '设备没有提供有效的本机直连地址。' };
  }
  try {
    const response = await fetch(new URL(WORKSPACE_LOOPBACK_CHECK, target), {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    });
    if (response.ok && await response.text() === result.instance) return { target };
    return { reason: '本机工作台与当前在线设备不一致，无法切换。' };
  } catch {
    return { reason: '无法连接本机工作台。请在运行 AgentBot 的电脑上打开，并允许浏览器访问本地网络。' };
  }
}
