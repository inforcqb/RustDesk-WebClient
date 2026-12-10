import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Clipboard,
  Maximize2,
  Minimize2,
  Monitor,
  Power,
  RefreshCw,
} from 'lucide-react';
import type { ActiveRouteKind, ConnectTarget, ServerConfig, SessionMetrics } from '@/types';
import { RustDeskWebSession, type DisplaySummary } from '@/protocol/session';

interface RemoteSessionViewProps {
  target: ConnectTarget;
  serverConfig: ServerConfig;
  authToken: string;
  onRouteResolved: (route: ActiveRouteKind, hostname?: string) => void;
  onExit: () => void;
}

export const RemoteSessionView: React.FC<RemoteSessionViewProps> = ({
  target,
  serverConfig,
  authToken,
  onRouteResolved,
  onExit,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionRef = useRef<RustDeskWebSession | null>(null);

  const [statusText, setStatusText] = useState('正在初始化会话...');
  const [route, setRoute] = useState<ActiveRouteKind>('connecting');
  const [connected, setConnected] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [showHud, setShowHud] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [displays, setDisplays] = useState<DisplaySummary[]>([]);
  const [currentDisplay, setCurrentDisplay] = useState(0);
  const [peerHostname, setPeerHostname] = useState(target.alias || target.id);
  const [metrics, setMetrics] = useState<SessionMetrics>({
    route: 'connecting',
    codec: '-',
    width: 0,
    height: 0,
    fps: 0,
    bitrateKbps: 0,
    rttMs: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const session = new RustDeskWebSession(target, serverConfig, authToken, canvas, {
      onStatus: (status, nextRoute) => {
        setStatusText(status);
        setRoute(nextRoute);
      },
      onPeerInfo: (info) => {
        setConnected(true);
        setPasswordPrompt(null);
        setErrorText(null);
        setPeerHostname(info.hostname || target.alias || target.id);
        setDisplays(info.displays);
        setCurrentDisplay(info.currentDisplay);
        onRouteResolved(route, info.hostname);
      },
      onPasswordRequired: (hint) => {
        setPasswordPrompt(hint || '请输入访问密码');
      },
      onMetrics: (m) => {
        setMetrics(m);
        setRoute(m.route);
      },
      onClipboard: (text) => {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {});
        }
      },
      onError: (msg) => {
        setErrorText(msg);
      },
      onClosed: (reason) => {
        setConnected(false);
        setStatusText(reason);
      },
    });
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

  const toRemoteCoords = (e: React.MouseEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    return { x, y };
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    setPasswordPrompt(null);
    setStatusText('正在验证密码...');
    void sessionRef.current?.submitPassword(passwordInput);
    setPasswordInput('');
  };

  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => {});
    } else {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const handleSendClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) sessionRef.current?.sendClipboard(text);
    } catch {
      // browser clipboard read permission denied
    }
  };

  const routeLabel =
    route === 'webrtc-p2p'
      ? 'WebRTC P2P'
      : route === 'webrtc-relay'
        ? 'WebRTC TURN'
        : route === 'wss-relay'
          ? 'WSS Relay'
          : '连接中';

  return (
    <div className="remote-viewport">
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

        {displays.length > 1 && (
          <button
            type="button"
            className="icon-btn"
            title={`切换显示器 (${currentDisplay + 1}/${displays.length})`}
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
          title="发送剪贴板"
          onClick={() => void handleSendClipboard()}
        >
          <Clipboard size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title="刷新画面"
          onClick={() => sessionRef.current?.requestRefresh()}
        >
          <RefreshCw size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title="显示/隐藏统计 HUD"
          onClick={() => setShowHud((v) => !v)}
        >
          <Activity size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title={isFullscreen ? '退出全屏' : '全屏'}
          onClick={handleToggleFullscreen}
        >
          {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>

        <button
          type="button"
          className="btn-danger"
          style={{ height: 32, padding: '0 12px', fontSize: 12.5 }}
          onClick={() => {
            sessionRef.current?.close();
            onExit();
          }}
        >
          <Power size={14} />
          <span>断开</span>
        </button>
      </div>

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
            <span>{metrics.width > 0 ? `${metrics.width}×${metrics.height}` : '-'}</span>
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
          {metrics.relayHost && (
            <div className="hud-row">
              <span>Relay</span>
              <span>{metrics.relayHost}</span>
            </div>
          )}
        </aside>
      )}

      <canvas
        ref={canvasRef}
        className="remote-canvas"
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
        onMouseMove={(e) => {
          const { x, y } = toRemoteCoords(e);
          sessionRef.current?.sendMouseMove(x, y);
        }}
        onMouseDown={(e) => {
          canvasRef.current?.focus();
          const { x, y } = toRemoteCoords(e);
          sessionRef.current?.sendMouseButton(e.button, true, x, y);
        }}
        onMouseUp={(e) => {
          const { x, y } = toRemoteCoords(e);
          sessionRef.current?.sendMouseButton(e.button, false, x, y);
        }}
        onWheel={(e) => {
          sessionRef.current?.sendMouseWheel(e.deltaX, e.deltaY);
        }}
        onKeyDown={(e) => {
          e.preventDefault();
          const code = e.key.length === 1 ? e.key.charCodeAt(0) : e.keyCode;
          sessionRef.current?.sendKey(code, true);
        }}
        onKeyUp={(e) => {
          e.preventDefault();
          const code = e.key.length === 1 ? e.key.charCodeAt(0) : e.keyCode;
          sessionRef.current?.sendKey(code, false);
        }}
      />

      {!connected && !passwordPrompt && (
        <div className="remote-status-overlay">
          <div className="status-box">
            <h3 style={{ margin: 0, fontWeight: 500 }}>
              {errorText ? '连接失败' : `正在连接 ${target.alias || target.id}`}
            </h3>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--md-text-2)' }}>
              {errorText || statusText}
            </p>
            <button
              type="button"
              className="btn-tonal"
              onClick={() => {
                sessionRef.current?.close();
                onExit();
              }}
            >
              返回列表
            </button>
          </div>
        </div>
      )}

      {passwordPrompt && (
        <div className="dialog-backdrop">
          <form className="dialog-card" onSubmit={handlePasswordSubmit}>
            <h2>身份验证</h2>
            <p className="dialog-sub">{passwordPrompt}</p>
            <div className="field-group">
              <label>设备密码</label>
              <input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="请输入远程访问密码"
                autoFocus
              />
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  sessionRef.current?.close();
                  onExit();
                }}
              >
                取消
              </button>
              <button type="submit" className="btn-primary">
                确认连接
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
