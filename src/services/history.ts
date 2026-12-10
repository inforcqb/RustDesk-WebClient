import type { ActiveRouteKind, HistoryEntry } from '@/types';

const HISTORY_STORAGE_KEY = 'rwc_connection_history_v1';
const MAX_HISTORY_ENTRIES = 80;

/**
 * WIP: Future server-side connection history synchronization contract.
 * Kept strictly separate from Address Book (/api/ab) and Online Clients (/api/peers).
 */
export interface HistorySyncAdapter {
  readonly enabled: boolean;
  pull(): Promise<HistoryEntry[]>;
  push(entries: HistoryEntry[]): Promise<void>;
}

// WIP: Replace with rustdesk-api history sync endpoint once server-side history API is finalized.
export const historySyncAdapter: HistorySyncAdapter = {
  enabled: false,
  async pull() {
    return [];
  },
  async push(_entries: HistoryEntry[]) {
    // WIP: no-op until server sync endpoint is implemented
  },
};

export function loadLocalHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.sort((a, b) => (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0));
  } catch {
    return [];
  }
}

export function recordLocalHistory(entry: {
  id: string;
  alias?: string;
  hostname?: string;
  route?: ActiveRouteKind;
}): HistoryEntry[] {
  const existing = loadLocalHistory();
  const prev = existing.find((item) => item.id === entry.id);
  const updated: HistoryEntry = {
    id: entry.id,
    alias: entry.alias || prev?.alias,
    hostname: entry.hostname || prev?.hostname,
    lastConnectedAt: Date.now(),
    lastRoute: entry.route || prev?.lastRoute,
    connectCount: (prev?.connectCount || 0) + 1,
  };
  const next = [updated, ...existing.filter((item) => item.id !== entry.id)].slice(
    0,
    MAX_HISTORY_ENTRIES,
  );
  localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  if (historySyncAdapter.enabled) {
    void historySyncAdapter.push(next);
  }
  return next;
}

export function removeLocalHistoryItem(id: string): HistoryEntry[] {
  const next = loadLocalHistory().filter((item) => item.id !== id);
  localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function clearLocalHistory(): HistoryEntry[] {
  localStorage.removeItem(HISTORY_STORAGE_KEY);
  return [];
}
