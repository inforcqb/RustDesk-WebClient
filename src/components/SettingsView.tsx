import React, { useState } from 'react';
import { KeyRound, Server } from 'lucide-react';
import type { ServerConfig, ThemeMode } from '@/types';
import {
  detectBrowserLocale,
  type I18nKey,
  LOCALE_NATIVE_NAMES,
  type LocaleSetting,
  type SupportedLocale,
} from '@/i18n';
import {
  clearAllSavedPasswords,
  getSavedPasswordCount,
  type WebClientPreferences,
} from '@/services/preferences';

interface SettingsViewProps {
  t: Record<I18nKey, string>;
  theme: ThemeMode;
  onThemeChange: (next: ThemeMode) => void;
  localeSetting: LocaleSetting;
  onLocaleSettingChange: (next: LocaleSetting) => void;
  preferences: WebClientPreferences;
  onPreferencesChange: (next: WebClientPreferences) => void;
  serverConfig: ServerConfig;
  onOpenServerConfig: () => void;
}

const LOCALE_OPTIONS: SupportedLocale[] = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  t,
  theme,
  onThemeChange,
  localeSetting,
  onLocaleSettingChange,
  preferences,
  onPreferencesChange,
  serverConfig,
  onOpenServerConfig,
}) => {
  const detectedName = LOCALE_NATIVE_NAMES[detectBrowserLocale()];
  const [savedPwCount, setSavedPwCount] = useState<number>(() => getSavedPasswordCount());

  return (
    <section style={{ maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-header" style={{ marginBottom: 4 }}>
        <div className="page-title-group">
          <h2>{t.settingsTitle}</h2>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.languageLabel}</div>
          </div>
          <select
            value={localeSetting}
            onChange={(e) => onLocaleSettingChange(e.target.value as LocaleSetting)}
            style={{
              height: 38,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              fontSize: 14,
              outline: 'none',
            }}
          >
            <option value="auto">{`${t.languageAuto} (${detectedName})`}</option>
            {LOCALE_OPTIONS.map((code) => (
              <option key={code} value={code}>
                {`${LOCALE_NATIVE_NAMES[code]} (${code})`}
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.themeLabel}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`gem-chip ${theme === 'dark' ? 'is-active' : ''}`}
              onClick={() => onThemeChange('dark')}
            >
              {t.themeDark}
            </button>
            <button
              type="button"
              className={`gem-chip ${theme === 'light' ? 'is-active' : ''}`}
              onClick={() => onThemeChange('light')}
            >
              {t.themeLight}
            </button>
          </div>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.usernameSuffixLabel}</div>
            <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 3 }}>
              {t.usernameSuffixDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.appendWebClientSuffix}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                appendWebClientSuffix: e.target.checked,
              })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, cursor: 'pointer' }}>
          <div>
            <div style={{ fontWeight: 500 }}>{t.autoClipboardLabel}</div>
            <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 3 }}>
              {t.autoClipboardDesc}
            </div>
          </div>
          <input
            type="checkbox"
            checked={preferences.autoClipboardSync}
            onChange={(e) =>
              onPreferencesChange({
                ...preferences,
                autoClipboardSync: e.target.checked,
              })
            }
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--md-primary)' }}
          />
        </label>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 500 }}>{t.touchModeLabel}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`gem-chip ${preferences.defaultTouchMode === 'direct' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, defaultTouchMode: 'direct' })}
            >
              {t.touchDirect}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.defaultTouchMode === 'native' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, defaultTouchMode: 'native' })}
            >
              {t.touchNative}
            </button>
            <button
              type="button"
              className={`gem-chip ${preferences.defaultTouchMode === 'trackpad' ? 'is-active' : ''}`}
              onClick={() => onPreferencesChange({ ...preferences, defaultTouchMode: 'trackpad' })}
            >
              {t.touchTrackpad}
            </button>
          </div>
        </div>
      </div>

      <div className="gem-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 500 }}>{t.savedPasswordsLabel}</div>
          <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 2 }}>
            {savedPwCount}
          </div>
        </div>
        <button
          type="button"
          className="btn-tonal"
          disabled={savedPwCount === 0}
          onClick={() => {
            clearAllSavedPasswords();
            setSavedPwCount(0);
          }}
        >
          <KeyRound size={15} />
          <span>{t.clearSavedPasswords}</span>
        </button>
      </div>

      <div className="gem-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 500 }}>{t.serverSettings}</div>
          <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 2 }}>
            {serverConfig.idServer || '-'}
          </div>
        </div>
        <button type="button" className="btn-tonal" onClick={onOpenServerConfig}>
          <Server size={15} />
          <span>{t.serverSettings}</span>
        </button>
      </div>
    </section>
  );
};
