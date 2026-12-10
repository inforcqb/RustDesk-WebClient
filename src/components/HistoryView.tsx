import React from 'react';
import { Clock, Trash2, CloudOff } from 'lucide-react';
import type { HistoryEntry } from '@/types';

interface HistoryViewProps {
  entries: HistoryEntry[];
  onConnect: (id: string, alias?: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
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
  entries,
  onConnect,
  onRemove,
  onClearAll,
}) => {
  return (
    <section>
      <div className="page-header">
        <div className="page-title-group">
          <h2>连接历史</h2>
          <span className="status-pill" title="历史记录仅存于本地浏览器，服务端同步接口已预留 WIP">
            <CloudOff size={12} />
            仅本地浏览器 · 同步 WIP
          </span>
        </div>

        {entries.length > 0 && (
          <div className="page-tools">
            <button type="button" className="btn-danger" onClick={onClearAll}>
              <Trash2 size={15} />
              <span>清空历史</span>
            </button>
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="empty-state">
          <Clock size={30} />
          <h3>暂无连接历史</h3>
          <p>通过本浏览器发起的连接会自动记录在这里，与地址簿和在线设备列表完全独立。</p>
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
                <span>上次 {formatTime(item.lastConnectedAt)}</span>
                <span>连接 {item.connectCount} 次</span>
              </div>

              <div className="peer-card-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title="删除记录"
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
                  重新连接
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
