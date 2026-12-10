import React from 'react';
import { Clock, Trash2, CloudOff } from 'lucide-react';
import type { HistoryEntry } from '@/types';
import type { I18nKey } from '@/i18n';

interface HistoryViewProps {
  t: Record<I18nKey, string>;
  entries: HistoryEntry[];
  onConnect: (id: string, alias?: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  t,
  entries,
  onConnect,
  onRemove,
  onClearAll,
}) => {
  return (
    <section>
      <div className="page-header">
        <div className="page-title-group">
          <h2>{t.navHistory}</h2>
          <span className="status-pill">
            <CloudOff size={12} />
            {t.historyLocalTag}
          </span>
        </div>

        {entries.length > 0 && (
          <div className="page-tools">
            <button type="button" className="btn-danger" onClick={onClearAll}>
              <Trash2 size={15} />
              <span>{t.clearHistory}</span>
            </button>
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="empty-state">
          <Clock size={30} />
          <h3>{t.noHistory}</h3>
          <p>{t.noHistoryHint}</p>
        </div>
      ) : (
        <div className="peer-grid">
          {entries.map((item) => (
            <div key={item.id} className="peer-card">
              <div className="peer-card-top">
                <div className="peer-card-title">
                  <div className="peer-name">{item.alias || item.hostname || item.id}</div>
                  <div className="peer-id">{item.id}</div>
                </div>
                {item.lastRoute && (
                  <span
                    className={`status-pill ${
                      item.lastRoute === 'webrtc-p2p'
                        ? 'is-webrtc'
                        : item.lastRoute === 'wss-relay'
                          ? 'is-relay'
                          : ''
                    }`}
                  >
                    {item.lastRoute === 'webrtc-p2p'
                      ? 'WebRTC P2P'
                      : item.lastRoute === 'wss-relay'
                        ? 'WSS Relay'
                        : item.lastRoute}
                  </span>
                )}
              </div>

              <div className="peer-meta">
                <span>{`${t.lastConnected} ${formatTime(item.lastConnectedAt)}`}</span>
                <span>{`${item.connectCount} ${t.connectCount}`}</span>
              </div>

              <div className="peer-card-actions">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onRemove(item.id)}
                >
                  <Trash2 size={15} />
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ height: 34, padding: '0 14px', fontSize: 13 }}
                  onClick={() => onConnect(item.id, item.alias || item.hostname)}
                >
                  {t.reconnect}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
