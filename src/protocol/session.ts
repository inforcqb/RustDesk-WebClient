import type { ActiveRouteKind, ConnectTarget, ServerConfig, SessionMetrics } from '@/types';
import { buildWsUrl } from '@/services/config';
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
import { WebCodecsRenderer, type VideoCodecKind } from './mediaDecoder';
import { BrowserWebRtcTransport } from './webrtcTransport';

export interface DisplaySummary {
  index: number;
  name: string;
  width: number;
  height: number;
}

export interface SessionCallbacks {
  onStatus: (status: string, route: ActiveRouteKind) => void;
  onPeerInfo: (info: { hostname: string; username: string; displays: DisplaySummary[]; currentDisplay: number }) => void;
  onPasswordRequired: (hint?: string) => void;
  onMetrics: (metrics: SessionMetrics) => void;
  onClipboard: (text: string) => void;
  onError: (message: string) => void;
  onClosed: (reason: string) => void;
}

const WEBRTC_RACE_TIMEOUT_MS = 4500;

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

export class RustDeskWebSession {
  private sigWs: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private webrtc: BrowserWebRtcTransport | null = null;
  private activeTransport: 'none' | 'webrtc' | 'ws' = 'none';
  private routeKind: ActiveRouteKind = 'connecting';
  private encryptor: SodiumEncryptor | null = null;
  private renderer: WebCodecsRenderer;

  private relayHost = '';
  private fallbackTimer: number | null = null;
  private metricsTimer: number | null = null;
  private bytesInWindow = 0;
  private lastRttMs = 0;
  private pendingHash: { salt: string; challenge: string } | null = null;
  private peerHostname = '';
  private closed = false;

  constructor(
    private readonly target: ConnectTarget,
    private readonly serverConfig: ServerConfig,
    private readonly authToken: string,
    canvas: HTMLCanvasElement,
    private readonly callbacks: SessionCallbacks,
  ) {
    this.renderer = new WebCodecsRenderer(canvas);
  }

  async start(): Promise<void> {
    if (!WebCodecsRenderer.isSupported()) {
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        this.callbacks.onError(
          '当前页面处于非安全上下文（明文 HTTP），浏览器已禁用 WebCodecs；请通过 HTTPS 或 http://localhost 访问，或在浏览器 flags 中将该地址加入安全源。',
        );
      } else {
        this.callbacks.onError(
          '当前浏览器不支持 WebCodecs 硬件解码，请升级至最新版 Chrome / Edge / Safari。',
        );
      }
      return;
    }

    const sigUrl = buildWsUrl(this.serverConfig.idServer, 'id', this.serverConfig);
    this.callbacks.onStatus(`正在连接信令服务器 ${sigUrl}...`, 'connecting');

    const ws = new WebSocket(sigUrl);
    ws.binaryType = 'arraybuffer';
    this.sigWs = ws;

    ws.onopen = async () => {
      if (this.closed) return;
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
        // Respond to hbbs 15s empty-frame heartbeat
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

    ws.onclose = () => {
      if (!this.closed && this.activeTransport === 'none') {
        this.fail('信令连接已关闭');
      }
    };

    this.metricsTimer = window.setInterval(() => {
      void this.emitMetrics();
    }, 1000);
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
          this.callbacks.onStatus(
            route === 'webrtc-p2p' ? 'WebRTC P2P 直连已建立，正在握手...' : 'WebRTC TURN 已建立，正在握手...',
            route,
          );
        },
        onMessage: (bytes) => {
          if (this.activeTransport === 'webrtc') {
            void this.handleMediaBytes(bytes);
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
            this.close(reason);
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
        nat_type: 2, // SYMMETRIC (browser cannot do raw UDP punch; relies on WebRTC ICE or WSS relay)
        licence_key: this.serverConfig.key || undefined,
        conn_type: 0, // DEFAULT_CONN
        token: this.authToken || undefined,
        version: '1.5.5',
        force_relay: this.target.transport === 'ws',
        webrtc_sdp_offer: webrtcOffer || undefined,
      },
    });
    this.sigWs?.send(req);
    this.callbacks.onStatus(
      tryWebRtc ? '已发送连接请求（WebRTC P2P 优先）...' : '已发送连接请求（WSS 中继）...',
      'connecting',
    );
  }

  private async handleSignalingMessage(msg: Record<string, any>): Promise<void> {
    if (msg.punch_hole_response) {
      const phr = msg.punch_hole_response;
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
      if (phr.failure === 0 && !phr.relay_server && !phr.webrtc_sdp_answer && !phr.socket_addr?.length) {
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

      // No WebRTC answer returned (e.g. older peer or forced WS): fall back immediately to WSS relay
      if (this.target.transport === 'webrtc') {
        this.fail('对端未返回 WebRTC Answer（可能版本过旧或禁用了 WebRTC）');
        return;
      }
      this.requestWssRelay();
      return;
    }

    if (msg.relay_response) {
      const rr = msg.relay_response;
      if (rr.refuse_reason) {
        this.fail(`对端拒绝中继连接：${rr.refuse_reason}`);
        return;
      }
      if (rr.relay_server) {
        this.relayHost = String(rr.relay_server);
      }
      if (rr.webrtc_sdp_answer && this.webrtc && this.activeTransport === 'none' && this.target.transport !== 'ws') {
        this.callbacks.onStatus('收到对端 WebRTC Answer，正在尝试 P2P 直连...', 'connecting');
        await this.webrtc.applyAnswerEndpoint(String(rr.webrtc_sdp_answer));
        if (this.target.transport === 'auto') {
          this.scheduleWssFallback();
        }
        return;
      }
      if (rr.uuid && this.activeTransport === 'none') {
        this.connectWssRelay(String(rr.uuid), this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer);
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
    const relayServer = this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer;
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
    this.connectWssRelay(uuid, relayServer);
  }

  private connectWssRelay(uuid: string, relayHost: string): void {
    if (this.closed || this.relayWs) return;
    this.relayHost = relayHost;
    const relayUrl = buildWsUrl(relayHost, 'relay', this.serverConfig);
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
      // Close aborted WebRTC attempt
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
      this.callbacks.onStatus('WSS 中继已配对，正在进行端到端加密握手...', 'wss-relay');
    };

    ws.onmessage = (evt) => {
      if (this.closed || this.activeTransport !== 'ws' || !(evt.data instanceof ArrayBuffer)) return;
      void this.handleMediaBytes(new Uint8Array(evt.data));
    };

    ws.onerror = () => {
      if (!this.closed && this.activeTransport !== 'webrtc') {
        this.fail(`无法连接中继节点 ${relayUrl}`);
      }
    };

    ws.onclose = () => {
      if (!this.closed && this.activeTransport === 'ws') {
        this.close('WSS 中继连接已断开');
      }
    };
  }

  private sendMediaMessage(payload: Record<string, any>): void {
    const plain = encodeMessage(payload);
    if (this.activeTransport === 'webrtc' && this.webrtc) {
      // WebRTC DataChannel is already DTLS-encrypted
      this.webrtc.send(plain);
      return;
    }
    if (this.activeTransport === 'ws' && this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
      const wire = this.encryptor ? this.encryptor.encrypt(plain) : plain;
      this.relayWs.send(wire);
    }
  }

  private async handleMediaBytes(raw: Uint8Array): Promise<void> {
    if (raw.length === 0) return;
    this.bytesInWindow += raw.length;

    let plain = raw;
    if (this.activeTransport === 'ws' && this.encryptor) {
      try {
        plain = this.encryptor.decrypt(raw);
      } catch {
        this.fail('端到端加密解密失败（密钥不匹配或数据损坏）');
        return;
      }
    }

    let msg: Record<string, any>;
    try {
      msg = decodeMessage(plain);
    } catch {
      return;
    }

    if (msg.signed_id) {
      await this.handleSignedId(msg.signed_id.id);
      return;
    }

    if (msg.hash) {
      this.pendingHash = {
        salt: String(msg.hash.salt || ''),
        challenge: String(msg.hash.challenge || ''),
      };
      if (this.target.password) {
        await this.submitPassword(this.target.password);
      } else {
        this.callbacks.onPasswordRequired('请输入目标设备访问密码');
      }
      return;
    }

    if (msg.login_response) {
      const lr = msg.login_response;
      if (lr.error) {
        if (String(lr.error).toLowerCase().includes('password') || String(lr.error).includes('密码')) {
          this.callbacks.onPasswordRequired(String(lr.error));
        } else {
          this.fail(String(lr.error));
        }
        return;
      }
      if (lr.peer_info) {
        const pi = lr.peer_info;
        this.peerHostname = String(pi.hostname || this.target.id);
        const displays: DisplaySummary[] = Array.isArray(pi.displays)
          ? pi.displays.map((d: any, idx: number) => ({
              index: idx,
              name: String(d.name || `Display ${idx + 1}`),
              width: Number(d.width || 0),
              height: Number(d.height || 0),
            }))
          : [];
        this.callbacks.onPeerInfo({
          hostname: this.peerHostname,
          username: String(pi.username || ''),
          displays,
          currentDisplay: Number(pi.current_display || 0),
        });
        this.callbacks.onStatus('已连接', this.routeKind);
      }
      return;
    }

    if (msg.video_frame) {
      this.handleVideoFrame(msg.video_frame);
      return;
    }

    if (msg.clipboard && msg.clipboard.content instanceof Uint8Array) {
      const text = new TextDecoder().decode(msg.clipboard.content);
      this.callbacks.onClipboard(text);
      return;
    }

    if (msg.test_delay) {
      const td = msg.test_delay;
      if (td.from_client) {
        const now = Date.now();
        if (typeof td.time === 'number' && td.time > 0 && now >= td.time) {
          this.lastRttMs = now - td.time;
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
    if (this.activeTransport === 'ws' && idPk.pk.length > 0) {
      const { asymmetricValue, symmetricValue, encryptor } = await createSessionKeyHandshake(idPk.pk);
      // Send PublicKey in plaintext first, then activate NaCl secretbox for subsequent frames
      const pkMsg = encodeMessage({
        public_key: {
          asymmetric_value: asymmetricValue,
          symmetric_value: symmetricValue,
        },
      });
      this.relayWs?.send(pkMsg);
      this.encryptor = encryptor;
    } else if (this.activeTransport === 'webrtc') {
      // WebRTC DTLS already encrypts; reply with empty PublicKey to advance peer state machine
      this.sendMediaMessage({
        public_key: {
          asymmetric_value: new Uint8Array(0),
          symmetric_value: new Uint8Array(0),
        },
      });
    }
  }

  async submitPassword(password: string): Promise<void> {
    if (!this.pendingHash) return;
    const hashed = await computeRustDeskPasswordHash(
      password,
      this.pendingHash.salt,
      this.pendingHash.challenge,
    );
    this.sendMediaMessage({
      login_request: {
        username: this.target.id,
        password: hashed,
        my_id: 'webclient2',
        my_name: 'RustDesk WebClient',
        option: {
          supported_decoding: {
            ability_vp9: 1,
            ability_h264: 1,
            ability_h265: 1,
            ability_av1: 1,
            prefer_h264: true,
          },
        },
        version: '1.5.5',
      },
    });
  }

  private handleVideoFrame(vf: Record<string, any>): void {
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
    this.sendMediaMessage({
      mouse_event: { mask: 0, x: Math.round(x), y: Math.round(y) },
    });
  }

  sendMouseButton(button: number, down: boolean, x: number, y: number): void {
    // RustDesk MouseEvent mask: (buttonFlag << 3) | (down ? 1 : 2)
    const btnFlag = button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 1;
    const mask = (btnFlag << 3) | (down ? 1 : 2);
    this.sendMediaMessage({
      mouse_event: { mask, x: Math.round(x), y: Math.round(y) },
    });
  }

  sendMouseWheel(deltaX: number, deltaY: number): void {
    const mask = 3; // wheel event
    this.sendMediaMessage({
      mouse_event: {
        mask,
        x: Math.round(-deltaX / 40),
        y: Math.round(-deltaY / 40),
      },
    });
  }

  sendKey(chr: number, down: boolean): void {
    this.sendMediaMessage({
      key_event: {
        down,
        press: false,
        chr,
      },
    });
  }

  sendClipboard(text: string): void {
    this.sendMediaMessage({
      clipboard: {
        compress: false,
        content: new TextEncoder().encode(text),
      },
    });
  }

  switchDisplay(displayIndex: number): void {
    this.sendMediaMessage({
      misc: {
        switch_display: {
          display: displayIndex,
        },
      },
    });
  }

  requestRefresh(): void {
    this.sendMediaMessage({
      misc: {
        refresh_video: true,
      },
    });
  }

  private async emitMetrics(): Promise<void> {
    if (this.closed) return;
    const fps = this.renderer.resetDecodedCount();
    const dec = this.renderer.getStats();
    const bitrateKbps = Math.round((this.bytesInWindow * 8) / 1000);
    this.bytesInWindow = 0;

    if (this.activeTransport === 'webrtc' && this.webrtc) {
      const rtcRtt = await this.webrtc.getRttMs();
      if (rtcRtt !== null) this.lastRttMs = rtcRtt;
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
    });
  }

  private fail(message: string): void {
    this.callbacks.onError(message);
    this.close(message);
  }

  close(reason = '会话已结束'): void {
    if (this.closed) return;
    this.closed = true;
    this.clearFallbackTimer();
    if (this.metricsTimer !== null) {
      window.clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
    this.renderer.close();
    this.webrtc?.close();
    try {
      this.sigWs?.close();
    } catch {}
    try {
      this.relayWs?.close();
    } catch {}
    this.callbacks.onClosed(reason);
  }
}
