import type { QualitySelection } from '@/types';

export type TouchInputMode = 'direct' | 'native' | 'trackpad';

export const MIN_CUSTOM_BITRATE_KBPS = 200;
export const MAX_CUSTOM_BITRATE_KBPS = 150000;

/**
 * Computes the default reference bitrate (60% of target, snapped to 50/100 kb/s steps),
 * matching the native Flutter client's `defaultReferenceBitrate` logic.
 */
export function computeDefaultReferenceBitrate(targetKbps: number): number {
  const clamped = Math.max(
    MIN_CUSTOM_BITRATE_KBPS,
    Math.min(MAX_CUSTOM_BITRATE_KBPS, Math.round(targetKbps)),
  );
  const raw = Math.round(clamped * 0.6);
  const step = raw < 1000 ? 50 : 100;
  const snapped = Math.round(raw / step) * step;
  return Math.max(MIN_CUSTOM_BITRATE_KBPS, Math.min(clamped, snapped));
}

export interface CustomVideoPolicyPrefs {
  targetBitrateKbps: number;
  referenceBitrateKbps: number;
  followTargetBitrate: boolean;
  minFps: number;
  maxFps: number;
  unlockHighFps: boolean;
}

export interface WebClientPreferences {
  appendWebClientSuffix: boolean;
  autoClipboardSync: boolean;
  defaultTouchMode: TouchInputMode;
  defaultQuality: QualitySelection;
  customVideoPolicy: CustomVideoPolicyPrefs;
}

const PREFS_KEY = 'rwc_preferences_v1';
const SAVED_PW_KEY = 'rwc_saved_passwords_v1';

const DEFAULT_CUSTOM_POLICY: CustomVideoPolicyPrefs = {
  targetBitrateKbps: 6000,
  referenceBitrateKbps: 3600,
  followTargetBitrate: true,
  minFps: 15,
  maxFps: 60,
  unlockHighFps: false,
};

const DEFAULT_PREFS: WebClientPreferences = {
  appendWebClientSuffix: true,
  autoClipboardSync: false,
  defaultTouchMode: 'direct',
  defaultQuality: 'balanced',
  customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY },
};

export function loadPreferences(): WebClientPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS, customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY } };
    const parsed = JSON.parse(raw);
    const cp = parsed.customVideoPolicy || {};
    const rawTarget = Number(cp.targetBitrateKbps) || DEFAULT_CUSTOM_POLICY.targetBitrateKbps;
    const target = Math.max(
      MIN_CUSTOM_BITRATE_KBPS,
      Math.min(MAX_CUSTOM_BITRATE_KBPS, Math.round(rawTarget)),
    );
    const follow = typeof cp.followTargetBitrate === 'boolean' ? cp.followTargetBitrate : true;
    const ref = follow
      ? computeDefaultReferenceBitrate(target)
      : Math.max(
          MIN_CUSTOM_BITRATE_KBPS,
          Math.min(target, Math.round(Number(cp.referenceBitrateKbps) || computeDefaultReferenceBitrate(target))),
        );
    const minFps = Math.max(5, Math.min(240, Math.round(Number(cp.minFps) || DEFAULT_CUSTOM_POLICY.minFps)));
    const maxFps = Math.max(minFps, Math.min(240, Math.round(Number(cp.maxFps) || DEFAULT_CUSTOM_POLICY.maxFps)));
    const defaultQuality: QualitySelection =
      parsed.defaultQuality === 'best' ||
      parsed.defaultQuality === 'low' ||
      parsed.defaultQuality === 'custom' ||
      parsed.defaultQuality === 'balanced'
        ? parsed.defaultQuality
        : DEFAULT_PREFS.defaultQuality;
    return {
      appendWebClientSuffix:
        typeof parsed.appendWebClientSuffix === 'boolean'
          ? parsed.appendWebClientSuffix
          : DEFAULT_PREFS.appendWebClientSuffix,
      autoClipboardSync:
        typeof parsed.autoClipboardSync === 'boolean'
          ? parsed.autoClipboardSync
          : DEFAULT_PREFS.autoClipboardSync,
      defaultTouchMode:
        parsed.defaultTouchMode === 'trackpad' || parsed.defaultTouchMode === 'native'
          ? parsed.defaultTouchMode
          : DEFAULT_PREFS.defaultTouchMode,
      defaultQuality,
      customVideoPolicy: {
        targetBitrateKbps: target,
        referenceBitrateKbps: ref,
        followTargetBitrate: follow,
        minFps,
        maxFps,
        unlockHighFps: Boolean(cp.unlockHighFps),
      },
    };
  } catch {
    return { ...DEFAULT_PREFS, customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY } };
  }
}

export function savePreferences(prefs: WebClientPreferences): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

function loadSavedPasswordsMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SAVED_PW_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getSavedPassword(peerId: string): string | undefined {
  const map = loadSavedPasswordsMap();
  return map[peerId.replace(/\s+/g, '')];
}

export function savePeerPassword(peerId: string, password: string): void {
  const key = peerId.replace(/\s+/g, '');
  if (!key || !password) return;
  const map = loadSavedPasswordsMap();
  map[key] = password;
  localStorage.setItem(SAVED_PW_KEY, JSON.stringify(map));
}

export function removeSavedPassword(peerId: string): void {
  const key = peerId.replace(/\s+/g, '');
  const map = loadSavedPasswordsMap();
  if (key in map) {
    delete map[key];
    localStorage.setItem(SAVED_PW_KEY, JSON.stringify(map));
  }
}

export function clearAllSavedPasswords(): void {
  localStorage.removeItem(SAVED_PW_KEY);
}

export function getSavedPasswordCount(): number {
  return Object.keys(loadSavedPasswordsMap()).length;
}
