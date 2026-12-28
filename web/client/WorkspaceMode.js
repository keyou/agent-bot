const handoffKey = 'agentbot-local';
const validInstance = value => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);

// A remote browser's localhost is not necessarily the device serving this Workspace.
export async function workspaceModeTarget(sessions, online, signal) {
  if (!sessions?.csrf) return { reason: '工作台尚未连接，请连接后重试。' };
  const result = await sessions.fetch('/connection-mode', { signal, timeout: 4000 });
  const display = { deviceName: typeof result.deviceName === 'string' ? result.deviceName.trim() : '',
    deviceNumber: /^D\d{8}$/u.test(result.deviceNumber) ? result.deviceNumber : undefined };
  if (result.reason) return { ...display, reason: result.reason };
  if (!online) {
    const target = new URL(result.online);
    if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
        || target.username || target.password || target.pathname !== '/workspace'
        || !target.searchParams.get('device') || !target.searchParams.get('profile')) {
      return { ...display, reason: '在线工作台地址无效，请检查设备注册状态。' };
    }
    return { ...display, target };
  }
  const target = new URL(result.local);
  if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
      || target.username || target.password || target.search || target.hash
      || !target.pathname.endsWith('/workspace') || !validInstance(result.instance)) {
    return { ...display, reason: '设备没有提供有效的本机直连地址。' };
  }
  return { ...display, target, instance: result.instance };
}

// The online page never probes localhost. Fragments stay out of the HTTP request.
export function localWorkspaceLink({ target, instance }, task) {
  const url = new URL(target);
  const fragment = new URLSearchParams({ [handoffKey]: instance });
  if (task) fragment.set('task', task);
  url.hash = fragment.toString();
  return url.href;
}

export function acceptLocalHandoff(instance) {
  if (!location.hash.startsWith('#' + handoffKey + '=')) return true;
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const matches = validInstance(instance) && fragment.getAll(handoffKey).length === 1
    && fragment.get(handoffKey) === instance;
  url.search = '';
  // Keep a failed handoff blocked on reload, without retaining the task or instance.
  url.hash = matches ? '' : handoffKey + '=invalid';
  const task = fragment.get('task');
  if (matches && task) url.searchParams.set('task', task);
  history.replaceState(null, '', url);
  return matches;
}
