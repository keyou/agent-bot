/** RTC setup is an adapter lifecycle, not part of the Workspace client. */
import { MultiplexConnection } from '../protocol/MultiplexConnection.js';
import { ProtocolSocket } from '../protocol/ProtocolSocket.js';
import { DataChannelTransport } from './DataChannelTransport.js';
import { selectedRtcPath } from './ConnectionState.js';
import { TransportError } from './TransportError.js';
import { reconnectDelay } from '../../src/protocol/RetryPolicy.js';
import { connectionError } from '../protocol/ProtocolError.js';
import { rtcDescriptionSchema, RTC_CHANNEL, RTC_SETUP_TIMEOUT_MS } from '../../src/protocol/WebRtcProtocol.js';

export async function connectRtc(adapter, onClose, signal) {
  if (typeof RTCPeerConnection !== 'function') return;
  const abort = new AbortController(); let peer;
  const cancel = () => { abort.abort(signal?.reason); peer?.close(); };
  if (signal?.aborted) return;
  signal?.addEventListener('abort', cancel, {once:true});
  const timer = setTimeout(() => {abort.abort(new TransportError('timeout')); peer?.close();},RTC_SETUP_TIMEOUT_MS);
  const request = (options) => adapter.http.fetch('/connection',{...options,signal:abort.signal});
  adapter.connection.update({rtc:'negotiating',stage:'读取连接配置',retryAt:undefined,path:undefined});
  try {
    await adapter.revalidate?.();
    if (abort.signal.aborted) throw abort.signal.reason;
    const configuration = await request();
    if (!configuration.ok) {
      if ([401,403,404].includes(configuration.status)) adapter.blocked = true;
      throw connectionError(configuration.status,configuration.headers);
    }
    const settings = await configuration.json();
    peer = new RTCPeerConnection({iceServers:settings.iceServers,iceTransportPolicy:settings.policy,bundlePolicy:'max-bundle'});
    adapter.connection.update({stage:'收集网络候选'});
    const channel = peer.createDataChannel(RTC_CHANNEL,{ordered:true});
    const opened = new Promise((resolve,reject) => {
      channel.addEventListener('open',resolve,{once:true}); channel.addEventListener('close',() => reject(new TransportError('closed')),{once:true});
      abort.signal.addEventListener('abort',() => reject(abort.signal.reason),{once:true});
    }); opened.catch(() => {});
    await peer.setLocalDescription(await peer.createOffer());
    if (peer.iceGatheringState !== 'complete') await new Promise((resolve,reject) => {
      const changed = () => {if (peer.iceGatheringState === 'complete') {peer.removeEventListener('icegatheringstatechange',changed); resolve();}};
      peer.addEventListener('icegatheringstatechange',changed);
      abort.signal.addEventListener('abort',() => {peer.removeEventListener('icegatheringstatechange',changed); reject(abort.signal.reason);},{once:true}); changed();
    });
    adapter.connection.update({stage:'交换协商信息'});
    const response = await request({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(peer.localDescription)});
    if (!response.ok) {
      if ([401,403,404].includes(response.status)) adapter.blocked = true;
      throw connectionError(response.status,response.headers);
    }
    const answer = await response.json(), description = rtcDescriptionSchema.parse(answer.description);
    if (description.type !== 'answer' || answer.scope.expiresAt <= Date.now()) throw new TransportError('expired');
    adapter.connection.update({stage:'等待数据通道'});
    await peer.setRemoteDescription(description); await opened;
    let statsTimer, sampling = false;
    const connection = new MultiplexConnection(new DataChannelTransport(peer,channel),answer.scope,error => {
      clearInterval(statsTimer);
      if (adapter.channel !== connection) return;
      adapter.channel = undefined;
      adapter.connection.update({rtc:'reconnecting',path:undefined,stage:undefined});
      if (error?.name !== 'AbortError') adapter.connection.failure(error,'WebRTC 连接');
      onClose?.();
    });
    adapter.channel = connection;
    adapter.connection.update({rtc:'connected',stage:undefined,retryAt:undefined,retries:0,lastConnectedAt:Date.now()});
    const sample = async () => {
      if (sampling || connection.closed || document.hidden) return;
      sampling = true;
      try {
        const path = selectedRtcPath(await peer.getStats());
        if (adapter.channel === connection && !connection.closed) adapter.connection.update({path});
      } catch { /* Unavailable statistics do not imply a failed connection. */ }
      finally { sampling = false; }
    };
    statsTimer = setInterval(sample,5000); void sample();
    return connection;
  } catch (error) {
    peer?.close();
    if (error?.retryable === false) adapter.blocked = true;
    adapter.retryAfterMs = error?.retryAfterMs || 0;
    if (!signal?.aborted) {
      adapter.connection.failure(error,'WebRTC 协商');
      adapter.connection.update({rtc:adapter.blocked ? 'unavailable' : 'reconnecting',stage:undefined,path:undefined});
    }
  }
  finally {clearTimeout(timer); signal?.removeEventListener('abort', cancel);}
}

/** Restore the transport with bounded backoff. Request replay belongs to the SDK's read policy. */
export function maintainRtc(adapter) {
  if (typeof RTCPeerConnection !== 'function') { adapter.connection.update({rtc:'unavailable'}); return; }
  let stopped = false, suspended = false, connecting = false, failures = 0, timer, pending, connectedAt;
  const schedule = () => {
    clearTimeout(timer); timer = undefined;
    if (stopped || suspended || adapter.blocked || adapter.channel?.available) return;
    if (connectedAt !== undefined && Date.now()-connectedAt >= 30_000) failures = 0;
    connectedAt = undefined;
    const delay = reconnectDelay(failures++,adapter.retryAfterMs);
    adapter.connection.update({rtc:navigator.onLine === false ? 'offline' : 'reconnecting',retries:failures,retryAt:Date.now()+delay});
    timer = setTimeout(attempt,delay);
  };
  const attempt = async () => {
    timer = undefined;
    if (stopped || suspended || connecting || adapter.blocked || adapter.channel?.available) return;
    if (navigator.onLine === false || document.hidden) { schedule(); return; }
    connecting = true;
    const attemptController = new AbortController(); pending = attemptController;
    try {
      const connection = await connectRtc(adapter, schedule, attemptController.signal);
      if (stopped || suspended || attemptController.signal.aborted) connection?.close();
      else if (connection) { connectedAt = Date.now(); adapter.retryAfterMs = 0; }
    } finally { connecting = false; pending = undefined; schedule(); }
  };
  const wake = () => { if (!document.hidden && !connecting && timer === undefined) schedule(); };
  const suspend = () => {
    suspended = true; clearTimeout(timer); timer = undefined; pending?.abort(); adapter.channel?.close(new DOMException('页面已暂停','AbortError'));
    adapter.connection.update({rtc:'suspended',stage:undefined,path:undefined,retryAt:undefined});
  };
  const resume = () => { suspended = false; wake(); };
  const stop = () => {
    stopped = true; suspend();
    window.removeEventListener('online', wake); document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('offline',offline);
    window.removeEventListener('pagehide', suspend); window.removeEventListener('pageshow', resume);
  };
  const offline = () => {
    clearTimeout(timer); timer = undefined; pending?.abort(); adapter.channel?.close(new DOMException('浏览器已离线','AbortError'));
    adapter.connection.update({rtc:'offline',stage:undefined,path:undefined,retryAt:undefined});
  };
  window.addEventListener('online', wake); document.addEventListener('visibilitychange', wake);
  window.addEventListener('offline',offline);
  window.addEventListener('pagehide', suspend); window.addEventListener('pageshow', resume);
  void attempt();
  return { close: stop };
}

export class RtcTransport {
  constructor(http) { this.http = http; this.connection = http.connection; }
  start(revalidate) {
    if (this.started || this.blocked) return; this.started = true; this.revalidate = revalidate;
    this.manager = maintainRtc(this);
  }
  socket(path) { return new ProtocolSocket(this.channel,path); }
  close(error) { this.blocked = true; this.manager?.close(); this.channel?.close(error); }
}
