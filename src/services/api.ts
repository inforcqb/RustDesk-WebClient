import type { PeerItem, ServerConfig, UserProfile } from '@/types';
import { getApiBase, saveServerConfig } from './config';

const TOKEN_KEY = 'rwc_access_token';
const USER_KEY = 'rwc_user_profile';

export function getStoredToken(): string {
  return (
    localStorage.getItem(TOKEN_KEY) ||
    localStorage.getItem('wc-access_token') ||
    localStorage.getItem('access_token') ||
    ''
  );
}

export function getStoredUser(): UserProfile | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    if (!parsed.token) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function persistUser(user: UserProfile | null): void {
  if (!user) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    return;
  }
  localStorage.setItem(TOKEN_KEY, user.token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<T> {
  const base = getApiBase();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  const authToken = token ?? getStoredToken();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
    headers.set('api-token', authToken);
  }
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `HTTP ${res.status}`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return {} as T;
  }
  return (await res.json()) as T;
}

export async function loginWithPassword(
  username: string,
  password: string,
): Promise<UserProfile> {
  const data = await apiFetch<Record<string, any>>('/api/login', {
    method: 'POST',
    body: JSON.stringify({
      username,
      password,
      id: 'webclient2',
      uuid: getOrCreateWebUuid(),
      autoLogin: true,
      type: 'access_token',
      deviceInfo: {
        os: navigator.platform || 'Web',
        type: 'browser',
        name: 'RustDesk WebClient MD3',
      },
    }),
  });

  if (data.error) {
    throw new Error(String(data.error));
  }
  const token = String(data.access_token || data.token || '');
  if (!token) {
    throw new Error('登录未返回有效 access_token');
  }
  const userObj = data.user || {};
  const isAdmin = Boolean(
    userObj.is_admin === true ||
      userObj.is_admin === 1 ||
      userObj.isAdmin === true ||
      data.is_admin === true,
  );
  const profile: UserProfile = {
    name: String(userObj.name || userObj.username || username),
    email: userObj.email ? String(userObj.email) : undefined,
    isAdmin,
    token,
  };
  persistUser(profile);
  return profile;
}

export async function refreshCurrentUser(token: string): Promise<UserProfile | null> {
  if (!token) return null;
  try {
    const data = await apiFetch<Record<string, any>>('/api/user/info', { method: 'GET' }, token);
    if (data.error) return null;
    const isAdmin = Boolean(
      data.is_admin === true || data.is_admin === 1 || data.isAdmin === true,
    );
    const profile: UserProfile = {
      name: String(data.name || data.username || 'User'),
      email: data.email ? String(data.email) : undefined,
      isAdmin,
      token,
    };
    persistUser(profile);
    return profile;
  } catch {
    return null;
  }
}

export async function logoutAccount(token: string): Promise<void> {
  try {
    if (token) {
      await apiFetch('/api/logout', {
        method: 'POST',
        body: JSON.stringify({ id: 'webclient2', uuid: getOrCreateWebUuid() }),
      }, token);
    }
  } finally {
    persistUser(null);
  }
}

export async function fetchServerConfigFromApi(token?: string): Promise<Partial<ServerConfig>> {
  if (!token) return {};
  try {
    const data = await apiFetch<Record<string, any>>(
      '/api/server-config-v2',
      { method: 'POST', body: JSON.stringify({}) },
      token,
    );
    const payload = data.data || data;
    const result: Partial<ServerConfig> = {};
    if (payload.id_server || payload.host) {
      result.idServer = String(payload.id_server || payload.host);
    }
    if (payload.relay_server || payload.relay) {
      result.relayServer = String(payload.relay_server || payload.relay);
    }
    if (payload.key) {
      result.key = String(payload.key);
    }
    if (Object.keys(result).length > 0) {
      saveServerConfig(result);
    }
    return result;
  } catch {
    return {};
  }
}

export async function fetchSharedPeer(shareToken: string): Promise<{
  id: string;
  password?: string;
  idServer?: string;
  relayServer?: string;
  key?: string;
}> {
  const data = await apiFetch<Record<string, any>>('/api/shared-peer', {
    method: 'POST',
    body: JSON.stringify({ share_token: shareToken }),
  });
  const payload = data.data || data;
  if (!payload?.id && !payload?.peer_id) {
    throw new Error('分享链接无效或已过期');
  }
  return {
    id: String(payload.id || payload.peer_id),
    password: payload.password ? String(payload.password) : undefined,
    idServer: payload.id_server ? String(payload.id_server) : undefined,
    relayServer: payload.relay_server ? String(payload.relay_server) : undefined,
    key: payload.key ? String(payload.key) : undefined,
  };
}

function normalizePeerRow(row: Record<string, any>, source: PeerItem['source']): PeerItem {
  const info = row.info || {};
  const lastOnlineTs = Number(row.last_online_time || 0);
  const onlineFlag =
    row.online === true ||
    row.online === 1 ||
    row.status === 1 ||
    (lastOnlineTs > 0 && Date.now() / 1000 - lastOnlineTs < 90);

  return {
    id: String(row.id || row.peer_id || ''),
    hostname: String(row.hostname || info.device_name || row.device_name || ''),
    username: String(row.username || info.username || ''),
    os: String(row.os || info.os || row.platform || ''),
    alias: String(row.alias || row.note || ''),
    ip: String(row.last_online_ip || row.ip || ''),
    version: String(row.version || info.version || ''),
    online: onlineFlag,
    lastOnline: row.last_online_time ? String(row.last_online_time) : undefined,
    groupName: row.group_name || row.device_group_name || undefined,
    tags: Array.isArray(row.tags) ? row.tags.map(String) : undefined,
    source,
  };
}

/**
 * Online Clients view:
 * - Admin: fetches ALL registered peers from rustdesk-api (/api/admin/peer/list)
 * - Normal user: fetches ONLY peers belonging to the user's own account (/api/peers)
 */
export async function fetchOnlinePeers(user: UserProfile): Promise<PeerItem[]> {
  if (user.isAdmin) {
    try {
      const adminRes = await apiFetch<Record<string, any>>(
        '/api/admin/peer/list?page=1&page_size=200',
        { method: 'GET' },
        user.token,
      );
      const list = adminRes.data?.list || adminRes.list || [];
      if (Array.isArray(list)) {
        return list
          .map((r: Record<string, any>) => normalizePeerRow(r, 'admin-all'))
          .filter((p) => Boolean(p.id));
      }
    } catch {
      // Fallback to /api/peers if admin backend token differs from RustAuth token
    }
  }

  const userRes = await apiFetch<Record<string, any>>(
    '/api/peers?current=1&pageSize=200',
    { method: 'GET' },
    user.token,
  );
  const rows = userRes.data || userRes.list || [];
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r: Record<string, any>) => normalizePeerRow(r, 'user-peers'))
    .filter((p) => Boolean(p.id));
}

/**
 * Address Book view: strictly separated from Online Clients and local Connection History.
 */
export async function fetchAddressBookPeers(user: UserProfile): Promise<{
  peers: PeerItem[];
  tags: string[];
}> {
  try {
    const abRes = await apiFetch<Record<string, any>>('/api/ab', { method: 'GET' }, user.token);
    const dataStr = abRes.data;
    const parsed = typeof dataStr === 'string' ? JSON.parse(dataStr) : dataStr || abRes;
    const rawPeers = Array.isArray(parsed?.peers) ? parsed.peers : [];
    const tags = Array.isArray(parsed?.tags) ? parsed.tags.map(String) : [];
    const peers = rawPeers
      .map((r: Record<string, any>) => normalizePeerRow(r, 'addressbook'))
      .filter((p: PeerItem) => Boolean(p.id));
    return { peers, tags };
  } catch {
    return { peers: [], tags: [] };
  }
}

function getOrCreateWebUuid(): string {
  const key = 'rwc_device_uuid';
  let uuid = localStorage.getItem(key);
  if (!uuid) {
    uuid =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    localStorage.setItem(key, uuid);
  }
  return uuid;
}
