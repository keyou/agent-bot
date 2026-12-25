import { failureMessage } from './TransportError.js';

/** Browser observations only. No SDP, ICE credentials or peer addresses are retained. */
export class ConnectionState {
  constructor(mode) {
    this.value = { mode, rtc: 'idle', retries: 0, fallbacks: 0, events: { state: 'idle' } };
    this.listeners = new Set();
  }
  update(patch) {
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener(this.value);
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  failure(error, source) {
    this.update({ lastFailure: { at: Date.now(), source, code: error?.code || error?.name || 'network', message: failureMessage(error) } });
  }
}

export function selectedRtcPath(report) {
  const values = [...report.values()];
  const transport = values.find(value => value.type === 'transport' && value.selectedCandidatePairId);
  const pair = transport ? report.get(transport.selectedCandidatePairId)
    : values.find(value => value.type === 'candidate-pair' && value.state === 'succeeded' && (value.selected || value.nominated));
  if (!pair || pair.state !== 'succeeded') return;
  const local = report.get(pair.localCandidateId), remote = report.get(pair.remoteCandidateId);
  if (!local?.candidateType || !remote?.candidateType) return;
  const relay = local.candidateType === 'relay' ? local : remote.candidateType === 'relay' ? remote : undefined;
  return { kind: relay ? 'turn' : 'p2p', localType: local.candidateType, remoteType: remote.candidateType,
    protocol: local.protocol, relayProtocol: relay?.relayProtocol,
    rtt: Number.isFinite(pair.currentRoundTripTime) ? Math.round(pair.currentRoundTripTime * 1000) : undefined, at: Date.now() };
}

export function requestBars(ms) {
  if (!Number.isFinite(ms)) return 0;
  return ms < 100 ? 4 : ms < 300 ? 3 : ms <= 800 ? 2 : 1;
}

const time = at => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
const phases = { idle:'尚未协商', negotiating:'正在协商', connected:'已连接', reconnecting:'等待重连', suspended:'页面已暂停', unavailable:'当前不可用', offline:'浏览器已离线' };
export function connectionDetails(value) {
  const cloud = value.mode === 'cloud', path = value.path;
  const rtc = value.rtc === 'connected';
  const secure = globalThis.location?.protocol === 'https:';
  const webTransport = secure ? 'HTTPS / WSS · TLS 加密' : 'HTTP / WebSocket · 未加密';
  const rtcRoute = path?.kind === 'turn' ? 'WebRTC · TURN 中继' : path?.kind === 'p2p' ? 'WebRTC · P2P 直连' : 'WebRTC · 正在确认路径';
  const rtt = rtc && Number.isFinite(path?.rtt) ? ' · '+path.rtt+'ms' : '';
  const routes = {local:'本机直连 · '+webTransport,relay:'云端转发 · '+webTransport,webrtc:rtcRoute+' · DTLS 加密'+rtt};
  const dataPath = !cloud ? 'local' : rtc ? 'webrtc' : 'relay';
  const events = value.events;
  const eventState = { idle:'尚未连接', connecting:'正在连接', online:'已连接', switching:'正在切换通道', reconnecting:'正在重连', closed:'已关闭' }[events.state] || events.state;
  const eventPath = routes[events.path];
  const shared = events.state === 'online' && events.path === dataPath;
  const lines = shared ? ['通信链路：'+routes[dataPath]]
    : ['数据链路：'+routes[dataPath],'消息链路：'+eventState+(eventPath ? ' · '+eventPath : '')];
  const request = value.lastRequest;
  if (request) {
    const kbps = request.bytesPerSecond / 1024;
    const speed = Number.isFinite(kbps) ? ' · '+(kbps < 0.1 ? '<0.1' : kbps < 1 ? kbps.toFixed(1) : Math.round(kbps))+' KB/s' : '';
    lines.unshift('请求延迟：'+request.ms+' ms'+speed);
  }
  if (value.compatibility) {
    const contract = value.compatibility;
    lines.push(contract.state === 'compatible' ? '通信协议：v'+contract.version+' · 兼容'+(contract.hostVersion ? ' · '+contract.hostVersion : '') : contract.message);
  }
  if (value.lastHeartbeatAt) lines.push('最近心跳：'+time(value.lastHeartbeatAt));
  if (cloud) {
    if (!rtc) lines.push('WebRTC：'+(phases[value.rtc] || value.rtc)+(value.stage ? ' · '+value.stage : ''));
    if (value.retryAt) lines.push('下次重连：'+time(value.retryAt)+' · 第 '+value.retries+' 次');
    if (value.fallbacks) lines.push('只读请求回退：'+value.fallbacks+' 次');
    if (value.lastConnectedAt) lines.push('最近建连：'+time(value.lastConnectedAt));
  }
  if (value.lastFailure) lines.push('最近异常：'+time(value.lastFailure.at)+' · '+value.lastFailure.source+' · '+value.lastFailure.message);
  return lines.join('\n');
}
