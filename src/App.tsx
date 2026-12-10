import React, { useCallback, useEffect, useState } from 'react';
import {
  BookMarked,
  Clock,
  LogIn,
  LogOut,
  Menu,
  Monitor,
  Moon,
  RefreshCw,
  Server,
  Sun,
  Zap,
} from 'lucide-react';
import type {
  ActiveRouteKind,
  ConnectTarget,
  HistoryEntry,
  NavTab,
  PeerItem,
  ServerConfig,
  ThemeMode,
  TransportPreference,
  UserProfile,
} from '@/types';
import {
  getInitialServerConfig,
  parseLaunchParams,
  saveServerConfig,
} from '@/services/config';
import {
  fetchAddressBookPeers,
  fetchOnlinePeers,
  fetchServerConfigFromApi,
  fetchSharedPeer,
  getStoredToken,
  getStoredUser,
  logoutAccount,
  refreshCurrentUser,
} from '@/services/api';
import {
  clearLocalHistory,
  loadLocalHistory,
  recordLocalHistory,
  removeLocalHistoryItem,
} from '@/services/history';
import { ConnectHero } from '@/components/ConnectHero';
import { PeerGridView } from '@/components/PeerGridView';
import { HistoryView } from '@/components/HistoryView';
import { RemoteSessionView } from '@/components/RemoteSessionView';
import { LoginDialog } from '@/components/LoginDialog';
import { ServerConfigDialog } from '@/components/ServerConfigDialog';

const THEME_KEY = 'rwc_theme';

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' ? 'light' : 'dark';
  });
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('connect');
  const [transport, setTransport] = useState<TransportPreference>('auto');

  const [user, setUser] = useState<UserProfile | null>(() => getStoredUser());
  const [serverConfig, setServerConfig] = useState<ServerConfig>(() => getInitialServerConfig());

  const [onlinePeers, setOnlinePeers] = useState<PeerItem[]>([]);
  const [abPeers, setAbPeers] = useState<PeerItem[]>([]);
  const [abTags, setAbTags] = useState<string[]>([]);
  const [loadingPeers, setLoadingPeers] = useState(false);

  const [history, setHistory] = useState<HistoryEntry[]>(() => loadLocalHistory());
  const [activeTarget, setActiveTarget] = useState<ConnectTarget | null>(null);

  const [showLogin, setShowLogin] = useState(false);
  const [showServerCfg, setShowServerCfg] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.classList.toggle('dark', theme === 'dark');
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const loadAccountData = useCallback(async (activeUser: UserProfile) => {
    setLoadingPeers(true);
    try {
      const [cfgPatch, peers, ab] = await Promise.all([
        fetchServerConfigFromApi(activeUser.token),
        fetchOnlinePeers(activeUser),
        fetchAddressBookPeers(activeUser),
      ]);
      if (Object.keys(cfgPatch).length > 0) {
        setServerConfig((prev) => ({ ...prev, ...cfgPatch }));
      }
      setOnlinePeers(peers);
      setAbPeers(ab.peers);
      setAbTags(ab.tags);
    } finally {
      setLoadingPeers(false);
    }
  }, []);

  // Sync login session on boot & handle /_admin "Web Connect" or shared peer deep links
  useEffect(() => {
    const init = async () => {
      const token = getStoredToken();
      if (token) {
        const refreshed = await refreshCurrentUser(token);
        if (refreshed) {
          setUser(refreshed);
          void loadAccountData(refreshed);
        }
      }

      const launch = parseLaunchParams();
      if (launch.shareToken) {
        try {
          const shared = await fetchSharedPeer(launch.shareToken);
          setServerConfig((prev) => ({
            ...prev,
            idServer: shared.idServer || prev.idServer,
            relayServer: shared.relayServer || prev.relayServer,
            key: shared.key || prev.key,
          }));
          setActiveTarget({
            id: shared.id,
            password: shared.password,
            shareToken: launch.shareToken,
            transport: 'auto',
          });
        } catch {
          // ignore expired share token
        }
      } else if (launch.id) {
        setActiveTarget({
          id: launch.id,
          password: launch.password,
          transport: 'auto',
        });
      }
    };
    void init();
  }, [loadAccountData]);

  const startConnect = (id: string, alias?: string) => {
    const nextHistory = recordLocalHistory({ id, alias });
    setHistory(nextHistory);
    setActiveTarget({
      id,
      alias,
      transport,
    });
  };

  const handleRouteResolved = (route: ActiveRouteKind, hostname?: string) => {
    if (!activeTarget) return;
    const nextHistory = recordLocalHistory({
      id: activeTarget.id,
      alias: activeTarget.alias,
      hostname,
      route,
    });
    setHistory(nextHistory);
  };

  const handleLogout = async () => {
    if (user) {
      await logoutAccount(user.token);
    }
    setUser(null);
    setOnlinePeers([]);
    setAbPeers([]);
    setAbTags([]);
  };

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'connect', label: '快速连接', icon: <Zap size={18} /> },
    {
      id: 'online',
      label: '在线客户端',
      icon: <Monitor size={18} />,
      badge: user ? onlinePeers.filter((p) => p.online).length : undefined,
    },
    {
      id: 'addressbook',
      label: '地址簿',
      icon: <BookMarked size={18} />,
      badge: user ? abPeers.length : undefined,
    },
    {
      id: 'history',
      label: '连接历史',
      icon: <Clock size={18} />,
      badge: history.length > 0 ? history.length : undefined,
    },
  ];

  const pageTitleMap: Record<NavTab, string> = {
    connect: '快速连接',
    online: '在线客户端',
    addressbook: '地址簿',
    history: '连接历史',
  };

  return (
    <div className="app-shell">
      <aside className={`app-rail ${railCollapsed ? 'is-collapsed' : ''}`}>
        <div className="rail-top">
          <button
            type="button"
            className="rail-toggle-btn"
            title={railCollapsed ? '展开导航' : '收起导航'}
            onClick={() => setRailCollapsed((c) => !c)}
          >
            <Menu size={20} />
          </button>
          <span className="rail-brand-text">RustDesk Web</span>
        </div>

        <nav className="rail-nav">
          <div className="rail-section-label">工作台</div>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-nav-item ${activeTab === item.id ? 'is-active' : ''}`}
              title={item.label}
              onClick={() => setActiveTab(item.id)}
            >
              {item.icon}
              <span className="rail-label">{item.label}</span>
              {typeof item.badge === 'number' && !railCollapsed && (
                <span className="rail-badge">{item.badge}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="rail-footer">
          <button
            type="button"
            className="rail-nav-item"
            title="服务器设置"
            onClick={() => setShowServerCfg(true)}
          >
            <Server size={18} />
            <span className="rail-label">服务器设置</span>
          </button>
          <a className="rail-nav-item" href="/_admin/" title="返回管理后台">
            <Monitor size={18} />
            <span className="rail-label">管理后台</span>
          </a>
        </div>
      </aside>

      <div className="app-content">
        <header className="app-topbar">
          <div className="topbar-left">
            <span className="topbar-title">{pageTitleMap[activeTab]}</span>
          </div>

          <div className="topbar-actions">
            {user && (
              <button
                type="button"
                className="icon-btn"
                title="刷新设备数据"
                onClick={() => void loadAccountData(user)}
              >
                <RefreshCw size={18} />
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>

            {user ? (
              <button
                type="button"
                className="btn-tonal"
                style={{ height: 36, padding: '0 14px', fontSize: 13.5 }}
                onClick={() => void handleLogout()}
                title="点击退出登录"
              >
                <span>{user.name}</span>
                <LogOut size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                style={{ height: 36, padding: '0 16px', fontSize: 13.5 }}
                onClick={() => setShowLogin(true)}
              >
                <LogIn size={14} />
                <span>登录</span>
              </button>
            )}
          </div>
        </header>

        <main className="app-main">
          {activeTab === 'connect' && (
            <ConnectHero
              serverConfig={serverConfig}
              recentHistory={history}
              transport={transport}
              onTransportChange={setTransport}
              onConnect={startConnect}
              onOpenServerConfig={() => setShowServerCfg(true)}
            />
          )}

          {activeTab === 'online' && (
            <PeerGridView
              mode="online"
              user={user}
              peers={onlinePeers}
              loading={loadingPeers}
              onRefresh={() => user && void loadAccountData(user)}
              onConnect={startConnect}
              onOpenLogin={() => setShowLogin(true)}
            />
          )}

          {activeTab === 'addressbook' && (
            <PeerGridView
              mode="addressbook"
              user={user}
              peers={abPeers}
              tags={abTags}
              loading={loadingPeers}
              onRefresh={() => user && void loadAccountData(user)}
              onConnect={startConnect}
              onOpenLogin={() => setShowLogin(true)}
            />
          )}

          {activeTab === 'history' && (
            <HistoryView
              entries={history}
              onConnect={startConnect}
              onRemove={(id) => setHistory(removeLocalHistoryItem(id))}
              onClearAll={() => setHistory(clearLocalHistory())}
            />
          )}
        </main>
      </div>

      <nav className="mobile-bottom-nav">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeTab === item.id ? 'is-active' : ''}
            onClick={() => setActiveTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {activeTarget && (
        <RemoteSessionView
          target={activeTarget}
          serverConfig={serverConfig}
          authToken={user?.token || ''}
          onRouteResolved={handleRouteResolved}
          onExit={() => setActiveTarget(null)}
        />
      )}

      {showLogin && (
        <LoginDialog
          onSuccess={(loggedIn) => {
            setUser(loggedIn);
            setShowLogin(false);
            void loadAccountData(loggedIn);
          }}
          onClose={() => setShowLogin(false)}
        />
      )}

      {showServerCfg && (
        <ServerConfigDialog
          config={serverConfig}
          onSave={(next) => {
            setServerConfig(next);
            saveServerConfig(next);
          }}
          onClose={() => setShowServerCfg(false)}
        />
      )}
    </div>
  );
};

export default App;
