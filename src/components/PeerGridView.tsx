import React, { useMemo, useState } from 'react';
import { Monitor, RefreshCw, Search, Shield, User } from 'lucide-react';
import type { PeerItem, UserProfile } from '@/types';
import type { I18nKey } from '@/i18n';

interface PeerGridViewProps {
  t: Record<I18nKey, string>;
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
  t,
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
        <h3>{mode === 'online' ? t.loginForOnline : t.loginForAb}</h3>
        <p>{mode === 'online' ? t.loginForOnlineHint : t.loginForAbHint}</p>
        <button type="button" className="btn-primary" onClick={onOpenLogin}>
          {t.loginAccount}
        </button>
      </div>
    );
  }

  return (
    <section>
      <div className="page-header">
        <div className="page-title-group">
          <h2>{mode === 'online' ? t.navOnline : t.navAddressBook}</h2>
          {mode === 'online' && (
            <span className={`status-pill ${user.isAdmin ? 'is-webrtc' : ''}`}>
              {user.isAdmin ? <Shield size={12} /> : <User size={12} />}
              {user.isAdmin ? t.adminAllPeers : t.myAccountPeers}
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
              placeholder={t.searchPeers}
            />
          </div>
          <button type="button" className="btn-tonal" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={15} />
            <span>{loading ? t.refreshing : t.refresh}</span>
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
            {`${t.onlyOnline} (${peers.filter((p) => p.online).length})`}
          </button>
          <button
            type="button"
            className={`gem-chip ${!onlyOnline ? 'is-active' : ''}`}
            onClick={() => setOnlyOnline(false)}
          >
            {`${t.all} (${peers.length})`}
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
            {t.allTags}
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
          <h3>{t.noMatchingPeers}</h3>
          <p>{t.noMatchingPeersHint}</p>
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
                  {peer.online ? t.online : t.offline}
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
                  {t.connect}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
