import type { ServerConfig } from '@/types';

declare global {
  interface Window {
    ws_host?: string;
    webclient_magic_queryonline?: number;
  }
}

const STORAGE_PREFIX = 'rwc_';

export function getApiBase(): string {
  const fromWc = localStorage.getItem('wc-api-server') || localStorage.getItem('api-server');
  if (fromWc && /^https?:\/\//i.test(fromWc)) {
    return fromWc.replace(/\/+$/, '');
  }
  return window.location.origin.replace(/\/+$/, '');
}

export function getInitialServerConfig(): ServerConfig {
  const saved = loadSavedServerConfig();
  const apiServer = getApiBase();
  const hostFromOrigin = window.location.hostname;
  const wsHost = (window.ws_host || saved.wsHost || '').trim().replace(/\/+$/, '');
  return {
    idServer: saved.idServer || localStorage.getItem('custom-rendezvous-server') || hostFromOrigin,
    relayServer: saved.relayServer || '',
    apiServer,
    key: saved.key || localStorage.getItem('key') || '',
    wsHost,
  };
}

export function loadSavedServerConfig(): Partial<ServerConfig> {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}server_config`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveServerConfig(cfg: Partial<ServerConfig>): void {
  const prev = loadSavedServerConfig();
  localStorage.setItem(`${STORAGE_PREFIX}server_config`, JSON.stringify({ ...prev, ...cfg }));
}

function isIpLiteral(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.startsWith('[') && host.endsWith(']')) return true;
  if (host.includes(':')) return true;
  return false;
}

function splitHostPort(input: string): { host: string; port?: number } {
  const trimmed = input.trim().replace(/^wss?:\/\//i, '').replace(/\/.*$/, '');
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    if (close !== -1) {
      const host = trimmed.slice(0, close + 1);
      const rest = trimmed.slice(close + 1);
      const port = rest.startsWith(':') ? parseInt(rest.slice(1), 10) : undefined;
      return { host, port: Number.isFinite(port) ? port : undefined };
    }
  }
  const idx = trimmed.lastIndexOf(':');
  if (idx > 0 && trimmed.indexOf(':') === idx) {
    const port = parseInt(trimmed.slice(idx + 1), 10);
    if (Number.isFinite(port)) {
      return { host: trimmed.slice(0, idx), port };
    }
  }
  return { host: trimmed };
}

/**
 * Resolves the WebSocket URL for hbbs (/ws/id or :21118) or hbbr (/ws/relay or :21119),
 * matching RustDesk desktop's `check_ws()` rules and supporting multi-relay edge domains.
 */
export function buildWsUrl(
  endpoint: string,
  role: 'id' | 'relay',
  cfg: ServerConfig,
): string {
  const isHttps = window.location.protocol === 'https:' || cfg.apiServer.startsWith('https://');
  const scheme = isHttps ? 'wss' : 'ws';

  // Explicit ws_host override (primarily for single-host custom setups)
  if (role === 'id' && cfg.wsHost) {
    const base = /^wss?:\/\//i.test(cfg.wsHost) ? cfg.wsHost : `${scheme}://${cfg.wsHost}`;
    return base.endsWith('/ws/id') ? base : `${base.replace(/\/+$/, '')}/ws/id`;
  }

  const raw = endpoint.trim() || cfg.idServer || window.location.hostname;
  if (/^wss?:\/\//i.test(raw)) {
    return raw;
  }

  const { host, port } = splitHostPort(raw);
  const defaultPort = role === 'id' ? 21116 : 21117;
  const directWsPort = (port ?? defaultPort) + 2;

  // IP literal or direct plain-HTTP access to rustdesk-api (e.g. :21114 without Nginx/Caddy)
  // connects straight to hbbs (:21118) / hbbr (:21119).
  const isDirectApiHttp =
    !isHttps && Boolean(window.location.port) && window.location.port !== '80';
  if (isIpLiteral(host) || isDirectApiHttp) {
    return `ws://${host}:${directWsPort}`;
  }

  // HTTPS or standard-port reverse proxy: route via /ws/id or /ws/relay (supports multi-relay hosts)
  const path = role === 'id' ? '/ws/id' : '/ws/relay';
  const sameOriginHost = host.toLowerCase() === window.location.hostname.toLowerCase();
  const originPort = sameOriginHost && window.location.port ? `:${window.location.port}` : '';
  return `${scheme}://${host}${originPort}${path}`;
}

export const RESERVED_HASH_ROUTES = new Set([
  'connect',
  'online',
  'addressbook',
  'history',
  'settings',
  'admin',
]);

/**
 * Parses deep-link parameters from /_admin "Web Connect" or shared peer URLs.
 * Supports: ?id=123456, ?share=token, #/123456, #/peer/123456, #/?id=123456
 */
export function parseLaunchParams(): { id?: string; shareToken?: string; password?: string } {
  const search = new URLSearchParams(window.location.search);
  let id = search.get('id') || search.get('peer') || undefined;
  let shareToken = search.get('share') || search.get('token') || undefined;
  let password = search.get('password') || undefined;

  const hash = window.location.hash.replace(/^#\/?/, '');
  if (hash) {
    const [rawPath, hashQuery] = hash.split('?');
    const hashPath = (rawPath || '').replace(/^\/+|\/+$/g, '');
    if (!id && hashPath) {
      if (hashPath.startsWith('peer/')) {
        const peerSeg = hashPath.slice(5);
        if (/^[A-Za-z0-9_-]{3,64}$/.test(peerSeg)) {
          id = peerSeg;
        }
      } else if (
        !RESERVED_HASH_ROUTES.has(hashPath.toLowerCase()) &&
        /^[A-Za-z0-9_-]{6,64}$/.test(hashPath)
      ) {
        id = hashPath;
      }
    }
    if (hashQuery) {
      const hq = new URLSearchParams(hashQuery);
      id = id || hq.get('id') || hq.get('peer') || undefined;
      shareToken = shareToken || hq.get('share') || hq.get('token') || undefined;
      password = password || hq.get('password') || undefined;
    }
  }
  return { id, shareToken, password };
}
