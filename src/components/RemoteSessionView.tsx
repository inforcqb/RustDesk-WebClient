import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  Clipboard,
  Fingerprint,
  Hand,
  Keyboard,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  Power,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  ActiveRouteKind,
  CodecPreference,
  ConnectTarget,
  QualityPreset,
  RemoteClipboardPayload,
  ServerConfig,
  SessionMetrics,
  TransportPreference,
} from '@/types';
import type { I18nKey } from '@/i18n';
import {
  type CustomVideoPolicyPrefs,
  type TouchInputMode,
  type WebClientPreferences,
  getSavedPassword,
  removeSavedPassword,
  savePeerPassword,
  savePreferences,
} from '@/services/preferences';
import { mapBrowserKeyEvent } from '@/protocol/keymap';
import {
  type AuthPromptState,
  type DisplaySummary,
  RustDeskWebSession,
} from '@/protocol/session';
import { KvmClipboardDialog } from './KvmClipboardDialog';

interface RemoteSessionViewProps {
  t: Record<I18nKey, string>;
  target: ConnectTarget;
  serverConfig: ServerConfig;
  authToken: string;
  clientDisplayName: string;
  preferences: WebClientPreferences;
  onRouteResolved: (route: ActiveRouteKind, hostname?: string) => void;
  onHotSwitchTransport: (next: TransportPreference) => void;
  onExit: () => void;
}

export const RemoteSessionView: React.FC<RemoteSessionViewProps> = ({
  t,
  target,
  serverConfig,
  authToken,
  clientDisplayName,
  preferences,
  onRouteResolved,
  onHotSwitchTransport,
  onExit,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imeInputRef = useRef<HTMLInputElement | null>(null);
  const sessionRef = useRef<RustDeskWebSession | null>(null);

  const [statusText, setStatusText] = useState(t.connecting);
  const [route, setRoute] = useState<ActiveRouteKind>('connecting');
  const [connected, setConnected] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [remoteClosedReason, setRemoteClosedReason] = useState<string | null>(null);
  const [authState, setAuthState] = useState<AuthPromptState | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [rememberPassword, setRememberPassword] = useState(true);
  const pendingPasswordRef = useRef<string>('');

  const [showHud, setShowHud] = useState(true);
  const [showMenu, setShowMenu] = useState(false);
  const [showClipboard, setShowClipboard] = useState(false);
  const [unreadClip, setUnreadClip] = useState(false);
  const [remoteClip, setRemoteClip] = useState<RemoteClipboardPayload | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [scaleMode, setScaleMode] = useState<'fit' | 'original'>('fit');
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [canvasPan, setCanvasPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [touchMode, setTouchMode] = useState<TouchInputMode>(preferences.defaultTouchMode);
  const [codecPref, setCodecPref] = useState<CodecPreference>('auto');
  const [qualityPref, setQualityPref] = useState<QualityPreset | 'custom'>('balanced');
  const [customPolicy, setCustomPolicy] = useState<CustomVideoPolicyPrefs>(
    preferences.customVideoPolicy,
  );

  const [displays, setDisplays] = useState<DisplaySummary[]>([]);
  const [currentDisplay, setCurrentDisplay] = useState(0);
  const [peerHostname, setPeerHostname] = useState(target.alias || target.id);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: window.innerWidth,
    h: window.innerHeight,
  });

  const [metrics, setMetrics] = useState<SessionMetrics>({
    route: 'connecting',
    codec: '-',
    width: 0,
    height: 0,
    fps: 0,
    bitrateKbps: 0,
    rttMs: 0,
  });

  // Track active touch pointers for native multi-touch, canvas pinch-zoom/pan, two-finger scroll & long-press
  const activeTouchesRef = useRef<
    Map<
      number,
      { x: number; y: number; startX: number; startY: number; startTime: number; pressure: number }
    >
  >(new Map());
  const pinchRef = useRef<{
    lastDist: number;
    lastMidX: number;
    lastMidY: number;
    wasPinching: boolean;
  } | null>(null);
  const canvasZoomRef = useRef(1);
  const longPressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    canvasZoomRef.current = canvasZoom;
  }, [canvasZoom]);

  // Block native browser pinch-zoom and overscroll on the remote viewport (Chrome Android & iOS Safari)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const preventNativeZoom = (ev: Event) => {
      const targetEl = ev.target as Node | null;
      if (targetEl === el || targetEl === canvasRef.current) {
        ev.preventDefault();
      }
    };
    el.addEventListener('touchmove', preventNativeZoom, { passive: false });
    el.addEventListener('gesturestart', preventNativeZoom, { passive: false });
    el.addEventListener('gesturechange', preventNativeZoom, { passive: false });
    return () => {
      el.removeEventListener('touchmove', preventNativeZoom);
      el.removeEventListener('gesturestart', preventNativeZoom);
      el.removeEventListener('gesturechange', preventNativeZoom);
    };
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportSize({
          w: Math.max(1, Math.floor(entry.contentRect.width)),
          h: Math.max(1, Math.floor(entry.contentRect.height)),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setConnected(false);
    setErrorText(null);
    setRemoteClosedReason(null);
    setAuthState(null);
    setRoute('connecting');

    const effectiveTarget: ConnectTarget = {
      ...target,
      password: target.password || getSavedPassword(target.id),
    };
    const session = new RustDeskWebSession(
      effectiveTarget,
      serverConfig,
      authToken,
      clientDisplayName,
      canvas,
      {
        onStatus: (status, nextRoute) => {
          setStatusText(status);
          setRoute(nextRoute);
        },
        onPeerInfo: (info) => {
          if (pendingPasswordRef.current) {
            if (rememberPassword) {
              savePeerPassword(target.id, pendingPasswordRef.current);
            }
            pendingPasswordRef.current = '';
          }
          setConnected(true);
          setAuthState(null);
          setErrorText(null);
          setRemoteClosedReason(null);
          setPeerHostname(info.hostname || target.alias || target.id);
          setDisplays(info.displays);
          setCurrentDisplay(info.currentDisplay);
          onRouteResolved(route, info.hostname);
        },
        onAuthState: (state) => {
          if (state?.error) {
            removeSavedPassword(target.id);
            pendingPasswordRef.current = '';
          }
          setAuthState(state);
        },
        onFrameSize: (w, h) => {
          setFrameSize({ w, h });
        },
        onMetrics: (m) => {
          setMetrics(m);
          setRoute(m.route);
        },
        onClipboard: (payload) => {
          setRemoteClip((prev) => {
            if (prev?.imageUrl) URL.revokeObjectURL(prev.imageUrl);
            return payload;
          });
          setUnreadClip(true);
          if (preferences.autoClipboardSync && payload.kind === 'text' && payload.text) {
            void navigator.clipboard?.writeText(payload.text).catch(() => {});
          }
        },
        onError: (msg) => {
          setErrorText(msg);
        },
        onClosed: (reason, remoteInitiated) => {
          setConnected(false);
          setStatusText(reason);
          if (remoteInitiated) {
            setRemoteClosedReason(reason);
          }
        },
      },
    );
    sessionRef.current = session;
    void session.start();

    return () => {
      session.close();
      sessionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.id, target.transport]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Compute exact aspect-ratio CSS box so the canvas never crops or introduces hidden letterbox drift.
  const activeDisplay = displays[currentDisplay];
  const logicalW = activeDisplay?.width || frameSize.w || 1280;
  const logicalH = activeDisplay?.height || frameSize.h || 720;

  let canvasStyle: React.CSSProperties;
  if (scaleMode === 'original') {
    const dpr = window.devicePixelRatio || 1;
    canvasStyle = {
      width: `${Math.round(logicalW / dpr)}px`,
      height: `${Math.round(logicalH / dpr)}px`,
    };
  } else {
    const scale = Math.min(viewportSize.w / logicalW, viewportSize.h / logicalH);
    canvasStyle = {
      width: `${Math.max(1, Math.floor(logicalW * scale))}px`,
      height: `${Math.max(1, Math.floor(logicalH * scale))}px`,
    };
  }

  const toNormalizedCanvasCoords = (clientX: number, clientY: number): { nx: number; ny: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { nx: 0, ny: 0 };
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { nx: 0, ny: 0 };
    return {
      nx: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      ny: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  const toRemoteDesktopCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const { nx, ny } = toNormalizedCanvasCoords(clientX, clientY);
    const baseX = activeDisplay?.x || 0;
    const baseY = activeDisplay?.y || 0;
    return {
      x: baseX + nx * logicalW,
      y: baseY + ny * logicalH,
    };
  };

  const emitNativeTouchFrame = (changedId: number, changedPhase: 1 | 2 | 3 | 4) => {
    const contacts: Array<{
      id: number;
      phase: 1 | 2 | 3 | 4;
      x: number;
      y: number;
      pressure: number;
    }> = [];
    for (const [pid, pt] of activeTouchesRef.current.entries()) {
      const { nx, ny } = toNormalizedCanvasCoords(pt.x, pt.y);
      contacts.push({
        id: pid,
        phase: pid === changedId ? changedPhase : 2,
        x: nx,
        y: ny,
        pressure: pt.pressure,
      });
    }
    if (contacts.length > 0) {
      sessionRef.current?.sendMultiTouchFrame(currentDisplay, contacts, false);
    }
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    sessionRef.current?.unlockAudio();
    canvasRef.current?.focus();
    canvasRef.current?.setPointerCapture(e.pointerId);

    if (e.pointerType !== 'touch') {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      sessionRef.current?.sendMouseButton(e.button, true, x, y);
      return;
    }

    activeTouchesRef.current.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      startTime: Date.now(),
      pressure: e.pressure > 0 ? e.pressure : 0.5,
    });

    if (touchMode === 'native') {
      clearLongPress();
      emitNativeTouchFrame(e.pointerId, 1);
      return;
    }

    if (activeTouchesRef.current.size === 2) {
      clearLongPress();
      const pts = Array.from(activeTouchesRef.current.values());
      pinchRef.current = {
        lastDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        lastMidX: (pts[0].x + pts[1].x) / 2,
        lastMidY: (pts[0].y + pts[1].y) / 2,
        wasPinching: false,
      };
      return;
    }

    if (activeTouchesRef.current.size === 1 && touchMode === 'direct') {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      sessionRef.current?.sendMouseMove(x, y);
      clearLongPress();
      longPressTimerRef.current = window.setTimeout(() => {
        // Long press triggers right-click in direct touch mouse mode
        sessionRef.current?.sendMouseButton(2, true, x, y);
        sessionRef.current?.sendMouseButton(2, false, x, y);
        longPressTimerRef.current = null;
      }, 520);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType !== 'touch') {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      sessionRef.current?.sendMouseMove(x, y);
      return;
    }

    const prev = activeTouchesRef.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    prev.pressure = e.pressure > 0 ? e.pressure : prev.pressure;

    if (touchMode === 'native') {
      emitNativeTouchFrame(e.pointerId, 2);
      return;
    }

    if (Math.hypot(e.clientX - prev.startX, e.clientY - prev.startY) > 8) {
      clearLongPress();
    }

    if (activeTouchesRef.current.size === 2) {
      const pts = Array.from(activeTouchesRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const pinch = pinchRef.current;
      if (pinch && pinch.lastDist > 0) {
        const distDelta = Math.abs(dist - pinch.lastDist);
        const panDx = midX - pinch.lastMidX;
        const panDy = midY - pinch.lastMidY;

        if (distDelta > 1.8 || canvasZoomRef.current > 1.02 || pinch.wasPinching) {
          const ratio = dist / pinch.lastDist;
          const nextZoom = Math.min(4, Math.max(1, canvasZoomRef.current * ratio));
          pinch.wasPinching = true;
          canvasZoomRef.current = nextZoom;
          setCanvasZoom(nextZoom);
          if (nextZoom <= 1.02) {
            setCanvasPan({ x: 0, y: 0 });
          } else {
            setCanvasPan((p) => ({
              x: Math.max(-viewportSize.w * 1.5, Math.min(viewportSize.w * 1.5, p.x + panDx)),
              y: Math.max(-viewportSize.h * 1.5, Math.min(viewportSize.h * 1.5, p.y + panDy)),
            }));
          }
        } else {
          // Parallel two-finger swipe at 1.0x zoom -> remote scroll wheel
          sessionRef.current?.sendMouseWheel(-panDx * 2, -panDy * 2);
        }
        pinch.lastDist = dist;
        pinch.lastMidX = midX;
        pinch.lastMidY = midY;
      }
      return;
    }

    if (activeTouchesRef.current.size === 1) {
      if (touchMode === 'trackpad') {
        sessionRef.current?.sendMouseMoveRelative(dx * 1.4, dy * 1.4);
      } else {
        const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
        sessionRef.current?.sendMouseMove(x, y);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearLongPress();
    if (e.pointerType !== 'touch') {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      sessionRef.current?.sendMouseButton(e.button, false, x, y);
      return;
    }

    const prev = activeTouchesRef.current.get(e.pointerId);
    if (!prev) return;
    prev.x = e.clientX;
    prev.y = e.clientY;

    if (touchMode === 'native') {
      const phase: 3 | 4 = e.type === 'pointercancel' ? 4 : 3;
      emitNativeTouchFrame(e.pointerId, phase);
      activeTouchesRef.current.delete(e.pointerId);
      return;
    }

    const touchCountBefore = activeTouchesRef.current.size;
    const wasPinching = Boolean(pinchRef.current?.wasPinching);
    activeTouchesRef.current.delete(e.pointerId);
    if (activeTouchesRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (wasPinching) return;

    const moved = Math.hypot(e.clientX - prev.startX, e.clientY - prev.startY);
    const elapsed = Date.now() - prev.startTime;

    if (moved < 10 && elapsed < 420) {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      if (touchCountBefore === 2) {
        // Two-finger tap -> right click
        sessionRef.current?.sendMouseButton(2, true, x, y);
        sessionRef.current?.sendMouseButton(2, false, x, y);
      } else if (touchCountBefore === 1) {
        // Single tap -> left click
        sessionRef.current?.sendMouseButton(0, true, x, y);
        sessionRef.current?.sendMouseButton(0, false, x, y);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const mapped = mapBrowserKeyEvent(e);
    if (mapped) sessionRef.current?.sendKeyPayload(mapped, true);
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const mapped = mapBrowserKeyEvent(e);
    if (mapped) sessionRef.current?.sendKeyPayload(mapped, false);
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    pendingPasswordRef.current = passwordInput;
    setStatusText('正在验证密码...');
    void sessionRef.current?.submitPassword(passwordInput);
    setPasswordInput('');
  };

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      void document.documentElement.requestFullscreen().catch(() => {});
    } else if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const routeLabel =
    route === 'webrtc-p2p'
      ? 'WebRTC P2P'
      : route === 'webrtc-relay'
        ? 'WebRTC TURN'
        : route === 'wss-relay'
          ? 'WSS Relay'
          : t.connecting;

  return (
    <div
      ref={viewportRef}
      className="remote-viewport"
      style={{
        overflow: scaleMode === 'original' ? 'auto' : 'hidden',
        alignItems: scaleMode === 'original' ? 'flex-start' : 'center',
        justifyContent: scaleMode === 'original' ? 'flex-start' : 'center',
      }}
    >
      <div className="remote-floating-bar">
        <span className="remote-bar-peer">{peerHostname}</span>
        <span
          className={`status-pill ${
            route === 'webrtc-p2p'
              ? 'is-webrtc'
              : route === 'wss-relay' || route === 'webrtc-relay'
                ? 'is-relay'
                : ''
          }`}
        >
          {routeLabel}
        </span>

        {connected && (
          <button
            type="button"
            className="icon-btn"
            title={route === 'wss-relay' ? t.hotSwitchWebRtc : t.hotSwitchWss}
            onClick={() => onHotSwitchTransport(route === 'wss-relay' ? 'webrtc' : 'ws')}
          >
            <ArrowLeftRight size={15} />
          </button>
        )}

        {displays.length > 1 && (
          <button
            type="button"
            className="icon-btn"
            title={`Display ${currentDisplay + 1}/${displays.length}`}
            onClick={() => {
              const next = (currentDisplay + 1) % displays.length;
              setCurrentDisplay(next);
              sessionRef.current?.switchDisplay(next);
            }}
          >
            <Monitor size={16} />
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          title={t.clipboardTitle}
          style={{ position: 'relative' }}
          onClick={() => {
            setShowClipboard(true);
            setUnreadClip(false);
          }}
        >
          <Clipboard size={16} />
          {unreadClip && (
            <span
              style={{
                position: 'absolute',
                top: 7,
                right: 7,
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: 'var(--md-primary)',
              }}
            />
          )}
        </button>

        <button
          type="button"
          className="icon-btn"
          style={
            touchMode === 'native'
              ? { background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }
              : undefined
          }
          title={
            touchMode === 'direct'
              ? t.touchDirect
              : touchMode === 'native'
                ? t.touchNative
                : t.touchTrackpad
          }
          onClick={() => {
            setTouchMode((m) => {
              if (m === 'native') {
                sessionRef.current?.sendMultiTouchFrame(currentDisplay, [], true);
                return 'trackpad';
              }
              return m === 'direct' ? 'native' : 'direct';
            });
          }}
        >
          {touchMode === 'direct' ? (
            <Hand size={16} />
          ) : touchMode === 'native' ? (
            <Fingerprint size={16} />
          ) : (
            <MousePointer2 size={16} />
          )}
        </button>

        {canvasZoom > 1.02 && (
          <button
            type="button"
            className="gem-chip is-active"
            style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
            title={t.resetZoom}
            onClick={() => {
              setCanvasZoom(1);
              setCanvasPan({ x: 0, y: 0 });
            }}
          >
            {canvasZoom.toFixed(1)}×
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          title="软键盘 / IME"
          onClick={() => imeInputRef.current?.focus()}
        >
          <Keyboard size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title={muted ? 'Unmute' : 'Mute'}
          onClick={() => {
            sessionRef.current?.unlockAudio();
            setMuted((m) => {
              sessionRef.current?.setAudioMuted(!m);
              return !m;
            });
          }}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>

        <button
          type="button"
          className="icon-btn"
          title="Codec / Quality / Scale"
          onClick={() => setShowMenu((v) => !v)}
        >
          <SlidersHorizontal size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title={t.refresh}
          onClick={() => sessionRef.current?.requestRefresh()}
        >
          <RefreshCw size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title="HUD"
          onClick={() => setShowHud((v) => !v)}
        >
          <Activity size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title="Fullscreen"
          onClick={handleToggleFullscreen}
        >
          {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>

        <button
          type="button"
          className="btn-danger"
          style={{ height: 32, padding: '0 12px', fontSize: 12.5 }}
          onClick={() => {
            sessionRef.current?.close('Disconnected by user', false);
            onExit();
          }}
        >
          <Power size={14} />
          <span>{t.disconnect}</span>
        </button>
      </div>

      {showMenu && (
        <div
          className="remote-hud"
          style={{ top: 70, left: '50%', right: 'auto', transform: 'translateX(-50%)', width: 290 }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['auto', 'av1', 'h265', 'h264', 'vp9'] as CodecPreference[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`gem-chip ${codecPref === c ? 'is-active' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => {
                    setCodecPref(c);
                    sessionRef.current?.setCodecPreference(c);
                  }}
                >
                  {c === 'auto' ? t.codecAuto : c.toUpperCase()}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['balanced', 'best', 'low'] as QualityPreset[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  className={`gem-chip ${qualityPref === q ? 'is-active' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => {
                    setQualityPref(q);
                    sessionRef.current?.setQualityPreset(q);
                  }}
                >
                  {q === 'balanced'
                    ? t.qualityBalanced
                    : q === 'best'
                      ? t.qualityBest
                      : t.qualityLow}
                </button>
              ))}
              <button
                type="button"
                className={`gem-chip ${qualityPref === 'custom' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setQualityPref('custom')}
              >
                {t.qualityCustom}
              </button>
            </div>

            {qualityPref === 'custom' && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 14,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ color: 'var(--md-text-2)' }}>{t.minFps}</span>
                    <input
                      type="number"
                      min={5}
                      max={customPolicy.unlockHighFps ? 240 : 120}
                      value={customPolicy.minFps}
                      onChange={(e) =>
                        setCustomPolicy((p) => ({
                          ...p,
                          minFps: Math.max(5, Math.min(p.maxFps, Number(e.target.value) || 5)),
                        }))
                      }
                      style={{
                        height: 30,
                        padding: '0 8px',
                        borderRadius: 10,
                        border: '1px solid var(--md-card-outline)',
                        background: 'var(--md-surface-container-high)',
                        fontSize: 12.5,
                      }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ color: 'var(--md-text-2)' }}>{t.maxFps}</span>
                    <input
                      type="number"
                      min={customPolicy.minFps}
                      max={customPolicy.unlockHighFps ? 240 : 120}
                      step={customPolicy.unlockHighFps ? 5 : 1}
                      value={customPolicy.maxFps}
                      onChange={(e) => {
                        const cap = customPolicy.unlockHighFps ? 240 : 120;
                        setCustomPolicy((p) => ({
                          ...p,
                          maxFps: Math.max(p.minFps, Math.min(cap, Number(e.target.value) || 60)),
                        }));
                      }}
                      style={{
                        height: 30,
                        padding: '0 8px',
                        borderRadius: 10,
                        border: '1px solid var(--md-card-outline)',
                        background: 'var(--md-surface-container-high)',
                        fontSize: 12.5,
                      }}
                    />
                  </label>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={customPolicy.unlockHighFps}
                    onChange={(e) => {
                      const unlock = e.target.checked;
                      setCustomPolicy((p) => ({
                        ...p,
                        unlockHighFps: unlock,
                        maxFps: unlock ? p.maxFps : Math.min(120, p.maxFps),
                        minFps: unlock ? p.minFps : Math.min(120, p.minFps),
                      }));
                    }}
                    style={{ accentColor: 'var(--md-primary)' }}
                  />
                  <span>{t.unlock240Fps}</span>
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ color: 'var(--md-text-2)' }}>{t.targetBitrate}</span>
                    <input
                      type="number"
                      min={200}
                      max={100000}
                      step={500}
                      value={customPolicy.targetBitrateKbps}
                      onChange={(e) => {
                        const v = Math.max(200, Math.min(100000, Number(e.target.value) || 200));
                        setCustomPolicy((p) => ({
                          ...p,
                          targetBitrateKbps: v,
                          referenceBitrateKbps: p.followTargetBitrate
                            ? v
                            : Math.min(v, p.referenceBitrateKbps),
                        }));
                      }}
                      style={{
                        height: 30,
                        padding: '0 8px',
                        borderRadius: 10,
                        border: '1px solid var(--md-card-outline)',
                        background: 'var(--md-surface-container-high)',
                        fontSize: 12.5,
                      }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ color: 'var(--md-text-2)' }}>{t.referenceBitrate}</span>
                    <input
                      type="number"
                      min={200}
                      max={customPolicy.targetBitrateKbps}
                      step={500}
                      value={customPolicy.referenceBitrateKbps}
                      onChange={(e) => {
                        const v = Math.max(
                          200,
                          Math.min(customPolicy.targetBitrateKbps, Number(e.target.value) || 200),
                        );
                        setCustomPolicy((p) => ({
                          ...p,
                          referenceBitrateKbps: v,
                          followTargetBitrate: false,
                        }));
                      }}
                      style={{
                        height: 30,
                        padding: '0 8px',
                        borderRadius: 10,
                        border: '1px solid var(--md-card-outline)',
                        background: 'var(--md-surface-container-high)',
                        fontSize: 12.5,
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={customPolicy.followTargetBitrate}
                      onChange={(e) => {
                        const follow = e.target.checked;
                        setCustomPolicy((p) => ({
                          ...p,
                          followTargetBitrate: follow,
                          referenceBitrateKbps: follow
                            ? p.targetBitrateKbps
                            : p.referenceBitrateKbps,
                        }));
                      }}
                      style={{ accentColor: 'var(--md-primary)' }}
                    />
                    <span>{t.followTarget}</span>
                  </label>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ height: 28, padding: '0 12px', fontSize: 12 }}
                    onClick={() => {
                      const nextPrefs: WebClientPreferences = {
                        ...preferences,
                        customVideoPolicy: customPolicy,
                      };
                      savePreferences(nextPrefs);
                      sessionRef.current?.setCustomVideoPolicy({
                        targetBitrateKbps: customPolicy.targetBitrateKbps,
                        referenceBitrateKbps: customPolicy.followTargetBitrate
                          ? customPolicy.targetBitrateKbps
                          : customPolicy.referenceBitrateKbps,
                        minFps: customPolicy.minFps,
                        maxFps: customPolicy.maxFps,
                      });
                    }}
                  >
                    {t.applyPolicy}
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={`gem-chip ${scaleMode === 'fit' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setScaleMode('fit')}
              >
                {t.scaleFit}
              </button>
              <button
                type="button"
                className={`gem-chip ${scaleMode === 'original' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setScaleMode('original')}
              >
                {t.scaleOriginal}
              </button>
              <button
                type="button"
                className="gem-chip"
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => sessionRef.current?.sendCtrlAltDel()}
              >
                <ShieldAlert size={12} />
                <span>CAD</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {showHud && (
        <aside className="remote-hud">
          <div className="hud-row">
            <span>Route</span>
            <span>{routeLabel}</span>
          </div>
          <div className="hud-row">
            <span>Codec</span>
            <span>{metrics.codec}</span>
          </div>
          <div className="hud-row">
            <span>Size</span>
            <span>
              {activeDisplay?.width && metrics.width
                ? `${activeDisplay.width}×${activeDisplay.height} → ${metrics.width}×${metrics.height}`
                : metrics.width > 0
                  ? `${metrics.width}×${metrics.height}`
                  : '-'}
            </span>
          </div>
          <div className="hud-row">
            <span>FPS</span>
            <span>{metrics.fps}</span>
          </div>
          <div className="hud-row">
            <span>Bitrate</span>
            <span>{metrics.bitrateKbps} kb/s</span>
          </div>
          <div className="hud-row">
            <span>RTT</span>
            <span>{metrics.rttMs > 0 ? `${metrics.rttMs} ms` : '-'}</span>
          </div>
          {metrics.relayHost && route === 'wss-relay' && (
            <div className="hud-row">
              <span>Relay</span>
              <span>{metrics.relayHost}</span>
            </div>
          )}
        </aside>
      )}

      {/* Hidden IME input for mobile virtual keyboard + CJK composition */}
      <input
        ref={imeInputRef}
        type="text"
        tabIndex={-1}
        style={{
          position: 'fixed',
          opacity: 0,
          pointerEvents: 'none',
          width: 1,
          height: 1,
          bottom: 0,
          left: 0,
        }}
        onCompositionEnd={(e) => {
          const text = e.currentTarget.value;
          if (text) sessionRef.current?.typeUnicodeText(text);
          e.currentTarget.value = '';
        }}
        onInput={(e) => {
          const native = e.nativeEvent as InputEvent;
          if (!native.isComposing && e.currentTarget.value) {
            sessionRef.current?.typeUnicodeText(e.currentTarget.value);
            e.currentTarget.value = '';
          }
        }}
      />

      <canvas
        ref={canvasRef}
        className="remote-canvas"
        style={{
          ...canvasStyle,
          touchAction: 'none',
          transform:
            canvasZoom > 1.01
              ? `translate(${Math.round(canvasPan.x)}px, ${Math.round(canvasPan.y)}px) scale(${canvasZoom})`
              : undefined,
          transformOrigin: 'center center',
        }}
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={(e) => {
          e.preventDefault();
          sessionRef.current?.sendMouseWheel(e.deltaX, e.deltaY);
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
      />

      {!connected && !authState && (
        <div className="remote-status-overlay">
          <div className="status-box">
            <h3 style={{ margin: 0, fontWeight: 500 }}>
              {errorText
                ? t.connectFailed
                : remoteClosedReason
                  ? t.peerDisconnected
                  : `${t.connectingTo} ${target.alias || target.id}`}
            </h3>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--md-text-2)' }}>
              {errorText || remoteClosedReason || statusText}
            </p>
            <button
              type="button"
              className="btn-tonal"
              onClick={() => {
                sessionRef.current?.close('', false);
                onExit();
              }}
            >
              {t.backToList}
            </button>
          </div>
        </div>
      )}

      {authState && !connected && (
        <div className="dialog-backdrop">
          <form className="dialog-card" onSubmit={handlePasswordSubmit}>
            <h2>{t.authTitle}</h2>
            <p className="dialog-sub">
              {authState.mode === 'click-only'
                ? t.authNoPassword
                : authState.error || t.authBothHint}
            </p>

            {authState.mode === 'both' && (
              <>
                <div className="field-group">
                  <label>{t.devicePassword}</label>
                  <input
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={t.enterPasswordPlaceholder}
                    autoFocus
                  />
                </div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    color: 'var(--md-text-2)',
                    marginBottom: 14,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={rememberPassword}
                    onChange={(e) => setRememberPassword(e.target.checked)}
                    style={{ accentColor: 'var(--md-primary)' }}
                  />
                  <span>{t.rememberPassword}</span>
                </label>
              </>
            )}

            <div className="dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  sessionRef.current?.close('', false);
                  onExit();
                }}
              >
                {t.cancel}
              </button>
              {authState.mode === 'both' && (
                <button type="submit" className="btn-primary" disabled={!passwordInput}>
                  {t.confirmConnect}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {showClipboard && (
        <KvmClipboardDialog
          t={t}
          remoteClipboard={remoteClip}
          onSendText={(text) => sessionRef.current?.sendClipboardText(text)}
          onTypeText={(text) => sessionRef.current?.typeUnicodeText(text)}
          onSendImagePng={(png) => sessionRef.current?.sendClipboardImagePng(png)}
          onClose={() => setShowClipboard(false)}
        />
      )}
    </div>
  );
};
