export type RwcLogLevel = 'debug' | 'info' | 'warn' | 'error' | 'off';

const LEVEL_RANK: Record<RwcLogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  off: 100,
};

const STORAGE_KEY = 'rwc_log_level';

declare global {
  interface Window {
    __rwcLogLevel?: RwcLogLevel;
    __rwcSetLogLevel?: (level: RwcLogLevel) => void;
  }
}

function normalizeLevel(raw: unknown): RwcLogLevel | null {
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error' || raw === 'off') {
    return raw;
  }
  return null;
}

export function getLogLevel(): RwcLogLevel {
  if (typeof window !== 'undefined') {
    const winLevel = normalizeLevel(window.__rwcLogLevel);
    if (winLevel) return winLevel;
  }
  try {
    const saved = normalizeLevel(localStorage.getItem(STORAGE_KEY));
    if (saved) return saved;
  } catch {
    // ignore storage errors in restricted contexts
  }
  return 'info';
}

export function setLogLevel(level: RwcLogLevel): void {
  const normalized = normalizeLevel(level) || 'info';
  if (typeof window !== 'undefined') {
    window.__rwcLogLevel = normalized;
  }
  try {
    localStorage.setItem(STORAGE_KEY, normalized);
  } catch {
    // ignore storage errors
  }
}

if (typeof window !== 'undefined') {
  window.__rwcSetLogLevel = setLogLevel;
}

function formatTs(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function emit(level: Exclude<RwcLogLevel, 'off'>, scope: string, message: string, data?: unknown): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[getLogLevel()]) return;
  const prefix = `[${formatTs()}][RWC][${scope}] ${message}`;
  const fn =
    level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : level === 'debug'
          ? console.debug
          : console.info;
  if (data !== undefined) {
    fn(prefix, data);
  } else {
    fn(prefix);
  }
}

export const rwcLog = {
  debug(scope: string, message: string, data?: unknown): void {
    emit('debug', scope, message, data);
  },
  info(scope: string, message: string, data?: unknown): void {
    emit('info', scope, message, data);
  },
  warn(scope: string, message: string, data?: unknown): void {
    emit('warn', scope, message, data);
  },
  error(scope: string, message: string, data?: unknown): void {
    emit('error', scope, message, data);
  },
};
