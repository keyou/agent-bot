const messages = {
  closed: 'WebRTC 数据通道已断开',
  unavailable: 'WebRTC 数据通道暂不可用',
  timeout: 'WebRTC 请求超时',
  protocol: 'WebRTC 数据帧校验失败',
  backpressure: 'WebRTC 发送缓冲区已满',
  cancelled: '设备取消了请求',
  expired: 'WebRTC 连接授权已到期',
  network: '网络请求失败',
};

export class TransportError extends Error {
  constructor(code, options) {
    super(messages[code] || messages.network, options);
    this.name = 'TransportError'; this.code = code;
    this.retryable = ['closed','unavailable','timeout','protocol','backpressure','cancelled','expired'].includes(code);
  }
}

export function failureMessage(error) {
  if (error?.name === 'WorkspaceConnectionError') return error.message;
  if (error instanceof TransportError) return error.message;
  if (error?.name === 'TimeoutError') return '请求超时';
  if (error?.name === 'AbortError') return '请求已取消';
  return '网络请求失败';
}
