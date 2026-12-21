import { TransportError } from './TransportError.js';

/** A message carrier; Workspace frames and stream state live in the protocol layer. */
export class DataChannelTransport {
  constructor(peer, channel) {
    this.peer = peer; this.channel = channel; this.messages = new Set(); this.closures = new Set();
    this.message = event => { for (const receive of this.messages) receive(event.data); };
    this.ended = () => this.close();
    this.stateChanged = () => {
      if (['disconnected','failed','closed'].includes(peer.connectionState) || ['disconnected','failed','closed'].includes(peer.iceConnectionState)) this.close();
    };
    channel.addEventListener('message',this.message); channel.addEventListener('close',this.ended); channel.addEventListener('error',this.ended);
    peer.addEventListener('connectionstatechange',this.stateChanged); peer.addEventListener('iceconnectionstatechange',this.stateChanged);
  }
  get available() { return !this.closed && this.channel.readyState === 'open'; }
  onMessage(listener) { this.messages.add(listener); return () => this.messages.delete(listener); }
  onClose(listener) { this.closures.add(listener); return () => this.closures.delete(listener); }
  send(message) {
    if (!this.available || this.channel.bufferedAmount > 8 * 1024 * 1024) {
      const error = new TransportError(this.available ? 'backpressure' : 'unavailable'); this.close(error); throw error;
    }
    try { this.channel.send(message); } catch (cause) { const error = new TransportError('closed',{cause}); this.close(error); throw error; }
  }
  close(error = new TransportError('closed')) {
    if (this.closed) return; this.closed = true;
    this.channel.removeEventListener('message',this.message); this.channel.removeEventListener('close',this.ended); this.channel.removeEventListener('error',this.ended);
    this.peer.removeEventListener('connectionstatechange',this.stateChanged); this.peer.removeEventListener('iceconnectionstatechange',this.stateChanged);
    this.peer.close(); for (const listener of this.closures) listener(error); this.messages.clear(); this.closures.clear();
  }
}
