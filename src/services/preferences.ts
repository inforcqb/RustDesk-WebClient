export type TouchInputMode = 'direct' | 'native' | 'trackpad';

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
  customVideoPolicy: CustomVideoPolicyPrefs;
}

const PREFS_KEY = 'rwc_preferences_v1';
const SAVED_PW_KEY = 'rwc_saved_passwords_v1';

const DEFAULT_CUSTOM_POLICY: CustomVideoPolicyPrefs = {
  targetBitrateKbps: 8000,
  referenceBitrateKbps: 8000,
  followTargetBitrate: true,
  minFps: 15,
  maxFps: 60,
  unlockHighFps: false,
};

const DEFAULT_PREFS: WebClientPreferences = {
  appendWebClientSuffix: true,
  autoClipboardSync: false,
  defaultTouchMode: 'direct',
  customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY },
};

export function loadPreferences(): WebClientPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS, customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY } };
    const parsed = JSON.parse(raw);
    const cp = parsed.customVideoPolicy || {};
    const target = Number(cp.targetBitrateKbps) || DEFAULT_CUSTOM_POLICY.targetBitrateKbps;
    const follow = typeof cp.followTargetBitrate === 'boolean' ? cp.followTargetBitrate : true;
    const ref = follow ? target : Number(cp.referenceBitrateKbps) || target;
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
      customVideoPolicy: {
        targetBitrateKbps: Math.max(200, Math.min(100000, Math.round(target))),
        referenceBitrateKbps: Math.max(200, Math.min(target, Math.round(ref))),
        followTargetBitrate: follow,
        minFps: Math.max(5, Math.min(240, Math.round(Number(cp.minFps) || DEFAULT_CUSTOM_POLICY.minFps))),
        maxFps: Math.max(5, Math.min(240, Math.round(Number(cp.maxFps) || DEFAULT_CUSTOM_POLICY.maxFps))),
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
