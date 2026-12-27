import { reconnectDelay } from '../../src/protocol/RetryPolicy.js';
import { failureMessage } from '../transport/TransportError.js';
import { connectionError } from '../protocol/ProtocolError.js';
const actions = {
  login: {id:'login',label:'重新登录'},
  devices: {id:'devices',label:'切换设备'},
  retry: {id:'retry',label:'立即重连'},
  refresh: {id:'refresh',label:'刷新页面'},
};

/** Recovery policy shared by startup, the connection notice and the locked task pane. */
export function workspaceRecovery(error, {cloud = false, online = true} = {}) {
  const status = error?.status;
  let title, reason, available;
  const retryable = error?.retryable !== false && (!status || connectionError(status).retryable);
  if (status === 401) {
    title = cloud ? '登录已过期' : '本机工作台会话已失效';
    reason = cloud ? connectionError(401).message : '请刷新页面，重新建立本机工作台会话。';
    available = cloud ? ['login'] : ['refresh'];
  } else if (status === 403) {
    const server = !cloud && error.code === 'direct_access_denied' && globalThis.document?.body?.dataset?.cloudServer;
    if (server) {
      const href = new URL('/#workspace',server).href;
      return {
        title:'当前设备无法直连工作台',
        reason:'请在线登录并选择目标电脑。若列表中没有它，请先在那台电脑上执行 agentbot login。',
        retryable:false, actions:[{id:'login',label:'在线登录',href}],
      };
    }
    title = '无权访问工作台';
    reason = cloud ? connectionError(403).message : '当前地址没有本机访问权限，请使用允许直连的地址。';
    available = cloud ? ['devices'] : ['refresh'];
  } else if (status === 404) {
    title = '工作台不可用';
    reason = cloud ? connectionError(404).message : '工作台地址已不可用，请从本机 AgentBot 重新打开工作台。';
    available = cloud ? ['devices'] : ['refresh'];
  } else if (status === 426 || error?.code === 'incompatible') {
    title = '工作台版本不兼容';
    reason = '请刷新页面获取最新工作台；若仍无法连接，请更新本机 AgentBot。';
    available = ['refresh'];
  } else if (!retryable) {
    title = '无法连接工作台';
    reason = status ? connectionError(status).message : '连接无法恢复，请刷新页面后重试。';
    available = ['refresh'];
  } else {
    title = online ? '连接已断开' : '网络已断开';
    reason = !online ? '浏览器已离线，请检查当前设备的网络连接。'
      : status ? connectionError(status).message
      : error?.name === 'WorkspaceConnectionError' ? error.message
      : ['TransportError','TimeoutError'].includes(error?.name) ? failureMessage(error)
      : '实时连接已中断，暂时无法确定具体原因。';
    available = ['retry','refresh'];
  }
  return {title, reason, retryable:available.includes('retry'), actions:available.map(id => actions[id])};
}

export async function retryWorkspaceConnection(connect, onRetry, signal, retryControl) {
  let attempts = 0;
  while (true) {
    signal?.throwIfAborted();
    try { return await connect(); }
    catch (error) {
      signal?.throwIfAborted();
      if (error.retryable === false || error.status && !connectionError(error.status).retryable) throw error;
      const delay = reconnectDelay(attempts++,error.retryAfterMs);
      const retryNotBefore = Date.now()+(error.retryAfterMs || 0);
      onRetry?.(error, attempts);
      await new Promise((resolve,reject) => {
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort',cancel); retryControl?.removeEventListener('retry',retry); };
        const finish = () => { cleanup(); resolve(); };
        const retry = () => { clearTimeout(timer); timer = setTimeout(finish,Math.max(0,retryNotBefore-Date.now())); };
        const cancel = () => { cleanup(); reject(signal.reason); };
        let timer = setTimeout(finish,delay);
        signal?.addEventListener('abort',cancel,{once:true});
        retryControl?.addEventListener('retry',retry);
      });
    }
  }
}
