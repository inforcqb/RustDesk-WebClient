import { decompress as zstdDecompress } from 'fzstd';
import type {
  ActiveRouteKind,
  CodecPreference,
  ConnectTarget,
  QualityPreset,
  QualitySelection,
  RemoteClipboardPayload,
  ServerConfig,
  SessionMetrics,
} from '@/types';
import { buildWsUrl } from '@/services/config';
import { rwcLog } from '@/services/logger';
import {
  type CustomVideoPolicyPrefs,
  MAX_CUSTOM_BITRATE_KBPS,
  MIN_CUSTOM_BITRATE_KBPS,
  computeDefaultReferenceBitrate,
} from '@/services/preferences';
import {
  decodeIdPk,
  decodeMessage,
  decodeRendezvous,
  encodeMessage,
  encodeRendezvous,
} from './codec';
import {
  computeRustDeskPasswordHash,
  createSessionKeyHandshake,
  openSignedBytes,
  SodiumEncryptor,
} from './crypto';
import { CTRL_ALT_DEL_CONTROL_KEY, type RustDeskKeyPayload } from './keymap';
import {
  probeSupportedVideoCodecs,
  type SupportedVideoCodecs,
  type VideoCodecKind,
  WebCodecsAudioPlayer,
  WebCodecsRenderer,
} from './mediaDecoder';
import { BrowserWebRtcTransport } from './webrtcTransport';

export interface DisplaySummary {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AuthPromptState {
  mode: 'both' | 'click-only';
  error?: string;
}

export interface PolicyReplyInfo {
  accepted: boolean;
  reason: string;
  targetBitrateKbps: number;
  referenceBitrateKbps: number;
  appliedBitrateKbps: number;
  minFps: number;
  maxFps: number;
  appliedFps: number;
}

export interface PenInputPayload {
  display: number;
  phase: 1 | 2 | 3 | 4 | 5;
  x: number;
  y: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  rotation?: number;
  buttons?: number;
  inRange: boolean;
}

export interface SessionCallbacks {
  onStatus: (status: string, route: ActiveRouteKind) => void;
  onPeerInfo: (info: {
    hostname: string;
    username: string;
    displays: DisplaySummary[];
    currentDisplay: number;
    supportsMultiTouch: boolean;
    supportsPen: boolean;
    maxTouchContacts: number;
  }) => void;
  onAuthState: (state: AuthPromptState | null) => void;
  onFrameSize: (width: number, height: number) => void;
  onMetrics: (metrics: SessionMetrics) => void;
  onClipboard: (payload: RemoteClipboardPayload) => void;
  onError: (message: string) => void;
  onClosed: (reason: string, remoteInitiated: boolean) => void;
  onDisplaysChanged?: (displays: DisplaySummary[], currentDisplay: number) => void;
  onPermissionChanged?: (permission: 'keyboard' | 'clipboard' | 'audio', enabled: boolean) => void;
  onPolicyReply?: (reply: PolicyReplyInfo) => void;
  onCursorChange?: (cssCursor: string) => void;
}

export interface InitialVideoOptions {
  quality: QualitySelection;
  customPolicy: CustomVideoPolicyPrefs;
}

const WEBRTC_RACE_TIMEOUT_MS = 4500;
const QUALITY_PRESET_ENUM: Record<QualityPreset, number> = {
  low: 2, // ImageQuality.Low
  balanced: 3, // ImageQuality.Balanced
  best: 4, // ImageQuality.Best
};

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

function keyPayloadId(p: RustDeskKeyPayload): string {
  if (p.control_key !== undefined) return `ck:${p.control_key}`;
  if (p.chr !== undefined) return `ch:${p.chr}`;
  if (p.unicode !== undefined) return `uc:${p.unicode}`;
  return 'unknown';
}

function isPeerMultiDisplayCapable(version?: string): boolean {
  if (!version) return false;
  const parts = String(version)
    .trim()
    .split(/[^0-9]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((n) => Number.parseInt(n, 10));
  if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return false;
  const [maj, min, pat] = parts;
  return maj > 1 || (maj === 1 && (min > 2 || (min === 2 && pat > 4)));
}

function cursorRgbaToCss(
  width: number,
  height: number,
  hotx: number,
  hoty: number,
  colors: Uint8Array,
): string | null {
  if (width <= 0 || height <= 0 || width > 128 || height > 128) return null;
  if (colors.length < width * height * 4) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const imgData = new ImageData(new Uint8ClampedArray(colors.subarray(0, width * height * 4)), width, height);
    ctx.putImageData(imgData, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    const hx = Math.max(0, Math.min(width - 1, Math.round(hotx)));
    const hy = Math.max(0, Math.min(height - 1, Math.round(hoty)));
    return `url(${dataUrl}) ${hx} ${hy}, auto`;
  } catch {
    return null;
  }
}

export class RustDeskWebSession {
  private sigWs: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private webrtc: BrowserWebRtcTransport | null = null;
  private activeTransport: 'none' | 'webrtc' | 'ws' = 'none';
  private routeKind: ActiveRouteKind = 'connecting';
  private encryptor: SodiumEncryptor | null = null;
  private renderer: WebCodecsRenderer;
  private audioPlayer: WebCodecsAudioPlayer;
  private supportedCodecs: SupportedVideoCodecs = {
    h264: true,
    h265: false,
    av1: false,
    vp9: false,
  };

  private relayHost = '';
  private fallbackTimer: number | null = null;
  private metricsTimer: number | null = null;
  private metricsTickCount = 0;
  private bytesInWindow = 0;
  private lastRttMs = 0;
  private authenticated = false;
  private pendingHash: { salt: string; challenge: string } | null = null;
  private static readonly AUTO_FPS_CAP_CLEAR = 240;

  private peerHostname = '';
  private peerSupportsCaptureDisplays = false;
  private peerSupportsAutoFpsCap = false;
  private userMinFps = 5;
  private userMaxFps = 30;
  private lastAutoFpsCap: number | null = null;
  private lastCongestionStepAt = 0;
  private fpsCongestedTicks = 0;
  private fpsClearTicks = 0;
  private displays: DisplaySummary[] = [];
  private currentDisplay = 0;
  private closed = false;
  private localClosing = false;
  // Serializes async handleMediaBytes calls so WS frames never race across awaits during SignedId handshake.
  private mediaRxQueue: Promise<void> = Promise.resolve();

  // Input state tracking so disconnect / blur / mode-switch always cleanly releases host state
  private heldMouseButtons = new Set<number>();
  private heldKeys = new Map<string, RustDeskKeyPayload>();
  private touchActiveDisplay: number | null = null;
  private penActiveDisplay: number | null = null;
  private lastMouseX = 0;
  private lastMouseY = 0;

  // Remote cursor cache & latest host StreamTelemetry
  private cursorCache = new Map<string, string>();
  private hostTelemetry: {
    encoderFps?: number;
    targetBitrateKbps?: number;
    referenceBitrateKbps?: number;
    hostCodec?: string;
    lossPercent?: number;
  } = {};

  constructor(
    private readonly target: ConnectTarget,
    private readonly serverConfig: ServerConfig,
    private readonly authToken: string,
    private readonly clientDisplayName: string,
    canvas: HTMLCanvasElement,
    private readonly callbacks: SessionCallbacks,
    private readonly initialVideoOptions?: InitialVideoOptions,
  ) {
    this.renderer = new WebCodecsRenderer(
      canvas,
      (w, h) => {
        this.callbacks.onFrameSize(w, h);
      },
      () => {
        this.requestRefresh();
      },
      (queueSize, isSoftware) => {
        this.handleDecodeCongestion(queueSize, isSoftware);
      },
    );
    this.audioPlayer = new WebCodecsAudioPlayer();
  }

  unlockAudio(): void {
    this.audioPlayer.unlock();
  }

  setAudioMuted(muted: boolean): void {
    this.audioPlayer.setMuted(muted);
  }

  async start(): Promise<void> {
    rwcLog.info('session', `Starting session to ${this.target.id}`, {
      transport: this.target.transport,
      idServer: this.serverConfig.idServer,
      initialQuality: this.initialVideoOptions?.quality ?? 'balanced',
    });

    if (!WebCodecsRenderer.isSupported()) {
      const msg =
        typeof window !== 'undefined' && !window.isSecureContext
          ? '当前页面处于非安全上下文（明文 HTTP），浏览器已禁用 WebCodecs；请通过 HTTPS 或 http://localhost 访问，或在浏览器 flags 中将该地址加入安全源。'
          : '当前浏览器不支持 WebCodecs 硬件解码，请升级至最新版 Chrome / Edge / Safari。';
      rwcLog.error('session', msg);
      this.callbacks.onError(msg);
      return;
    }

    this.supportedCodecs = await probeSupportedVideoCodecs();

    const sigUrl = buildWsUrl(this.serverConfig.idServer, 'id', this.serverConfig);
    rwcLog.info('signal', `Connecting signaling WebSocket: ${sigUrl}`);
    this.callbacks.onStatus(`正在连接信令服务器 ${sigUrl}...`, 'connecting');

    const ws = new WebSocket(sigUrl);
    ws.binaryType = 'arraybuffer';
    this.sigWs = ws;

    ws.onopen = async () => {
      if (this.closed) return;
      rwcLog.info('signal', 'Signaling WebSocket opened');
      try {
        await this.sendPunchHoleRequest();
      } catch (err: any) {
        this.fail(err?.message || '发起信令请求失败');
      }
    };

    ws.onmessage = async (evt) => {
      if (this.closed || !(evt.data instanceof ArrayBuffer)) return;
      const raw = new Uint8Array(evt.data);
      if (raw.length === 0) {
        ws.send(new Uint8Array(0));
        return;
      }
      await this.handleSignalingMessage(decodeRendezvous(raw));
    };

    ws.onerror = () => {
      if (!this.closed && this.activeTransport === 'none') {
        this.fail(`无法连接信令 WebSocket (${sigUrl})，请检查 HTTPS 反代 /ws/id 或服务器状态`);
      }
    };

    ws.onclose = (ev) => {
      rwcLog.info('signal', `Signaling WebSocket closed (code=${ev.code}, transport=${this.activeTransport})`);
      if (!this.closed && this.activeTransport === 'none') {
        this.fail('信令连接已关闭');
      }
    };

    this.metricsTimer = window.setInterval(() => {
      void this.emitMetrics();
    }, 1000);
  }

  private buildSupportedDecoding(prefer: CodecPreference = 'auto'): Record<string, any> {
    const c = this.supportedCodecs;
    const enableAll = prefer === 'auto';
    const preferEnumMap: Record<CodecPreference, number> = {
      auto: 0,
      vp9: 1,
      h264: 2,
      h265: 3,
      av1: 5,
    };
    return {
      ability_vp9: c.vp9 && (enableAll || prefer === 'vp9') ? 1 : 0,
      ability_h264: c.h264 && (enableAll || prefer === 'h264') ? 1 : 0,
      ability_h265: c.h265 && (enableAll || prefer === 'h265') ? 1 : 0,
      ability_av1: c.av1 && (enableAll || prefer === 'av1') ? 1 : 0,
      prefer: preferEnumMap[prefer],
    };
  }

  private buildCustomPolicyOption(policy: {
    targetBitrateKbps: number;
    referenceBitrateKbps: number;
    minFps: number;
    maxFps: number;
  }): { option: Record<string, any>; normalized: { target: number; ref: number; minFps: number; maxFps: number; requestId: string } } {
    const target = Math.max(
      MIN_CUSTOM_BITRATE_KBPS,
      Math.min(MAX_CUSTOM_BITRATE_KBPS, Math.round(policy.targetBitrateKbps)),
    );
    const ref = Math.max(
      MIN_CUSTOM_BITRATE_KBPS,
      Math.min(target, Math.round(policy.referenceBitrateKbps)),
    );
    const minFps = Math.max(5, Math.min(240, Math.round(policy.minFps)));
    const maxFps = Math.max(minFps, Math.min(240, Math.round(policy.maxFps)));
    const requestId = generateUuid();
    return {
      normalized: { target, ref, minFps, maxFps, requestId },
      option: {
        image_quality: 0, // ImageQuality.NotSet — structured video_policy takes precedence
        custom_fps: maxFps,
        video_policy: {
          target_bitrate_kbps: target,
          reference_bitrate_kbps: ref,
          min_fps: minFps,
          max_fps: maxFps,
          rate_control: 1, // VideoPolicy.RateControl.CONSTRAINED_VBR
          adaptive: true,
        },
        custom_video_policy_request: `rustdesk-video-policy-v1|${requestId}|${target}|${ref}|${minFps}|${maxFps}`,
      },
    };
  }

  private async sendPunchHoleRequest(): Promise<void> {
    let webrtcOffer = '';
    const tryWebRtc = this.target.transport !== 'ws' && typeof RTCPeerConnection !== 'undefined';

    if (tryWebRtc) {
      this.callbacks.onStatus('正在生成 WebRTC P2P 候选...', 'connecting');
      const rtc = new BrowserWebRtcTransport({
        onOpen: (route) => {
          if (this.closed || this.activeTransport !== 'none') return;
          this.clearFallbackTimer();
          this.activeTransport = 'webrtc';
          this.routeKind = route;
          rwcLog.info('transport', `Active transport selected: ${route}`);
          this.callbacks.onStatus(
            route === 'webrtc-p2p'
              ? 'WebRTC P2P 直连已建立，正在握手...'
              : 'WebRTC TURN 已建立，正在握手...',
            route,
          );
        },
        onMessage: (bytes) => {
          if (this.activeTransport === 'webrtc') {
            this.enqueueMediaBytes(bytes);
          }
        },
        onLocalIceCandidate: (candidateJson, sessionKey) => {
          if (this.closed || !this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) return;
          const iceMsg = encodeRendezvous({
            ice_candidate: {
              id: this.target.id,
              session_key: sessionKey,
              candidate: candidateJson,
            },
          });
          this.sigWs.send(iceMsg);
        },
        onClose: (reason) => {
          if (this.activeTransport === 'webrtc') {
            this.close(reason, !this.localClosing);
          }
        },
      });
      this.webrtc = rtc;
      const { endpoint } = await rtc.createOfferEndpoint();
      webrtcOffer = endpoint;
    }

    const req = encodeRendezvous({
      punch_hole_request: {
        id: this.target.id,
        nat_type: 2,
        licence_key: this.serverConfig.key || undefined,
        conn_type: 0,
        token: this.authToken || undefined,
        version: '1.5.5',
        force_relay: this.target.transport === 'ws',
        webrtc_sdp_offer: webrtcOffer || undefined,
      },
    });
    this.sigWs?.send(req);
    rwcLog.info('signal', `Sent PunchHoleRequest (peer=${this.target.id}, webrtc=${tryWebRtc})`);
    this.callbacks.onStatus(
      tryWebRtc ? '已发送连接请求（WebRTC P2P 优先）...' : '已发送连接请求（WSS 中继）...',
      'connecting',
    );
  }

  private async handleSignalingMessage(msg: Record<string, any>): Promise<void> {
    if (msg.punch_hole_response) {
      const phr = msg.punch_hole_response;
      rwcLog.info('signal', 'Received PunchHoleResponse', {
        failure: phr.failure,
        other_failure: phr.other_failure || undefined,
        relay_server: phr.relay_server || undefined,
        hasWebRtcAnswer: Boolean(phr.webrtc_sdp_answer),
      });
      if (phr.other_failure) {
        this.fail(String(phr.other_failure));
        return;
      }
      if (typeof phr.failure === 'number' && phr.failure !== 0) {
        const failureMap: Record<number, string> = {
          2: '目标设备当前离线',
          3: '服务器 Key 校验失败 (LICENSE_MISMATCH)',
          4: '服务器授权超出限制',
        };
        this.fail(failureMap[phr.failure] || `连接失败 (code=${phr.failure})`);
        return;
      }
      if (
        phr.failure === 0 &&
        !phr.relay_server &&
        !phr.webrtc_sdp_answer &&
        !phr.socket_addr?.length
      ) {
        this.fail('目标设备 ID 不存在');
        return;
      }

      if (phr.relay_server) {
        this.relayHost = String(phr.relay_server);
      }

      if (phr.webrtc_sdp_answer && this.webrtc && this.target.transport !== 'ws') {
        this.callbacks.onStatus('收到对端 WebRTC Answer，正在 P2P 打洞...', 'connecting');
        await this.webrtc.applyAnswerEndpoint(String(phr.webrtc_sdp_answer));
        if (this.target.transport === 'auto') {
          this.scheduleWssFallback();
        }
        return;
      }

      if (this.target.transport === 'webrtc') {
        this.fail('对端未返回 WebRTC Answer（可能版本过旧或禁用了 WebRTC）');
        return;
      }
      this.requestWssRelay();
      return;
    }

    if (msg.relay_response) {
      const rr = msg.relay_response;
      rwcLog.info('signal', 'Received RelayResponse', {
        refuse_reason: rr.refuse_reason || undefined,
        relay_server: rr.relay_server || undefined,
        hasUuid: Boolean(rr.uuid),
        hasWebRtcAnswer: Boolean(rr.webrtc_sdp_answer),
      });
      if (rr.refuse_reason) {
        this.fail(`对端拒绝中继连接：${rr.refuse_reason}`);
        return;
      }
      if (rr.relay_server) {
        this.relayHost = String(rr.relay_server);
      }
      if (
        rr.webrtc_sdp_answer &&
        this.webrtc &&
        this.activeTransport === 'none' &&
        this.target.transport !== 'ws'
      ) {
        this.callbacks.onStatus('收到对端 WebRTC Answer，正在尝试 P2P 直连...', 'connecting');
        await this.webrtc.applyAnswerEndpoint(String(rr.webrtc_sdp_answer));
        if (this.target.transport === 'auto') {
          this.scheduleWssFallback();
        }
        return;
      }
      if (rr.uuid && this.activeTransport === 'none') {
        this.connectWssRelay(
          String(rr.uuid),
          this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer,
        );
      }
      return;
    }

    if (msg.ice_candidate && this.webrtc) {
      await this.webrtc.addRemoteIceCandidate(String(msg.ice_candidate.candidate || ''));
    }
  }

  private scheduleWssFallback(): void {
    this.clearFallbackTimer();
    this.fallbackTimer = window.setTimeout(() => {
      if (this.closed || this.activeTransport !== 'none') return;
      rwcLog.warn('transport', `WebRTC race timed out after ${WEBRTC_RACE_TIMEOUT_MS}ms; falling back to WSS relay`);
      this.callbacks.onStatus('WebRTC 直连超时，自动切换至 WSS 多节点中继...', 'connecting');
      this.requestWssRelay();
    }, WEBRTC_RACE_TIMEOUT_MS);
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer !== null) {
      window.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private requestWssRelay(): void {
    if (this.closed || !this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) return;
    const uuid = generateUuid();
    const relayServer =
      this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer;
    const req = encodeRendezvous({
      request_relay: {
        id: this.target.id,
        uuid,
        relay_server: relayServer,
        secure: true,
        licence_key: this.serverConfig.key || undefined,
        conn_type: 0,
        token: this.authToken || undefined,
      },
    });
    this.sigWs.send(req);
    rwcLog.info('transport', `Requested WSS relay (host=${relayServer})`);
    this.connectWssRelay(uuid, relayServer);
  }

  private connectWssRelay(uuid: string, relayHost: string): void {
    if (this.closed || this.relayWs) return;
    this.relayHost = relayHost;
    const relayUrl = buildWsUrl(relayHost, 'relay', this.serverConfig);
    rwcLog.info('transport', `Connecting WSS relay: ${relayUrl}`);
    this.callbacks.onStatus(`正在连接中继节点 ${relayUrl}...`, 'connecting');

    const ws = new WebSocket(relayUrl);
    ws.binaryType = 'arraybuffer';
    this.relayWs = ws;

    ws.onopen = () => {
      if (this.closed) return;
      if (this.activeTransport === 'webrtc') {
        ws.close();
        return;
      }
      this.webrtc?.close();
      this.webrtc = null;
      this.activeTransport = 'ws';
      this.routeKind = 'wss-relay';

      const pairReq = encodeRendezvous({
        request_relay: {
          uuid,
          licence_key: this.serverConfig.key || undefined,
        },
      });
      ws.send(pairReq);
      rwcLog.info('transport', 'WSS relay paired; waiting for SignedId handshake');
      this.callbacks.onStatus('WSS 中继已配对，正在进行端到端加密握手...', 'wss-relay');
    };

    ws.onmessage = (evt) => {
      if (this.closed || this.activeTransport !== 'ws' || !(evt.data instanceof ArrayBuffer))
        return;
      this.enqueueMediaBytes(new Uint8Array(evt.data));
    };

    ws.onerror = () => {
      if (!this.closed && this.activeTransport !== 'webrtc') {
        this.fail(`无法连接中继节点 ${relayUrl}`);
      }
    };

    ws.onclose = (ev) => {
      rwcLog.info('transport', `WSS relay closed (code=${ev.code})`);
      if (!this.closed && this.activeTransport === 'ws') {
        this.close('WSS 中继连接已断开', !this.localClosing);
      }
    };
  }

  private sendMediaMessage(payload: Record<string, any>): void {
    const plain = encodeMessage(payload);
    if (this.activeTransport === 'webrtc' && this.webrtc) {
      this.webrtc.send(plain);
      return;
    }
    if (
      this.activeTransport === 'ws' &&
      this.relayWs &&
      this.relayWs.readyState === WebSocket.OPEN
    ) {
      const wire = this.encryptor ? this.encryptor.encrypt(plain) : plain;
      this.relayWs.send(wire);
    }
  }

  /**
   * Sends post-authentication session messages (mouse, keyboard, touch, pen, clipboard,
   * codec/quality options, display switch, refresh). Strictly gated on `authenticated`
   * so user input during the WSS relay pairing -> SignedId/PublicKey window can NEVER
   * leak ahead of `PublicKey` and desync the peer's `identity_handshake`.
   */
  private sendSessionMessage(payload: Record<string, any>): void {
    if (!this.authenticated || this.closed) return;
    this.sendMediaMessage(payload);
  }

  private parseDisplays(rawDisplays: any): DisplaySummary[] {
    if (!Array.isArray(rawDisplays)) return [];
    return rawDisplays.map((d: any, idx: number) => ({
      index: idx,
      name: String(d.name || `Display ${idx + 1}`),
      x: Number(d.x || 0),
      y: Number(d.y || 0),
      width: Number(d.width || 0),
      height: Number(d.height || 0),
    }));
  }

  private enqueueMediaBytes(raw: Uint8Array): void {
    this.mediaRxQueue = this.mediaRxQueue
      .then(() => {
        if (this.closed) return;
        return this.handleMediaBytes(raw);
      })
      .catch((err) => {
        rwcLog.error('session', 'Unhandled media receive error', err);
      });
  }

  private async handleMediaBytes(raw: Uint8Array): Promise<void> {
    // RustDesk `Encrypt::dec` treats len <= 1 as unencrypted empty/keepalive frames.
    if (raw.length <= 1) return;
    this.bytesInWindow += raw.length;

    let plain = raw;
    if (this.activeTransport === 'ws' && this.encryptor) {
      try {
        plain = this.encryptor.decrypt(raw);
      } catch (err) {
        const hexPrefix = Array.from(raw.subarray(0, Math.min(16, raw.length)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(' ');
        rwcLog.error('crypto', 'WS secretbox decrypt failed', {
          len: raw.length,
          hexPrefix,
          recvSeq: this.encryptor.getRecvSeq().toString(),
          err: err instanceof Error ? err.message : String(err),
        });
        this.fail('端到端加密解密失败（密钥不匹配或数据损坏）');
        return;
      }
    }

    let msg: Record<string, any>;
    try {
      msg = decodeMessage(plain);
    } catch (err) {
      rwcLog.warn('codec', 'Failed to decode Message protobuf', err);
      return;
    }

    if (msg.signed_id) {
      await this.handleSignedId(msg.signed_id.id);
      return;
    }

    if (msg.hash) {
      rwcLog.info('auth', 'Received Hash challenge from peer');
      this.pendingHash = {
        salt: String(msg.hash.salt || ''),
        challenge: String(msg.hash.challenge || ''),
      };
      if (this.target.password) {
        await this.submitPassword(this.target.password);
      } else {
        this.sendLoginRequest(new Uint8Array(0));
        this.callbacks.onAuthState({ mode: 'both' });
      }
      return;
    }

    if (msg.login_response) {
      const lr = msg.login_response;
      if (lr.error) {
        const errStr = String(lr.error);
        const lower = errStr.toLowerCase();
        rwcLog.warn('auth', `LoginResponse error: ${errStr}`);
        if (lower.includes('no password access')) {
          this.callbacks.onAuthState({ mode: 'click-only' });
          return;
        }
        if (lower.includes('password') || errStr.includes('密码')) {
          this.callbacks.onAuthState({ mode: 'both', error: errStr });
          return;
        }
        this.fail(errStr);
        return;
      }
      if (lr.peer_info) {
        const pi = lr.peer_info;
        this.authenticated = true;
        this.peerHostname = String(pi.hostname || this.target.id);
        this.peerSupportsCaptureDisplays = isPeerMultiDisplayCapable(String(pi.version || ''));
        this.peerSupportsAutoFpsCap = Boolean(pi.features?.stream_capabilities);
        if (this.initialVideoOptions?.quality === 'custom') {
          this.userMaxFps = Math.max(5, Math.min(240, Math.round(this.initialVideoOptions.customPolicy.maxFps || 30)));
        }
        const displays = this.parseDisplays(pi.displays);
        const currentIdx = Number(pi.current_display || 0);
        this.displays = displays;
        this.currentDisplay = currentIdx;
        const activeDisp = displays[currentIdx] || displays[0];
        if (activeDisp && activeDisp.width > 0 && activeDisp.height > 0) {
          this.renderer.setExpectedSize(activeDisp.width, activeDisp.height);
        }
        const caps = pi.features?.stream_capabilities;
        const supportsMultiTouch = Boolean(caps?.multi_touch);
        const supportsPen = Boolean(caps?.pen);
        const maxTouchContacts = Number(caps?.max_touch_contacts || (supportsMultiTouch ? 10 : 0));

        rwcLog.info('session', `Authenticated with ${this.peerHostname} (${pi.platform || 'unknown'} v${pi.version || '?'})`, {
          route: this.routeKind,
          displays: displays.map((d) => `${d.width}x${d.height}`),
          currentDisplay: currentIdx,
          supportsMultiTouch,
          supportsPen,
          maxTouchContacts,
        });

        this.callbacks.onAuthState(null);
        this.callbacks.onPeerInfo({
          hostname: this.peerHostname,
          username: String(pi.username || ''),
          displays,
          currentDisplay: currentIdx,
          supportsMultiTouch,
          supportsPen,
          maxTouchContacts,
        });
        this.callbacks.onStatus('已连接', this.routeKind);
      }
      return;
    }

    if (msg.peer_info) {
      const pi = msg.peer_info;
      const displays = this.parseDisplays(pi.displays);
      if (displays.length > 0) {
        this.displays = displays;
        const nextIdx =
          typeof pi.current_display === 'number' && pi.current_display >= 0 && pi.current_display < displays.length
            ? pi.current_display
            : Math.min(this.currentDisplay, displays.length - 1);
        this.currentDisplay = nextIdx;
        const activeDisp = displays[nextIdx] || displays[0];
        if (activeDisp && activeDisp.width > 0 && activeDisp.height > 0) {
          this.renderer.setExpectedSize(activeDisp.width, activeDisp.height);
        }
        rwcLog.info('display', 'PeerInfo displays updated', {
          currentDisplay: nextIdx,
          displays: displays.map((d) => `${d.width}x${d.height}`),
        });
        this.callbacks.onDisplaysChanged?.(displays, nextIdx);
      }
      return;
    }

    if (msg.video_frame) {
      this.handleVideoFrame(msg.video_frame);
      return;
    }

    if (msg.audio_frame && msg.audio_frame.data instanceof Uint8Array) {
      this.audioPlayer.feedOpus(msg.audio_frame.data, performance.now() * 1000);
      return;
    }

    if (msg.cursor_data) {
      const cd = msg.cursor_data;
      const id = String(cd.id ?? '');
      if (id && cd.colors instanceof Uint8Array) {
        const css = cursorRgbaToCss(
          Number(cd.width || 0),
          Number(cd.height || 0),
          Number(cd.hotx || 0),
          Number(cd.hoty || 0),
          cd.colors,
        );
        if (css) {
          if (this.cursorCache.size > 64) {
            const firstKey = this.cursorCache.keys().next().value;
            if (firstKey !== undefined) this.cursorCache.delete(firstKey);
          }
          this.cursorCache.set(id, css);
          this.callbacks.onCursorChange?.(css);
        }
      }
      return;
    }

    if (msg.cursor_id !== undefined && msg.cursor_id !== null && String(msg.cursor_id) !== '') {
      const css = this.cursorCache.get(String(msg.cursor_id));
      if (css) {
        this.callbacks.onCursorChange?.(css);
      }
      return;
    }

    if (msg.multi_clipboards && Array.isArray(msg.multi_clipboards.clipboards)) {
      void this.handleIncomingClipboards(msg.multi_clipboards.clipboards);
      return;
    }

    if (msg.clipboard && msg.clipboard.content instanceof Uint8Array) {
      void this.handleIncomingClipboards([msg.clipboard]);
      return;
    }

    if (msg.misc) {
      const misc = msg.misc;
      if (misc.close_reason) {
        rwcLog.warn('session', `Remote requested close: ${misc.close_reason}`);
        this.close(String(misc.close_reason), true);
        return;
      }
      if (misc.switch_display) {
        const sd = misc.switch_display;
        const idx = Number(sd.display ?? this.currentDisplay);
        if (idx >= 0 && idx < this.displays.length) {
          const displayChanged = idx !== this.currentDisplay;
          const nextW = Number(sd.width || 0);
          const nextH = Number(sd.height || 0);
          if (nextW > 0 && nextH > 0) {
            this.displays[idx] = {
              ...this.displays[idx],
              x: Number(sd.x ?? this.displays[idx].x),
              y: Number(sd.y ?? this.displays[idx].y),
              width: nextW,
              height: nextH,
            };
          }
          this.currentDisplay = idx;
          if (displayChanged) {
            this.renderer.resetForDisplaySwitch(nextW || undefined, nextH || undefined);
            if (this.peerSupportsCaptureDisplays) {
              this.sendSessionMessage({
                misc: {
                  capture_displays: {
                    set: [idx],
                  },
                },
              });
            }
          } else if (nextW > 0 && nextH > 0) {
            this.renderer.setExpectedSize(nextW, nextH);
          }
          rwcLog.info('display', `SwitchDisplay confirmed (#${idx} ${sd.width}x${sd.height})`);
          this.callbacks.onDisplaysChanged?.([...this.displays], idx);
        }
        return;
      }
      if (misc.permission_info) {
        const pi = misc.permission_info;
        const permNum = Number(pi.permission ?? -1);
        const enabled = Boolean(pi.enabled);
        const permMap: Record<number, 'keyboard' | 'clipboard' | 'audio'> = {
          0: 'keyboard',
          2: 'clipboard',
          3: 'audio',
        };
        const name = permMap[permNum];
        if (name) {
          rwcLog.info('permission', `Host updated permission ${name}=${enabled}`);
          if (name === 'keyboard' && !enabled) {
            this.releaseAllInputs();
          }
          this.callbacks.onPermissionChanged?.(name, enabled);
        }
        return;
      }
      if (misc.option?.custom_video_policy_reply) {
        const rep = misc.option.custom_video_policy_reply;
        const info: PolicyReplyInfo = {
          accepted: Boolean(rep.accepted),
          reason: String(rep.reason || ''),
          targetBitrateKbps: Number(rep.target_bitrate_kbps || 0),
          referenceBitrateKbps: Number(rep.reference_bitrate_kbps || 0),
          appliedBitrateKbps: Number(rep.applied_bitrate_kbps || 0),
          minFps: Number(rep.min_fps || 0),
          maxFps: Number(rep.max_fps || 0),
          appliedFps: Number(rep.applied_fps || 0),
        };
        rwcLog.info('policy', `Host VideoBudgetUpdate (accepted=${info.accepted})`, info);
        this.callbacks.onPolicyReply?.(info);
        return;
      }
      if (misc.stream_telemetry) {
        const st = misc.stream_telemetry;
        if (
          this.peerSupportsCaptureDisplays &&
          Number(st.display ?? 0) !== this.currentDisplay
        ) {
          return;
        }
        this.hostTelemetry = {
          encoderFps: st.encoder_fps_x100 ? Math.round(Number(st.encoder_fps_x100) / 100) : undefined,
          targetBitrateKbps: Number(st.target_bitrate_kbps || 0) || undefined,
          referenceBitrateKbps: Number(st.reference_bitrate_kbps || 0) || undefined,
          hostCodec: st.codec ? String(st.codec) : undefined,
          lossPercent:
            typeof st.raw_loss_ppm === 'number' && st.raw_loss_ppm > 0
              ? Number((st.raw_loss_ppm / 10000).toFixed(2))
              : 0,
        };
        return;
      }
    }

    if (msg.test_delay) {
      const td = msg.test_delay;
      if (td.from_client) {
        const now = Date.now();
        const sent = Number(td.time || 0);
        if (sent > 0 && now >= sent) {
          this.lastRttMs = now - sent;
        }
      } else {
        this.sendMediaMessage({
          test_delay: {
            time: td.time,
            from_client: false,
          },
        });
      }
    }
  }

  private async handleSignedId(signedBytes: Uint8Array): Promise<void> {
    const opened = await openSignedBytes(signedBytes, this.serverConfig.key);
    const idPk = decodeIdPk(opened);
    rwcLog.info('crypto', `Verified SignedId (${idPk.id || this.target.id}, transport=${this.activeTransport})`, {
      pkLen: idPk.pk.length,
      kxVersion: idPk.kx_version ?? 0,
    });
    if (this.activeTransport === 'ws' && idPk.pk.length > 0) {
      const { asymmetricValue, symmetricValue, encryptor } = await createSessionKeyHandshake(
        idPk.pk,
      );
      const pkMsg = encodeMessage({
        public_key: {
          asymmetric_value: asymmetricValue,
          symmetric_value: symmetricValue,
        },
      });
      this.relayWs?.send(pkMsg);
      this.encryptor = encryptor;
    } else if (this.activeTransport === 'webrtc') {
      this.sendMediaMessage({
        public_key: {
          asymmetric_value: new Uint8Array(0),
          symmetric_value: new Uint8Array(0),
        },
      });
    }
  }

  private sendLoginRequest(passwordBytes: Uint8Array): void {
    const option: Record<string, any> = {
      supported_decoding: this.buildSupportedDecoding('auto'),
    };
    const initOpts = this.initialVideoOptions;
    if (initOpts?.quality === 'custom') {
      const cp = initOpts.customPolicy;
      const refKbps = cp.followTargetBitrate
        ? computeDefaultReferenceBitrate(cp.targetBitrateKbps)
        : cp.referenceBitrateKbps;
      const { option: policyOpt, normalized } = this.buildCustomPolicyOption({
        targetBitrateKbps: cp.targetBitrateKbps,
        referenceBitrateKbps: refKbps,
        minFps: cp.minFps,
        maxFps: cp.maxFps,
      });
      Object.assign(option, policyOpt);
      this.userMinFps = normalized.minFps;
      this.userMaxFps = normalized.maxFps;
      rwcLog.info('policy', 'Including saved custom VideoPolicy in LoginRequest', normalized);
    } else if (initOpts?.quality && initOpts.quality in QUALITY_PRESET_ENUM) {
      this.userMinFps = 5;
      this.userMaxFps = 30;
      option.image_quality = QUALITY_PRESET_ENUM[initOpts.quality];
    }

    this.sendMediaMessage({
      login_request: {
        username: this.target.id,
        password: passwordBytes,
        my_id: 'webclient2',
        my_name: this.clientDisplayName,
        my_platform: 'Web',
        option,
        version: '1.5.5',
      },
    });
  }

  async submitPassword(password: string): Promise<void> {
    if (!this.pendingHash) return;
    const hashed = await computeRustDeskPasswordHash(
      password,
      this.pendingHash.salt,
      this.pendingHash.challenge,
    );
    this.sendLoginRequest(hashed);
  }

  private resetAutoFpsControl(): void {
    if (this.lastAutoFpsCap !== null && this.authenticated && this.peerSupportsAutoFpsCap) {
      this.sendSessionMessage({
        misc: {
          option: {
            auto_fps_cap: RustDeskWebSession.AUTO_FPS_CAP_CLEAR,
          },
        },
      });
    }
    this.lastAutoFpsCap = null;
    this.lastCongestionStepAt = 0;
    this.fpsCongestedTicks = 0;
    this.fpsClearTicks = 0;
  }

  private applyAutoFpsCap(nextCap: number, reason: string): void {
    const floor = Math.max(5, Math.min(this.userMinFps, this.userMaxFps));
    const clamped = Math.max(floor, Math.min(this.userMaxFps, Math.round(nextCap)));
    if (this.lastAutoFpsCap === clamped) return;
    // If we are already at the user's max FPS (e.g., minFps == maxFps), no cap is needed.
    if (clamped >= this.userMaxFps && this.lastAutoFpsCap === null) return;
    this.lastAutoFpsCap = clamped;
    this.lastCongestionStepAt = performance.now();
    this.fpsCongestedTicks = 0;
    this.fpsClearTicks = 0;
    rwcLog.info('decoder', `Adaptive FPS backpressure -> ${clamped} FPS (${reason})`);
    this.sendSessionMessage({
      misc: {
        option: this.peerSupportsAutoFpsCap
          ? { auto_fps_cap: clamped }
          : { custom_fps: clamped },
      },
    });
  }

  private handleDecodeCongestion(queueSize: number, isSoftware: boolean): void {
    if (!this.authenticated) return;
    const now = performance.now();
    if (now - this.lastCongestionStepAt < 1200) return;
    const hostEncFps = this.hostTelemetry.encoderFps ?? 0;
    const baseline = this.lastAutoFpsCap ?? Math.max(this.userMaxFps, hostEncFps || 30);
    const floor = Math.max(5, Math.min(this.userMinFps, this.userMaxFps));
    if (baseline <= floor) return;
    // Step down promptly on active queue buildup (57 -> 34 -> 20 -> 15) instead of waiting
    // for two 1-second metric ticks while initDecoder repeatedly clears decodeQueueSize to 0.
    const factor = queueSize >= 14 ? 0.55 : 0.72;
    const nextCap = Math.max(floor, Math.min(baseline - 3, Math.floor(baseline * factor)));
    this.applyAutoFpsCap(nextCap, `queue=${queueSize}, soft=${isSoftware}, hostEnc=${hostEncFps}`);
  }

  private updateAdaptiveFpsBackpressure(
    decodedFps: number,
    receivedFps: number,
    decodeQueueSize: number,
    overflows: number,
    droppedWhileWaiting: number,
    isSoftware: boolean,
  ): void {
    if (!this.authenticated) return;
    const severe =
      overflows > 0 ||
      droppedWhileWaiting >= 15 ||
      decodeQueueSize >= 8 ||
      (isSoftware && receivedFps >= 12 && decodedFps > 0 && decodedFps < receivedFps * 0.65);
    const congested =
      severe ||
      (decodeQueueSize >= 4 && receivedFps > decodedFps + 2) ||
      (isSoftware && decodeQueueSize >= 3 && receivedFps >= 10);

    if (congested) {
      this.fpsCongestedTicks += severe ? 2 : 1;
      this.fpsClearTicks = 0;
      if (this.fpsCongestedTicks < 2) return;
      this.fpsCongestedTicks = 0;

      const baseline = this.lastAutoFpsCap ?? Math.max(this.userMaxFps, receivedFps || 30);
      const floor = Math.max(5, Math.min(this.userMinFps, this.userMaxFps));
      const measured =
        decodedFps > 0 && droppedWhileWaiting === 0
          ? Math.floor(decodedFps * 0.85)
          : Math.max(floor, Math.floor(baseline * 0.6));
      const nextCap = Math.max(floor, Math.min(this.userMaxFps, measured, baseline - 2));
      this.applyAutoFpsCap(
        nextCap,
        `decoded=${decodedFps}, rx=${receivedFps}, queue=${decodeQueueSize}, overflows=${overflows}, dropped=${droppedWhileWaiting}, soft=${isSoftware}`,
      );
      return;
    }

    this.fpsCongestedTicks = 0;
    if (this.lastAutoFpsCap === null) return;

    // Step back up smoothly once the decoder queue stays drained under active video traffic.
    if (
      overflows === 0 &&
      droppedWhileWaiting === 0 &&
      decodeQueueSize <= 1 &&
      receivedFps >= Math.max(4, this.lastAutoFpsCap - 2)
    ) {
      this.fpsClearTicks += 1;
      if (this.fpsClearTicks < 4) return;
      this.fpsClearTicks = 0;

      const nextCap = Math.min(this.userMaxFps, this.lastAutoFpsCap + 3);
      if (nextCap >= this.userMaxFps) {
        this.lastAutoFpsCap = null;
        rwcLog.info('decoder', `Adaptive FPS backpressure cleared (restored ${this.userMaxFps} FPS)`);
        this.sendSessionMessage({
          misc: {
            option: this.peerSupportsAutoFpsCap
              ? { auto_fps_cap: RustDeskWebSession.AUTO_FPS_CAP_CLEAR }
              : { custom_fps: this.userMaxFps },
          },
        });
      } else {
        this.lastAutoFpsCap = nextCap;
        rwcLog.info('decoder', `Adaptive FPS recovery -> ${nextCap} FPS`);
        this.sendSessionMessage({
          misc: {
            option: this.peerSupportsAutoFpsCap
              ? { auto_fps_cap: nextCap }
              : { custom_fps: nextCap },
          },
        });
      }
    } else {
      this.fpsClearTicks = 0;
    }
  }

  setCodecPreference(prefer: CodecPreference): void {
    if (!this.authenticated) return;
    this.resetAutoFpsControl();
    rwcLog.info('codec', `Switching codec preference -> ${prefer}`);
    this.sendSessionMessage({
      misc: {
        option: {
          supported_decoding: this.buildSupportedDecoding(prefer),
        },
      },
    });
    this.requestRefresh();
  }

  setQualityPreset(preset: QualityPreset): void {
    if (!this.authenticated) return;
    this.userMinFps = 5;
    this.userMaxFps = 30;
    this.resetAutoFpsControl();
    rwcLog.info('policy', `Switching quality preset -> ${preset} (enum=${QUALITY_PRESET_ENUM[preset]})`);
    this.sendSessionMessage({
      misc: {
        option: {
          image_quality: QUALITY_PRESET_ENUM[preset],
        },
      },
    });
  }

  setCustomVideoPolicy(policy: {
    targetBitrateKbps: number;
    referenceBitrateKbps: number;
    minFps: number;
    maxFps: number;
  }): void {
    if (!this.authenticated) return;
    const { option, normalized } = this.buildCustomPolicyOption(policy);
    this.userMinFps = normalized.minFps;
    this.userMaxFps = normalized.maxFps;
    this.resetAutoFpsControl();
    rwcLog.info('policy', 'Applying custom VideoPolicy', normalized);
    this.sendSessionMessage({
      misc: {
        option,
      },
    });
  }

  private async handleIncomingClipboards(items: any[]): Promise<void> {
    const decodeBytes = (cb: any): Uint8Array | null => {
      if (!(cb?.content instanceof Uint8Array) || cb.content.length === 0) return null;
      if (!cb.compress) return cb.content;
      try {
        return zstdDecompress(cb.content);
      } catch {
        return null;
      }
    };

    const pngItem = items.find((c) => Number(c?.format || 0) === 22);
    if (pngItem) {
      const bytes = decodeBytes(pngItem);
      if (bytes && bytes.length > 0) {
        const copy = new Uint8Array(bytes);
        const blob = new Blob([copy], { type: 'image/png' });
        this.callbacks.onClipboard({
          kind: 'image',
          imageUrl: URL.createObjectURL(blob),
          imageBytes: copy,
          updatedAt: Date.now(),
        });
        return;
      }
    }

    const rgbaItem = items.find((c) => Number(c?.format || 0) === 21);
    if (rgbaItem) {
      const bytes = decodeBytes(rgbaItem);
      const w = Number(rgbaItem.width || 0);
      const h = Number(rgbaItem.height || 0);
      if (bytes && w > 0 && h > 0 && bytes.length >= w * h * 4) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            const imgData = new ImageData(new Uint8ClampedArray(bytes.subarray(0, w * h * 4)), w, h);
            ctx.putImageData(imgData, 0, 0);
            const pngBlob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob((b) => resolve(b), 'image/png'),
            );
            if (pngBlob) {
              const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
              this.callbacks.onClipboard({
                kind: 'image',
                imageUrl: URL.createObjectURL(pngBlob),
                imageBytes: pngBytes,
                updatedAt: Date.now(),
              });
              return;
            }
          }
        } catch {
          // fall through to text if RGBA conversion fails
        }
      }
    }

    const textItem = items.find((c) => Number(c?.format || 0) === 0);
    if (textItem) {
      const bytes = decodeBytes(textItem);
      if (bytes) {
        this.callbacks.onClipboard({
          kind: 'text',
          text: new TextDecoder().decode(bytes),
          updatedAt: Date.now(),
        });
      }
    }
  }

  private handleVideoFrame(vf: Record<string, any>): void {
    // Hosts > 1.2.4 tag every VideoFrame with `display` (proto3 omits 0 -> undefined).
    // Filter out in-flight frames from previously subscribed displays so they can never
    // interleave into the active display's VideoDecoder and corrupt reference frames.
    if (this.peerSupportsCaptureDisplays) {
      const frameDisplay = Number(vf.display ?? 0);
      if (frameDisplay !== this.currentDisplay) {
        return;
      }
    }
    const groups: Array<[VideoCodecKind, any]> = [
      ['H264', vf.h264s],
      ['H265', vf.h265s],
      ['AV1', vf.av1s],
      ['VP9', vf.vp9s],
    ];
    for (const [codec, group] of groups) {
      if (!group || !Array.isArray(group.frames)) continue;
      for (const f of group.frames) {
        if (f.data instanceof Uint8Array && f.data.length > 0) {
          this.renderer.feed(codec, f.data, Boolean(f.key), Number(f.pts || performance.now() * 1000));
        }
      }
      return;
    }
  }

  sendMouseMove(x: number, y: number): void {
    if (!this.authenticated) return;
    this.lastMouseX = Math.round(x);
    this.lastMouseY = Math.round(y);
    this.sendSessionMessage({
      mouse_event: { mask: 0, x: this.lastMouseX, y: this.lastMouseY },
    });
  }

  sendMouseMoveRelative(dx: number, dy: number): void {
    if (!this.authenticated) return;
    this.sendSessionMessage({
      mouse_event: { mask: 5, x: Math.round(dx), y: Math.round(dy) },
    });
  }

  sendMouseButton(button: number, down: boolean, x: number, y: number): void {
    if (!this.authenticated) return;
    // 0: left(1), 2: right(2), 1: middle(4), 3: back(8), 4: forward(16)
    const btnFlag =
      button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : button === 3 ? 8 : button === 4 ? 16 : 1;
    this.lastMouseX = Math.round(x);
    this.lastMouseY = Math.round(y);
    if (down) {
      this.heldMouseButtons.add(button);
    } else {
      this.heldMouseButtons.delete(button);
    }
    const mask = (btnFlag << 3) | (down ? 1 : 2);
    this.sendSessionMessage({
      mouse_event: { mask, x: this.lastMouseX, y: this.lastMouseY },
    });
  }

  sendMouseWheel(deltaX: number, deltaY: number): void {
    if (!this.authenticated) return;
    this.sendSessionMessage({
      mouse_event: {
        mask: 3,
        x: Math.round(-deltaX / 40),
        y: Math.round(-deltaY / 40),
      },
    });
  }

  /**
   * Sends a native multi-touch frame (PointerDeviceEvent.multi_touch) to the controlled host.
   * Coordinates x, y are normalized 0.0..1.0 within the target display.
   * phase: 1 = DOWN, 2 = MOVE, 3 = UP, 4 = CANCEL.
   */
  sendMultiTouchFrame(
    display: number,
    contacts: Array<{
      id: number;
      phase: 1 | 2 | 3 | 4;
      x: number;
      y: number;
      pressure?: number;
      contactWidth?: number;
      contactHeight?: number;
    }>,
    cancelAll = false,
  ): void {
    if (!this.authenticated) return;
    if (cancelAll) {
      this.touchActiveDisplay = null;
    } else {
      const anyStillActive = contacts.some((c) => c.phase === 1 || c.phase === 2);
      this.touchActiveDisplay = anyStillActive ? display : null;
    }
    this.sendSessionMessage({
      pointer_device_event: {
        multi_touch: {
          display,
          cancel_all: cancelAll,
          timestamp_us: Math.round(performance.now() * 1000),
          contacts: contacts.map((c) => ({
            id: c.id >>> 0,
            phase: c.phase,
            x: Math.min(1, Math.max(0, c.x)),
            y: Math.min(1, Math.max(0, c.y)),
            contact_width: c.contactWidth || 0,
            contact_height: c.contactHeight || 0,
            pressure: c.pressure ?? 0.5,
            orientation: -1,
          })),
        },
      },
    });
  }

  sendPenEvent(evt: PenInputPayload): void {
    if (!this.authenticated) return;
    if (evt.phase === 4 || (evt.phase === 3 && !evt.inRange)) {
      this.penActiveDisplay = null;
    } else {
      this.penActiveDisplay = evt.display;
    }
    this.sendSessionMessage({
      pointer_device_event: {
        pen_event: {
          display: evt.display,
          phase: evt.phase,
          x: Math.min(1, Math.max(0, evt.x)),
          y: Math.min(1, Math.max(0, evt.y)),
          pressure: evt.pressure ?? 0,
          tilt_x: Math.round(evt.tiltX ?? 0),
          tilt_y: Math.round(evt.tiltY ?? 0),
          rotation: evt.rotation ?? -1,
          buttons: evt.buttons ?? 0,
          in_range: evt.inRange,
        },
      },
    });
  }

  sendKeyPayload(payload: RustDeskKeyPayload, down: boolean): void {
    if (!this.authenticated) return;
    const id = keyPayloadId(payload);
    if (down) {
      this.heldKeys.set(id, payload);
    } else {
      this.heldKeys.delete(id);
    }
    this.sendSessionMessage({
      key_event: {
        down,
        press: false,
        ...payload,
      },
    });
  }

  /**
   * Cleanly cancels any active multi-touch contacts, stylus state, held mouse buttons,
   * and held keys on the remote host (called on blur, visibilitychange, mode switch,
   * display switch, permission revocation, and disconnect).
   */
  releaseAllInputs(forceCancelTouchDisplay?: number): void {
    const hadInput =
      this.touchActiveDisplay !== null ||
      forceCancelTouchDisplay !== undefined ||
      this.penActiveDisplay !== null ||
      this.heldMouseButtons.size > 0 ||
      this.heldKeys.size > 0;
    if (!hadInput) return;

    rwcLog.debug('input', 'Releasing all active remote inputs', {
      touchDisplay: this.touchActiveDisplay ?? forceCancelTouchDisplay,
      penDisplay: this.penActiveDisplay,
      heldButtons: this.heldMouseButtons.size,
      heldKeys: this.heldKeys.size,
    });

    const touchDisp = this.touchActiveDisplay ?? forceCancelTouchDisplay;
    if (touchDisp !== undefined && touchDisp !== null) {
      this.sendMultiTouchFrame(touchDisp, [], true);
    }
    if (this.penActiveDisplay !== null) {
      this.sendPenEvent({
        display: this.penActiveDisplay,
        phase: 4,
        x: 0,
        y: 0,
        inRange: false,
      });
    }
    if (this.heldMouseButtons.size > 0) {
      const buttons = Array.from(this.heldMouseButtons);
      for (const btn of buttons) {
        this.sendMouseButton(btn, false, this.lastMouseX, this.lastMouseY);
      }
    }
    if (this.heldKeys.size > 0) {
      const keys = Array.from(this.heldKeys.values());
      for (const kp of keys) {
        this.sendKeyPayload(kp, false);
      }
    }
  }

  sendCtrlAltDel(): void {
    this.sendSessionMessage({
      key_event: {
        down: true,
        press: true,
        control_key: CTRL_ALT_DEL_CONTROL_KEY,
      },
    });
  }

  typeUnicodeText(text: string): void {
    if (!this.authenticated) return;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp === undefined) continue;
      if (cp === 0x0a) {
        this.sendKeyPayload({ control_key: 27 }, true);
        this.sendKeyPayload({ control_key: 27 }, false);
      } else if (cp >= 0x20 && cp <= 0x7e) {
        this.sendKeyPayload({ chr: cp }, true);
        this.sendKeyPayload({ chr: cp }, false);
      } else {
        this.sendKeyPayload({ unicode: cp }, true);
        this.sendKeyPayload({ unicode: cp }, false);
      }
    }
  }

  sendClipboardText(text: string): void {
    this.sendSessionMessage({
      clipboard: {
        compress: false,
        format: 0,
        content: new TextEncoder().encode(text),
      },
    });
  }

  sendClipboardImagePng(pngBytes: Uint8Array): void {
    this.sendSessionMessage({
      multi_clipboards: {
        clipboards: [
          {
            compress: false,
            format: 22, // ClipboardFormat::ImagePng
            content: pngBytes,
          },
        ],
      },
    });
  }

  switchDisplay(displayIndex: number): void {
    if (!this.authenticated) return;
    if (displayIndex === this.currentDisplay) return;
    this.releaseAllInputs();
    this.currentDisplay = displayIndex;
    const disp = this.displays[displayIndex];
    this.renderer.resetForDisplaySwitch(disp?.width, disp?.height);
    rwcLog.info('display', `Switching to display #${displayIndex}`);
    this.sendSessionMessage({
      misc: {
        switch_display: {
          display: displayIndex,
        },
      },
    });
    // Hosts > 1.2.4 keep the old display subscribed on SwitchDisplay until CaptureDisplays
    // replaces the active set; sending `capture_displays.set` immediately unsubscribes old
    // displays so two independent video streams never interleave into one decoder.
    if (this.peerSupportsCaptureDisplays) {
      this.sendSessionMessage({
        misc: {
          capture_displays: {
            set: [displayIndex],
          },
        },
      });
    }
    this.requestRefresh();
  }

  requestRefresh(): void {
    this.sendSessionMessage({
      misc: {
        refresh_video: true,
      },
    });
  }

  private async emitMetrics(): Promise<void> {
    if (this.closed) return;
    this.metricsTickCount += 1;
    const { decoded: fps, received: receivedFps, overflows, droppedWhileWaiting } =
      this.renderer.resetWindowCounts();
    const dec = this.renderer.getStats();
    const bitrateKbps = Math.round((this.bytesInWindow * 8) / 1000);
    this.bytesInWindow = 0;

    this.updateAdaptiveFpsBackpressure(
      fps,
      receivedFps,
      dec.decodeQueueSize,
      overflows,
      droppedWhileWaiting,
      dec.isSoftware,
    );

    if (this.activeTransport === 'webrtc' && this.webrtc) {
      const rtcRtt = await this.webrtc.getRttMs();
      if (rtcRtt !== null) this.lastRttMs = rtcRtt;
    } else if (this.activeTransport === 'ws' && this.authenticated && this.metricsTickCount % 2 === 0) {
      this.sendMediaMessage({
        test_delay: {
          time: Date.now(),
          from_client: true,
        },
      });
    }

    this.callbacks.onMetrics({
      route: this.routeKind,
      codec: dec.codec,
      width: dec.width,
      height: dec.height,
      fps,
      bitrateKbps,
      rttMs: this.lastRttMs,
      relayHost: this.relayHost || undefined,
      decodeQueueSize: dec.decodeQueueSize,
      ...this.hostTelemetry,
    });
  }

  private fail(message: string): void {
    rwcLog.error('session', `Session failed: ${message}`);
    this.callbacks.onError(message);
    this.close(message, true);
  }

  close(reason = '会话已结束', remoteInitiated = false): void {
    if (this.closed) return;
    if (!remoteInitiated) {
      this.localClosing = true;
      // Best-effort release of any active touch contacts / mouse buttons / keys before socket teardown.
      try {
        this.releaseAllInputs();
      } catch {
        // ignore send errors during teardown
      }
    }
    this.closed = true;
    rwcLog.info('session', `Closing session (remoteInitiated=${remoteInitiated}): ${reason}`);
    this.clearFallbackTimer();
    if (this.metricsTimer !== null) {
      window.clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
    this.renderer.close();
    this.audioPlayer.close();
    this.webrtc?.close();
    try {
      this.sigWs?.close();
    } catch {}
    try {
      this.relayWs?.close();
    } catch {}
    this.callbacks.onClosed(reason, remoteInitiated);
  }
}
