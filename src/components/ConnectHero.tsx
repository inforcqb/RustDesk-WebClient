import React, { useState } from 'react';
import { ArrowRight, Globe, Radio, Server, Zap } from 'lucide-react';
import type { HistoryEntry, ServerConfig, TransportPreference } from '@/types';
import type { I18nKey } from '@/i18n';

interface ConnectHeroProps {
  t: Record<I18nKey, string>;
  serverConfig: ServerConfig;
  recentHistory: HistoryEntry[];
  transport: TransportPreference;
  onTransportChange: (t: TransportPreference) => void;
  onConnect: (id: string, alias?: string) => void;
  onOpenServerConfig: () => void;
}

export const ConnectHero: React.FC<ConnectHeroProps> = ({
  t,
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
      </div>

      <form className="connect-pill-form" onSubmit={handleSubmit}>
        <input
          type="text"
          value={peerId}
          onChange={(e) => setPeerId(e.target.value)}
          placeholder={t.inputPeerPlaceholder}
          autoFocus
        />
        <button type="submit" className="btn-primary" disabled={!peerId.trim()}>
          <span>{t.connect}</span>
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
          <span>{t.transportAuto}</span>
        </button>
        <button
          type="button"
          className={`gem-chip ${transport === 'webrtc' ? 'is-active' : ''}`}
          onClick={() => onTransportChange('webrtc')}
        >
          <Radio size={14} />
          <span>{t.transportWebRtc}</span>
        </button>
        <button
          type="button"
          className={`gem-chip ${transport === 'ws' ? 'is-active' : ''}`}
          onClick={() => onTransportChange('ws')}
        >
          <Globe size={14} />
          <span>{t.transportWss}</span>
        </button>
        <button type="button" className="gem-chip" onClick={onOpenServerConfig}>
          <Server size={14} />
          <span>{serverConfig.idServer || t.serverSettings}</span>
        </button>
      </div>

      {recentHistory.length > 0 && (
        <div className="hero-recent-card">
          <div className="recent-head">
            <span>{t.recentLocal}</span>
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
