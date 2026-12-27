import { retryAfterMs } from '../../src/protocol/RetryPolicy.js';
export class WorkspaceConnectionError extends Error {
  constructor(message, {status, retryable = false, code = 'workspace', retryAfterMs = 0} = {}) {
    super(message); this.name = 'WorkspaceConnectionError';
    this.status = status; this.retryable = retryable; this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export function connectionError(status, headers, code) {
  if (status === 403 && code === 'direct_access_denied') {
    return new WorkspaceConnectionError('当前设备无法直连工作台',{status,code});
  }
  const retryable = status === 408 || status === 429 || status >= 500;
  const message = status === 401 ? '登录已过期，请重新登录后继续使用工作台。'
    : status === 403 ? '当前账号无权访问此设备，授权可能已撤销。请选择有权访问的设备。'
    : status === 404 ? '设备或工作台已不可用，请检查设备是否仍与当前账号关联。'
    : status === 426 ? '工作台协议已变更，请刷新公网页面或更新本机 AgentBot。'
    : !retryable ? '工作台连接被拒绝（HTTP '+status+'），请刷新页面后重试。'
    : status === 429 ? '服务器请求过多（HTTP 429），请稍后重试。'
    : status === 408 || status === 504 ? '连接请求超时（HTTP '+status+'）。'
    : '服务暂时不可用（HTTP '+status+'），设备或云端服务可能尚未就绪。';
  return new WorkspaceConnectionError(message,{status,retryable,retryAfterMs:retryAfterMs(headers?.get('retry-after'))});
}
