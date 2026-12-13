import type { ActiveRouteKind } from '@/types';
import { rwcLog } from '@/services/logger';

const MAX_FRAGMENT_PAYLOAD = 60_000;
const FRAG_END = 0;
const FRAG_MORE = 1;
const WEBRTC_PREFIX = 'webrtc://';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

export interface WebRtcTransportCallbacks {
  onOpen: (route: ActiveRouteKind) => void;
  onMessage: (bytes: Uint8Array) => void;
  onLocalIceCandidate: (candidateJson: string, sessionKey: string) => void;
  onClose: (reason: string) => void;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function encodeWebRtcEndpoint(desc: RTCSessionDescriptionInit): string {
  const envelope = {
    type: desc.type,
    sdp: desc.sdp,
    ice_policy: 'all',
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(envelope));
  return `${WEBRTC_PREFIX}${bytesToBase64(jsonBytes)}`;
}

export function decodeWebRtcEndpoint(endpoint: string): RTCSessionDescriptionInit | null {
  try {
    const body = endpoint.startsWith(WEBRTC_PREFIX)
      ? endpoint.slice(WEBRTC_PREFIX.length)
      : endpoint;
    const json = new TextDecoder().decode(base64ToBytes(body));
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed.sdp === 'string' && typeof parsed.type === 'string') {
      return { type: parsed.type as RTCSdpType, sdp: parsed.sdp };
    }
  } catch {
    // ignore malformed SDP envelope
  }
  return null;
}

function extractDtlsFingerprint(sdp?: string): string {
  if (!sdp) return '';
  const match = sdp.match(/a=fingerprint:([^\r\n]+)/i);
  return match ? match[1].trim() : '';
}

/**
 * Browser-native WebRTC P2P transport matching `hbb_common::webrtc::WebRTCStream`:
 * - Ordered DataChannel named "bootstrap"
 * - 1-byte fragment header (0 = FRAG_END, 1 = FRAG_MORE, max 60KB payload per SCTP message)
 * - Trickle ICE via hbbs WebSocket signaling channel
 */
export class BrowserWebRtcTransport {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel;
  private recvChunks: Uint8Array[] = [];
  private recvTotalLen = 0;
  private sessionKey = '';
  private remoteDescSet = false;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private closed = false;

  constructor(
    private readonly callbacks: WebRtcTransportCallbacks,
    extraStunUrls: string[] = [],
  ) {
    const iceServers: RTCIceServer[] = [
      ...extraStunUrls.map((u) => ({ urls: u })),
      ...DEFAULT_ICE_SERVERS,
    ];
    this.pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: 'all' });
    this.dc = this.pc.createDataChannel('bootstrap', { ordered: true });
    this.dc.binaryType = 'arraybuffer';

    this.dc.onopen = async () => {
      if (this.closed) return;
      const route = await this.detectRouteKind();
      rwcLog.info('webrtc', `DataChannel opened (${route})`);
      this.callbacks.onOpen(route);
    };

    this.dc.onmessage = (evt) => {
      if (this.closed || !(evt.data instanceof ArrayBuffer)) return;
      this.handleFragment(new Uint8Array(evt.data));
    };

    this.dc.onclose = () => {
      if (!this.closed) {
        rwcLog.warn('webrtc', 'DataChannel closed');
        this.callbacks.onClose('WebRTC DataChannel closed');
      }
    };

    this.pc.onicecandidate = (evt) => {
      if (this.closed || !evt.candidate) return;
      const candidateJson = JSON.stringify(evt.candidate.toJSON());
      this.callbacks.onLocalIceCandidate(candidateJson, this.sessionKey);
    };

    this.pc.onconnectionstatechange = () => {
      if (this.closed) return;
      rwcLog.info('webrtc', `PeerConnection state -> ${this.pc.connectionState}`);
      if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed') {
        this.callbacks.onClose(`WebRTC ${this.pc.connectionState}`);
      }
    };
  }

  async createOfferEndpoint(): Promise<{ endpoint: string; sessionKey: string }> {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    const local = this.pc.localDescription || offer;
    this.sessionKey = extractDtlsFingerprint(local.sdp);
    return {
      endpoint: encodeWebRtcEndpoint(local),
      sessionKey: this.sessionKey,
    };
  }

  async applyAnswerEndpoint(endpoint: string): Promise<boolean> {
    const answer = decodeWebRtcEndpoint(endpoint);
    if (!answer) return false;
    await this.pc.setRemoteDescription(answer);
    this.remoteDescSet = true;
    for (const c of this.pendingRemoteCandidates) {
      await this.pc.addIceCandidate(c).catch(() => {});
    }
    this.pendingRemoteCandidates = [];
    return true;
  }

  async addRemoteIceCandidate(candidateJson: string): Promise<void> {
    if (this.closed || !candidateJson) return;
    try {
      const parsed = JSON.parse(candidateJson) as RTCIceCandidateInit;
      if (!this.remoteDescSet) {
        this.pendingRemoteCandidates.push(parsed);
        return;
      }
      await this.pc.addIceCandidate(parsed);
    } catch {
      // ignore invalid trickle candidate
    }
  }

  send(payload: Uint8Array): void {
    if (this.closed || this.dc.readyState !== 'open') return;
    if (payload.length === 0) {
      this.dc.send(new Uint8Array([FRAG_END]));
      return;
    }
    let offset = 0;
    while (offset < payload.length) {
      const end = Math.min(offset + MAX_FRAGMENT_PAYLOAD, payload.length);
      const isLast = end >= payload.length;
      const chunk = new Uint8Array(1 + (end - offset));
      chunk[0] = isLast ? FRAG_END : FRAG_MORE;
      chunk.set(payload.subarray(offset, end), 1);
      this.dc.send(chunk);
      offset = end;
    }
  }

  private handleFragment(data: Uint8Array): void {
    if (data.length === 0) return;
    const flag = data[0];
    const body = data.subarray(1);
    if (flag === FRAG_END && this.recvChunks.length === 0) {
      this.callbacks.onMessage(body);
      return;
    }
    this.recvChunks.push(body);
    this.recvTotalLen += body.length;
    if (flag === FRAG_END) {
      const merged = new Uint8Array(this.recvTotalLen);
      let pos = 0;
      for (const c of this.recvChunks) {
        merged.set(c, pos);
        pos += c.length;
      }
      this.recvChunks = [];
      this.recvTotalLen = 0;
      this.callbacks.onMessage(merged);
    }
  }

  async detectRouteKind(): Promise<ActiveRouteKind> {
    try {
      const stats = await this.pc.getStats();
      for (const report of stats.values()) {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) {
          const local = stats.get(report.localCandidateId);
          const remote = stats.get(report.remoteCandidateId);
          if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') {
            return 'webrtc-relay';
          }
          return 'webrtc-p2p';
        }
      }
    } catch {
      // ignore stats errors
    }
    return 'webrtc-p2p';
  }

  async getRttMs(): Promise<number | null> {
    try {
      const stats = await this.pc.getStats();
      for (const report of stats.values()) {
        if (
          report.type === 'candidate-pair' &&
          report.state === 'succeeded' &&
          typeof report.currentRoundTripTime === 'number'
        ) {
          return Math.round(report.currentRoundTripTime * 1000);
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.dc.close();
    } catch {}
    try {
      this.pc.close();
    } catch {}
  }
}
