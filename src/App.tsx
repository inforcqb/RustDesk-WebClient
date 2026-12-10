import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Clock,
  LogIn,
  LogOut,
  Menu,
  Monitor,
  Moon,
  RefreshCw,
  Settings,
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
  getDictionary,
  getSavedLocaleSetting,
  type LocaleSetting,
  resolveLocale,
  saveLocaleSetting,
} from '@/i18n';
import {
  getInitialServerConfig,
  parseLaunchParams,
  saveServerConfig,
} from '@/services/config';
import {
  loadPreferences,
  savePreferences,
  type WebClientPreferences,
} from '@/services/preferences';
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
import { SettingsView } from '@/components/SettingsView';
import { RemoteSessionView } from '@/components/RemoteSessionView';
import { LoginDialog } from '@/components/LoginDialog';
import { ServerConfigDialog } from '@/components/ServerConfigDialog';

const THEME_KEY = 'rwc_theme';
const TAB_ROUTES: NavTab[] = ['connect', 'online', 'addressbook', 'history', 'settings'];

function parseHashRoute(): { tab?: NavTab; peerId?: string } {
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0].replace(/^\/+|\/+$/g, '').trim();
  if (!raw) return { tab: 'connect' };
  const lower = raw.toLowerCase();
  if (TAB_ROUTES.includes(lower as NavTab)) {
    return { tab: lower as NavTab };
  }
  if (raw.startsWith('peer/')) {
    const peerSeg = raw.slice(5);
    if (/^[A-Za-z0-9_-]{3,64}$/.test(peerSeg)) {
      return { peerId: peerSeg };
    }
  }
  if (/^[A-Za-z0-9_-]{6,64}$/.test(raw)) {
    return { peerId: raw };
  }
  return { tab: 'connect' };
}

function pushHash(route: string): void {
  const next = `#/${route.replace(/^\/+/, '')}`;
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() =>
    localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark',
  );
  const [localeSetting, setLocaleSetting] = useState<LocaleSetting>(() => getSavedLocaleSetting());
  const resolvedLocale = useMemo(() => resolveLocale(localeSetting), [localeSetting]);
  const t = useMemo(() => getDictionary(resolvedLocale), [resolvedLocale]);

  const [preferences, setPreferences] = useState<WebClientPreferences>(() => loadPreferences());
  const [railCollapsed, setRailCollapsed] = useState(false);

  const initialRoute = useMemo(() => parseHashRoute(), []);
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab || 'connect');
  const lastTabRef = useRef<NavTab>(initialRoute.tab || 'connect');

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
    root.setAttribute('lang', resolvedLocale);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme, resolvedLocale]);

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

  const navigateTab = useCallback((tab: NavTab) => {
    lastTabRef.current = tab;
    setActiveTab(tab);
    setActiveTarget(null);
    pushHash(tab);
  }, []);

  const startConnect = useCallback(
    (id: string, alias?: string, overrideTransport?: TransportPreference) => {
      const nextHistory = recordLocalHistory({ id, alias });
      setHistory(nextHistory);
      setActiveTarget({
        id,
        alias,
        transport: overrideTransport || transport,
      });
      pushHash(id);
    },
    [transport],
  );

  // Sync browser Back / Forward via hashchange
  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute();
      if (parsed.peerId) {
        setActiveTarget((prev) =>
          prev?.id === parsed.peerId ? prev : { id: parsed.peerId!, transport },
        );
      } else if (parsed.tab) {
        lastTabRef.current = parsed.tab;
        setActiveTab(parsed.tab);
        setActiveTarget(null);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [transport]);

  // Boot auth & deep link launch (?id=, ?share=, #/<ID>)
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
          pushHash(shared.id);
        } catch {
          // ignore expired share token
        }
      } else if (launch.id) {
        setActiveTarget({
          id: launch.id,
          password: launch.password,
          transport: 'auto',
        });
        pushHash(launch.id);
      } else if (!window.location.hash) {
        pushHash('connect');
      }
    };
    void init();
  }, [loadAccountData]);

  const handleExitSession = useCallback(() => {
    setActiveTarget(null);
    // Clean URL hash back to the previous workspace tab so refresh does not auto-reconnect
    const backTab = lastTabRef.current || 'connect';
    setActiveTab(backTab);
    if (window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}#/${backTab}`);
    } else {
      pushHash(backTab);
    }
  }, []);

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

  const clientDisplayName = useMemo(() => {
    const rawName = user?.name?.trim();
    if (!rawName) return 'RustDesk WebClient';
    return preferences.appendWebClientSuffix ? `${rawName} - RustDesk WebClient` : rawName;
  }, [user?.name, preferences.appendWebClientSuffix]);

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'connect', label: t.navConnect, icon: <Zap size={18} /> },
    {
      id: 'online',
      label: t.navOnline,
      icon: <Monitor size={18} />,
      badge: user ? onlinePeers.filter((p) => p.online).length : undefined,
    },
    {
      id: 'addressbook',
      label: t.navAddressBook,
      icon: <BookMarked size={18} />,
      badge: user ? abPeers.length : undefined,
    },
    {
      id: 'history',
      label: t.navHistory,
      icon: <Clock size={18} />,
      badge: history.length > 0 ? history.length : undefined,
    },
    { id: 'settings', label: t.navSettings, icon: <Settings size={18} /> },
  ];

  const pageTitleMap: Record<NavTab, string> = {
    connect: t.navConnect,
    online: t.navOnline,
    addressbook: t.navAddressBook,
    history: t.navHistory,
    settings: t.navSettings,
  };

  return (
    <div className="app-shell">
      <aside className={`app-rail ${railCollapsed ? 'is-collapsed' : ''}`}>
        <div className="rail-top">
          <button
            type="button"
            className="rail-toggle-btn"
            onClick={() => setRailCollapsed((c) => !c)}
          >
            <Menu size={20} />
          </button>
          <span className="rail-brand-text">RustDesk Web</span>
        </div>

        <nav className="rail-nav">
          <div className="rail-section-label">{t.navWorkspace}</div>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-nav-item ${activeTab === item.id ? 'is-active' : ''}`}
              title={item.label}
              onClick={() => navigateTab(item.id)}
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
          <a className="rail-nav-item" href="/_admin/" title={t.navAdmin}>
            <Monitor size={18} />
            <span className="rail-label">{t.navAdmin}</span>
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
                title={t.refresh}
                onClick={() => void loadAccountData(user)}
              >
                <RefreshCw size={18} />
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              title={theme === 'dark' ? t.themeLight : t.themeDark}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>

            {user ? (
              <button
                type="button"
                className="btn-tonal"
                style={{ height: 36, padding: '0 14px', fontSize: 13.5 }}
                onClick={() => void handleLogout()}
                title={t.logout}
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
                <span>{t.login}</span>
              </button>
            )}
          </div>
        </header>

        <main className="app-main">
          {activeTab === 'connect' && (
            <ConnectHero
              t={t}
              serverConfig={serverConfig}
              recentHistory={history}
              transport={transport}
              onTransportChange={setTransport}
              onConnect={(id, alias) => startConnect(id, alias)}
              onOpenServerConfig={() => setShowServerCfg(true)}
            />
          )}

          {activeTab === 'online' && (
            <PeerGridView
              t={t}
              mode="online"
              user={user}
              peers={onlinePeers}
              loading={loadingPeers}
              onRefresh={() => user && void loadAccountData(user)}
              onConnect={(id, alias) => startConnect(id, alias)}
              onOpenLogin={() => setShowLogin(true)}
            />
          )}

          {activeTab === 'addressbook' && (
            <PeerGridView
              t={t}
              mode="addressbook"
              user={user}
              peers={abPeers}
              tags={abTags}
              loading={loadingPeers}
              onRefresh={() => user && void loadAccountData(user)}
              onConnect={(id, alias) => startConnect(id, alias)}
              onOpenLogin={() => setShowLogin(true)}
            />
          )}

          {activeTab === 'history' && (
            <HistoryView
              t={t}
              entries={history}
              onConnect={(id, alias) => startConnect(id, alias)}
              onRemove={(id) => setHistory(removeLocalHistoryItem(id))}
              onClearAll={() => setHistory(clearLocalHistory())}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              t={t}
              theme={theme}
              onThemeChange={setTheme}
              localeSetting={localeSetting}
              onLocaleSettingChange={(next) => {
                setLocaleSetting(next);
                saveLocaleSetting(next);
              }}
              preferences={preferences}
              onPreferencesChange={(next) => {
                setPreferences(next);
                savePreferences(next);
              }}
              serverConfig={serverConfig}
              onOpenServerConfig={() => setShowServerCfg(true)}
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
            onClick={() => navigateTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {activeTarget && (
        <RemoteSessionView
          t={t}
          target={activeTarget}
          serverConfig={serverConfig}
          authToken={user?.token || ''}
          clientDisplayName={clientDisplayName}
          preferences={preferences}
          onRouteResolved={handleRouteResolved}
          onHotSwitchTransport={(next) =>
            setActiveTarget((prev) => (prev ? { ...prev, transport: next } : prev))
          }
          onExit={handleExitSession}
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
