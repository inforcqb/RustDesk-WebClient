export type TouchInputMode = 'direct' | 'trackpad';

export interface WebClientPreferences {
  appendWebClientSuffix: boolean;
  autoClipboardSync: boolean;
  defaultTouchMode: TouchInputMode;
}

const PREFS_KEY = 'rwc_preferences_v1';

const DEFAULT_PREFS: WebClientPreferences = {
  appendWebClientSuffix: true,
  autoClipboardSync: false,
  defaultTouchMode: 'direct',
};

export function loadPreferences(): WebClientPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw);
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
        parsed.defaultTouchMode === 'trackpad' ? 'trackpad' : DEFAULT_PREFS.defaultTouchMode,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePreferences(prefs: WebClientPreferences): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}
