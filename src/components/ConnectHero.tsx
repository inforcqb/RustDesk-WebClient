import React, { useState } from 'react';
import { ArrowRight, Globe, Radio, Server, ShieldCheck, Zap } from 'lucide-react';
import type { HistoryEntry, ServerConfig, TransportPreference } from '@/types';

interface ConnectHeroProps {
  serverConfig: ServerConfig;
  recentHistory: HistoryEntry[];
  transport: TransportPreference;
  onTransportChange: (t: TransportPreference) => void;
  onConnect: (id: string, alias?: string) => void;
  onOpenServerConfig: () => void;
}

export const ConnectHero: React.FC<ConnectHeroProps> = ({
  serverConfig,
  recentHistory,
  transport,
  onTransportChange,
  onConnect,
  onOpenServerConfig,
}) => {
  const [peerId, setPeerId] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = peerId.replace(/\s+/g, '').trim();
    if (!cleaned) return;
    onConnect(cleaned);
  };

  return (
    <section className="connect-hero">
      <div className="hero-greeting">
        <h1>RustDesk Web</h1>
        <p>WebRTC P2P 直连优先 · 多节点 WSS 中继自动回落 · WebCodecs 硬件解码</p>
      </div>

      <form className="connect-pill-form" onSubmit={handleSubmit}>
        <input
          type="text"
          value={peerId}
          onChange={(e) => setPeerId(e.target.value)}
          placeholder="输入目标设备 ID（例如 123 456 789）"
          autoFocus
        />
        <button type="submit" className="btn-primary" disabled={!peerId.trim()}>
          <span>连接</span>
          <ArrowRight size={16} />
        </button>
      </form>

      <div className="transport-chips">
        <button
          type="button"
          className={`gem-chip ${transport === 'auto' ? 'is-active' : ''}`}
          onClick={() => onTransportChange('auto')}
        >
          <Zap size={14} />
          <span>自动 (WebRTC → WSS)</span>
        </button>
        <button
          type="button"
          className={`gem-chip ${transport === 'webrtc' ? 'is-active' : ''}`}
          onClick={() => onTransportChange('webrtc')}
        >
          <Radio size={14} />
          <span>仅 WebRTC P2P</span>
        </button>
        <button
          type="button"
          className={`gem-chip ${transport === 'ws' ? 'is-active' : ''}`}
          onClick={() => onTransportChange('ws')}
        >
          <Globe size={14} />
          <span>仅 WSS 中继</span>
        </button>
        <button type="button" className="gem-chip" onClick={onOpenServerConfig}>
          <Server size={14} />
          <span>{serverConfig.idServer || '服务器设置'}</span>
        </button>
      </div>

      {recentHistory.length > 0 && (
        <div className="hero-recent-card">
          <div className="recent-head">
            <span>最近连接（本地浏览器）</span>
            <span className="status-pill">
              <ShieldCheck size={12} />
              端到端加密
            </span>
          </div>
          <div className="recent-chips">
            {recentHistory.slice(0, 6).map((item) => (
              <button
                key={item.id}
                type="button"
                className="gem-chip"
                onClick={() => onConnect(item.id, item.alias || item.hostname)}
              >
                <span>{item.alias || item.hostname || item.id}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
