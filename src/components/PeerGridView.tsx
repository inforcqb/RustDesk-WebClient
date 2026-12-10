import React, { useMemo, useState } from 'react';
import { Monitor, RefreshCw, Search, Shield, User } from 'lucide-react';
import type { PeerItem, UserProfile } from '@/types';

interface PeerGridViewProps {
  mode: 'online' | 'addressbook';
  user: UserProfile | null;
  peers: PeerItem[];
  tags?: string[];
  loading: boolean;
  onRefresh: () => void;
  onConnect: (id: string, alias?: string) => void;
  onOpenLogin: () => void;
}

export const PeerGridView: React.FC<PeerGridViewProps> = ({
  mode,
  user,
  peers,
  tags = [],
  loading,
  onRefresh,
  onConnect,
  onOpenLogin,
}) => {
  const [query, setQuery] = useState('');
  const [onlyOnline, setOnlyOnline] = useState(mode === 'online');
  const [selectedTag, setSelectedTag] = useState<string>('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return peers.filter((p) => {
      if (mode === 'online' && onlyOnline && !p.online) return false;
      if (mode === 'addressbook' && selectedTag && !(p.tags || []).includes(selectedTag)) {
        return false;
      }
      if (!q) return true;
      return (
        p.id.toLowerCase().includes(q) ||
        (p.hostname || '').toLowerCase().includes(q) ||
        (p.alias || '').toLowerCase().includes(q) ||
        (p.username || '').toLowerCase().includes(q)
      );
    });
  }, [peers, query, onlyOnline, selectedTag, mode]);

  if (!user) {
    return (
      <div className="empty-state">
        <Monitor size={32} />
        <h3>{mode === 'online' ? '登录后查看在线客户端' : '登录后查看地址簿'}</h3>
        <p>
          {mode === 'online'
            ? '管理员可查看 RustDesk API 全部在线客户端，普通用户可查看自己账号下的设备。'
            : '地址簿与在线客户端、本地连接历史相互独立，不会混淆。'}
        </p>
        <button type="button" className="btn-primary" onClick={onOpenLogin}>
          登录账号
        </button>
      </div>
    );
  }

  return (
    <section>
      <div className="page-header">
        <div className="page-title-group">
          <h2>{mode === 'online' ? '在线客户端' : '地址簿'}</h2>
          {mode === 'online' && (
            <span className={`status-pill ${user.isAdmin ? 'is-webrtc' : ''}`}>
              {user.isAdmin ? <Shield size={12} /> : <User size={12} />}
              {user.isAdmin ? '管理员 · 全部客户端' : '我的账号设备'}
            </span>
          )}
        </div>

        <div className="page-tools">
          <div className="search-input-pill">
            <Search size={15} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 ID / 主机名 / 备注"
            />
          </div>
          <button type="button" className="btn-tonal" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={15} />
            <span>{loading ? '刷新中...' : '刷新'}</span>
          </button>
        </div>
      </div>

      {mode === 'online' && (
        <div className="filter-bar">
          <button
            type="button"
            className={`gem-chip ${onlyOnline ? 'is-active' : ''}`}
            onClick={() => setOnlyOnline(true)}
          >
            仅看在线 ({peers.filter((p) => p.online).length})
          </button>
          <button
            type="button"
            className={`gem-chip ${!onlyOnline ? 'is-active' : ''}`}
            onClick={() => setOnlyOnline(false)}
          >
            全部 ({peers.length})
          </button>
        </div>
      )}

      {mode === 'addressbook' && tags.length > 0 && (
        <div className="filter-bar">
          <button
            type="button"
            className={`gem-chip ${selectedTag === '' ? 'is-active' : ''}`}
            onClick={() => setSelectedTag('')}
          >
            全部标签
          </button>
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`gem-chip ${selectedTag === tag ? 'is-active' : ''}`}
              onClick={() => setSelectedTag(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="empty-state">
          <Monitor size={30} />
          <h3>暂无匹配设备</h3>
          <p>{loading ? '正在从服务器同步设备列表...' : '尝试切换筛选条件或点击右上角刷新。'}</p>
        </div>
      ) : (
        <div className="peer-grid">
          {filtered.map((peer) => (
            <div key={peer.id} className="peer-card">
              <div className="peer-card-top">
                <div className="peer-card-title">
                  <div className="peer-name">{peer.alias || peer.hostname || peer.id}</div>
                  <div className="peer-id">{peer.id}</div>
                </div>
                <span className={`status-pill ${peer.online ? 'is-online' : ''}`}>
                  <span className={`status-dot ${peer.online ? 'is-online' : 'is-offline'}`} />
                  {peer.online ? '在线' : '离线'}
                </span>
              </div>

              <div className="peer-meta">
                {peer.os && <span>{peer.os}</span>}
                {peer.username && <span>{peer.username}</span>}
                {peer.version && <span>v{peer.version}</span>}
                {peer.groupName && <span>{peer.groupName}</span>}
              </div>

              <div className="peer-card-actions">
                <span style={{ fontSize: 12, color: 'var(--md-text-3)' }}>
                  {peer.ip || (peer.tags && peer.tags.length > 0 ? peer.tags.join(' · ') : '')}
                </span>
                <button
                  type="button"
                  className="btn-primary"
                  style={{ height: 34, padding: '0 14px', fontSize: 13 }}
                  onClick={() => onConnect(peer.id, peer.alias || peer.hostname)}
                >
                  连接
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
