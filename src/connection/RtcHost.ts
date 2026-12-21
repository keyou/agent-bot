import { RTCPeerConnection } from "werift";
import { rtcOfferSchema, RTC_CHANNEL, RTC_SETUP_TIMEOUT_MS, type ConnectionScope } from "../protocol/WebRtcProtocol.js";
import { MAX_FRAME_BYTES } from "../protocol/WorkspaceProtocol.js";
import { MultiplexPeer, type MultiplexStream } from "../protocol/MultiplexPeer.js";
import { DataChannelTransport } from "../transport/DataChannelTransport.js";

interface RtcSession { connection: RTCPeerConnection; scope: ConnectionScope; close(): void }
export class RtcHost {
  private readonly sessions = new Set<RtcSession>();
  constructor(private readonly dispatch: (stream: MultiplexStream) => Promise<void>) {}
  async offer(stream: MultiplexStream): Promise<void> {
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of stream.input) {
      size += (chunk as Buffer).length; if (size > 64 * 1024) throw new Error("Signaling request too large.");
      chunks.push(chunk as Buffer);
    }
    const offer = rtcOfferSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (offer.description.type !== "offer") throw new Error("Expected offer.");
    if (this.sessions.size >= 32 || stream.signal.aborted) throw new Error("Direct connection is unavailable.");
    const scope: ConnectionScope = {accountId: stream.metadata.accountId, profileId: stream.metadata.profileId,
      sessionId: stream.metadata.sessionId, expiresAt: stream.metadata.expiresAt};
    const connection = new RTCPeerConnection({iceServers: offer.iceServers, iceTransportPolicy: offer.policy,
      iceUseDefaultStunServer: false, iceUseTcp: false, iceTcpPassive: false, iceStunGatherTimeout: 3, iceTurnConnectTimeout: 5,
      maxMessageSize: MAX_FRAME_BYTES, dtlsHandshakeValidation: "standard", certificateScope: "standard", iceGatheringCompletion: "blocking"});
    let peer: MultiplexPeer | undefined, closed = false;
    const close = () => {
      if (closed) return; closed = true; clearTimeout(setup); clearTimeout(expiry);
      this.sessions.delete(session); peer?.close(); void connection.close().catch(() => undefined);
    };
    const setup = setTimeout(close, RTC_SETUP_TIMEOUT_MS); setup.unref();
    const expiry = setTimeout(close, Math.min(8 * 60 * 60_000, Math.max(1, scope.expiresAt - Date.now()))); expiry.unref();
    const session = {connection, scope, close}; this.sessions.add(session);
    connection.connectionStateChange.subscribe(state => { if (state === "failed" || state === "closed") close(); });
    connection.onDataChannel.subscribe(channel => {
      if (peer || channel.label !== RTC_CHANNEL || !channel.ordered || channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) { close(); return; }
      const transport = new DataChannelTransport(channel, connection);
      peer = new MultiplexPeer(transport, async request => {
        if (closed || scope.expiresAt <= Date.now() || Object.entries(scope).some(([key,value]) => request.metadata[key as keyof ConnectionScope] !== value))
          throw new Error("Direct connection scope mismatch.");
        await this.dispatch(request);
      });
      channel.stateChange.subscribe(state => { if (state === "open") clearTimeout(setup); });
      if (channel.readyState === "open") clearTimeout(setup);
    });
    const cancel = () => close(); stream.signal.addEventListener("abort", cancel, {once:true});
    try {
      await connection.setRemoteDescription(offer.description);
      await connection.setLocalDescription(await connection.createAnswer());
      if (closed || stream.signal.aborted) throw new Error("Direct connection setup expired.");
      const description = connection.localDescription;
      if (!description) throw new Error("Missing answer.");
      await stream.sendHeaders({status:200, headers:{"content-type":"application/json"}});
      await stream.write(Buffer.from(JSON.stringify({description:{type:description.type,sdp:description.sdp}, scope})));
      await stream.end();
    } catch (error) { close(); throw error; }
    finally { stream.signal.removeEventListener("abort", cancel); }
  }
  revokeSession(id: string): void { for (const session of this.sessions) if (session.scope.sessionId === id) session.close(); }
  close(): void { for (const session of this.sessions) session.close(); }
}
