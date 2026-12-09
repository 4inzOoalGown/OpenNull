import { useEffect, useState } from 'react';
import { ACCENT_PRESET_IDS, ACCENT_PRESETS, GESTURES, PROXY_TYPES, parseProxyAddress, parseProxyExceptions, proxyServerLabel, type SearchEngine, type Settings, type SettingsPatch } from '@browser/shared';
import { call, useQuery } from '../api.js';
import { Card, Section, SelectSetting, Setting, TextSetting, ToggleSetting } from '../components.js';
import { Icon } from '../icons.js';
import type { Translate } from '../i18n.js';

export interface SectionProps {
  s: Settings;
  patch: (p: SettingsPatch) => void;
  t: Translate;
}

export function General({ s, patch, t }: SectionProps) {
  return (
    <Card>
      <SelectSetting
        label={t('set.language')}
        value={s.general.language}
        onChange={(language) => patch({ general: { language } })}
        options={[
          { value: 'system', label: t('set.language.system') },
          { value: 'de', label: 'Deutsch' },
          { value: 'en', label: 'English' },
        ]}
      />
      <ToggleSetting label={t('set.restoreSession')} desc={t('set.restoreSession.desc')} checked={s.general.restoreSession} onChange={(restoreSession) => patch({ general: { restoreSession } })} />
    </Card>
  );
}

export function Appearance({ s, patch, t }: SectionProps) {
  return (
    <>
      <Card>
        <SelectSetting
          label={t('set.theme')}
          value={s.appearance.theme}
          onChange={(theme) => patch({ appearance: { theme } })}
          options={[
            { value: 'system', label: t('set.theme.system') },
            { value: 'light', label: t('set.theme.light') },
            { value: 'dark', label: t('set.theme.dark') },
          ]}
        />
        <Setting label={t('set.accent')} desc={t('set.accent.desc')}>
          <div className="swatches" role="radiogroup" aria-label={t('set.accent')}>
            {ACCENT_PRESET_IDS.map((id) => (
              <button
                key={id}
                role="radio"
                aria-checked={s.appearance.accent === id}
                className="swatch"
                title={t(`set.accent.${id}`)}
                aria-label={t(`set.accent.${id}`)}
                style={{ background: `linear-gradient(135deg, ${ACCENT_PRESETS[id].light} 50%, ${ACCENT_PRESETS[id].dark} 50%)` }}
                onClick={() => patch({ appearance: { accent: id } })}
              />
            ))}
            <label className={`swatch custom${s.appearance.accent.startsWith('#') ? ' selected' : ''}`} title={t('set.accent.custom')}>
              <input
                type="color"
                aria-label={t('set.accent.custom')}
                value={s.appearance.accent.startsWith('#') ? s.appearance.accent : '#3a7bd5'}
                onChange={(e) => patch({ appearance: { accent: e.target.value.toLowerCase() } })}
              />
            </label>
          </div>
        </Setting>
        <ToggleSetting label={t('set.tintFrame')} desc={t('set.tintFrame.desc')} checked={s.appearance.tintFrame} onChange={(tintFrame) => patch({ appearance: { tintFrame } })} />
        <ToggleSetting label={t('set.bookmarksBar')} desc="Ctrl+Shift+B" checked={s.appearance.showBookmarksBar} onChange={(showBookmarksBar) => patch({ appearance: { showBookmarksBar } })} />
      </Card>
      <Section title={t('set.pages')}>
        <Card>
          <ToggleSetting label={t('set.forceDark')} desc={t('set.forceDark.desc')} checked={s.appearance.forceDarkPages} onChange={(forceDarkPages) => patch({ appearance: { forceDarkPages } })} />
        </Card>
      </Section>
      <Section title={t('set.mouse')}>
        <Card>
          <ToggleSetting label={t('set.gestures')} desc={t('set.gestures.desc')} checked={s.mouse.gestures} onChange={(gestures) => patch({ mouse: { gestures } })} />
          {s.mouse.gestures && (
            <div className="list-row gesture-list">
              {GESTURES.map((g) => (
                <span key={g.pattern} className="gesture">
                  <span className="mono">{[...g.pattern].map((d) => ARROWS[d]).join('')}</span> {t(`gesture.${g.action}`)}
                </span>
              ))}
            </div>
          )}
        </Card>
      </Section>
    </>
  );
}

const ARROWS: Record<string, string> = { L: '←', R: '→', U: '↑', D: '↓' };

export function Startup({ s, patch, t }: SectionProps) {
  return (
    <Card>
      <TextSetting
        label={t('set.homepage')}
        desc={t('set.homepage.desc')}
        value={s.startup.homepage}
        placeholder="https://"
        onCommit={(homepage) => patch({ startup: { homepage: homepage && !/^[a-z]+:\/\//i.test(homepage) ? `https://${homepage}` : homepage } })}
      />
      <ToggleSetting label={t('set.newTabHomepage')} checked={s.startup.newTabShowsHomepage} disabled={!s.startup.homepage} onChange={(newTabShowsHomepage) => patch({ startup: { newTabShowsHomepage } })} />
    </Card>
  );
}

export function Search({ s, patch, t }: SectionProps) {
  const engines = useQuery('search.engines', null, [s.search.customEngines.length]).data ?? [];
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const valid = name.trim() !== '' && /^https?:\/\/.+%s/.test(url);
  const add = () => {
    const engine: SearchEngine = { id: `user-${Date.now().toString(36)}`, name: name.trim(), url: url.trim() };
    patch({ search: { customEngines: [...s.search.customEngines, engine] } });
    setName('');
    setUrl('');
  };
  return (
    <>
      <Card>
        <SelectSetting
          label={t('set.searchEngine')}
          desc={t('set.searchEngine.desc')}
          value={s.search.defaultEngine}
          onChange={(defaultEngine) => patch({ search: { defaultEngine } })}
          options={engines.map((e) => ({ value: e.id, label: e.name }))}
        />
        <ToggleSetting label={t('set.suggestions')} desc={t('set.suggestions.desc')} checked={s.search.suggestions} onChange={(suggestions) => patch({ search: { suggestions } })} />
      </Card>
      <Section title={t('set.customEngines')} hint={t('set.customEngines.desc')}>
        <Card>
          {s.search.customEngines.map((e) => (
            <div className="list-row" key={e.id}>
              <span style={{ width: 160 }} className="ellipsis">
                {e.name}
              </span>
              <span className="grow ellipsis muted mono selectable">{e.url}</span>
              <button className="icon-btn small" title={t('common.delete')} onClick={() => patch({ search: { customEngines: s.search.customEngines.filter((x) => x.id !== e.id) } })}>
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))}
          <div className="list-row">
            <input className="input" style={{ width: 160 }} placeholder={t('common.name')} value={name} onChange={(e) => setName(e.target.value)} />
            <input className="input grow" placeholder="https://example.org/search?q=%s" value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
            <button className="btn" disabled={!valid} onClick={add}>
              {t('common.add')}
            </button>
          </div>
        </Card>
      </Section>
    </>
  );
}

export function Tabs({ s, patch, t }: SectionProps) {
  return (
    <Card>
      <ToggleSetting label={t('set.hibernate')} desc={t('set.hibernate.desc')} checked={s.tabs.hibernateInactive} onChange={(hibernateInactive) => patch({ tabs: { hibernateInactive } })} />
      <Setting label={t('set.hibernateAfter')}>
        <input
          className="input num"
          type="number"
          min={1}
          max={1440}
          style={{ width: 90 }}
          value={s.tabs.hibernateAfterMinutes}
          disabled={!s.tabs.hibernateInactive}
          onChange={(e) => patch({ tabs: { hibernateAfterMinutes: Number(e.target.value) || 30 } })}
        />
      </Setting>
      <ToggleSetting label={t('set.tabNextToCurrent')} checked={s.tabs.openNewTabNextToCurrent} onChange={(openNewTabNextToCurrent) => patch({ tabs: { openNewTabNextToCurrent } })} />
      <ToggleSetting label={t('set.blockAutoplay')} desc={t('set.blockAutoplay.desc')} checked={s.tabs.blockAutoplay} onChange={(blockAutoplay) => patch({ tabs: { blockAutoplay } })} />
    </Card>
  );
}

export function Downloads({ s, patch, t }: SectionProps) {
  return (
    <Card>
      <Setting label={t('set.downloadDir')} desc={<span className="selectable mono">{s.downloads.directory || t('set.downloadDir.default')}</span>}>
        {s.downloads.directory && (
          <button className="btn" onClick={() => patch({ downloads: { directory: '' } })}>
            {t('common.reset')}
          </button>
        )}
        <button className="btn" onClick={() => void call('settings.chooseDownloadDirectory', null)}>
          {t('common.choose')}
        </button>
      </Setting>
      <ToggleSetting label={t('set.askWhere')} checked={s.downloads.askWhereToSave} onChange={(askWhereToSave) => patch({ downloads: { askWhereToSave } })} />
      <ToggleSetting label={t('set.warnExe')} desc={t('set.warnExe.desc')} checked={s.downloads.warnExecutables} onChange={(warnExecutables) => patch({ downloads: { warnExecutables } })} />
    </Card>
  );
}

export function Privacy({ s, patch, t }: SectionProps) {
  return (
    <>
      <div className="notice">{t('set.privacy.statement')}</div>
      <Card>
        <ToggleSetting label={t('set.history')} desc={t('set.history.desc')} checked={s.privacy.historyEnabled} onChange={(historyEnabled) => patch({ privacy: { historyEnabled } })} />
        <ToggleSetting label={t('set.stripParams')} desc={t('set.stripParams.desc')} checked={s.privacy.stripTrackingParams} onChange={(stripTrackingParams) => patch({ privacy: { stripTrackingParams } })} />
        <ToggleSetting label={t('set.gpc')} desc={t('set.gpc.desc')} checked={s.privacy.sendGpc} onChange={(sendGpc) => patch({ privacy: { sendGpc } })} />
        <ToggleSetting label={t('set.cookieBanners')} desc={t('set.cookieBanners.desc')} checked={s.privacy.rejectCookieBanners} onChange={(rejectCookieBanners) => patch({ privacy: { rejectCookieBanners } })} />
        <ToggleSetting
          label={t('set.thirdPartyCookies')}
          desc={t('set.thirdPartyCookies.desc')}
          checked={s.privacy.blockThirdPartyCookies}
          onChange={(blockThirdPartyCookies) => patch({ privacy: { blockThirdPartyCookies } })}
        />
        <SelectSetting
          label={t('set.webrtc')}
          desc={t('set.webrtc.desc')}
          value={s.privacy.webrtcPolicy}
          onChange={(webrtcPolicy) => patch({ privacy: { webrtcPolicy } })}
          options={[
            { value: 'default', label: t('set.webrtc.default') },
            { value: 'public-only', label: t('set.webrtc.public') },
            { value: 'disable-non-proxied', label: t('set.webrtc.strict') },
          ]}
        />
        <ToggleSetting label={t('set.clearOnExit')} desc={t('set.clearOnExit.desc')} checked={s.privacy.clearDataOnExit} onChange={(clearDataOnExit) => patch({ privacy: { clearDataOnExit } })} />
      </Card>
      <div className="notice">{t('set.fingerprint.note')}</div>
    </>
  );
}

export function Security({ s, patch, t }: SectionProps) {
  return (
    <>
      <Card>
        <ToggleSetting label={t('set.httpsFirst')} desc={t('set.httpsFirst.desc')} checked={s.security.httpsFirst} onChange={(httpsFirst) => patch({ security: { httpsFirst } })} />
        <ToggleSetting label={t('set.dangerous')} desc={t('set.dangerous.desc')} checked={s.security.blockDangerousSites} onChange={(blockDangerousSites) => patch({ security: { blockDangerousSites } })} />
        <ToggleSetting
          label={t('set.lookalike')}
          desc={t('set.lookalike.desc')}
          checked={s.security.lookalikeWarning}
          disabled={!s.security.blockDangerousSites}
          onChange={(lookalikeWarning) => patch({ security: { lookalikeWarning } })}
        />
      </Card>
      <div className="notice">{t('set.security.note')}</div>
    </>
  );
}

export function Proxy({ s, patch, t }: SectionProps) {
  const proxy = s.proxy;
  const [host, setHost] = useState(proxy.host);
  const [port, setPort] = useState(String(proxy.port));
  const [exceptions, setExceptions] = useState(proxy.exceptions.join('\n'));
  const [error, setError] = useState('');
  useEffect(() => setHost(proxy.host), [proxy.host]);
  useEffect(() => setPort(String(proxy.port)), [proxy.port]);
  useEffect(() => setExceptions(proxy.exceptions.join('\n')), [proxy.exceptions.join('\n')]);

  const commitHost = () => {
    const text = host.trim();
    if (text === proxy.host) return setError('');
    if (text === '') {
      setError('');
      return patch({ proxy: { host: '', enabled: false } });
    }
    // Also takes what VPN providers show: "socks5://10.64.0.1:1080".
    const parsed = parseProxyAddress(text);
    if (!parsed) return setError(t('proxy.hostInvalid'));
    setError('');
    patch({ proxy: { host: parsed.host, ...(parsed.type ? { type: parsed.type } : {}), ...(parsed.port ? { port: parsed.port } : {}) } });
  };
  const commitPort = () => {
    const value = Number(port);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      setError(t('proxy.portInvalid'));
      setPort(String(proxy.port));
      return;
    }
    setError('');
    if (value !== proxy.port) patch({ proxy: { port: value } });
  };
  const commitExceptions = () => {
    const list = parseProxyExceptions(exceptions);
    setExceptions(list.join('\n'));
    if (list.join('\n') !== proxy.exceptions.join('\n')) patch({ proxy: { exceptions: list } });
  };

  return (
    <>
      <div className="notice">{t('proxy.intro')}</div>
      <Card>
        <ToggleSetting
          label={t('proxy.enabled')}
          desc={proxy.host ? t('proxy.enabled.desc') : t('proxy.enabled.needsHost')}
          checked={proxy.enabled}
          disabled={!proxy.host}
          onChange={(enabled) => patch({ proxy: { enabled } })}
        />
        <SelectSetting
          label={t('proxy.type')}
          desc={t('proxy.type.desc')}
          value={proxy.type}
          onChange={(type) => patch({ proxy: { type } })}
          options={PROXY_TYPES.map((value) => ({ value, label: t(`proxy.type.${value}`) }))}
        />
        <Setting label={t('proxy.host')} desc={t('proxy.host.desc')}>
          <input
            className="input"
            style={{ width: 260 }}
            value={host}
            placeholder="socks5://10.64.0.1:1080"
            spellCheck={false}
            aria-invalid={error === t('proxy.hostInvalid')}
            onChange={(e) => setHost(e.target.value)}
            onBlur={commitHost}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </Setting>
        <Setting label={t('proxy.port')}>
          <input
            className="input"
            style={{ width: 100 }}
            inputMode="numeric"
            value={port}
            spellCheck={false}
            onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
            onBlur={commitPort}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </Setting>
        {error && <div className="list-row" role="alert" style={{ color: 'var(--c-danger)' }}>{error}</div>}
        <div className="list-row muted small selectable">
          {proxy.enabled ? t('proxy.status.on', { server: proxyServerLabel(proxy) }) : t('proxy.status.off')}
        </div>
      </Card>
      <Section title={t('proxy.exceptions')} hint={t('proxy.exceptions.desc')}>
        <Card>
          <textarea
            className="input"
            style={{ width: '100%', minHeight: 90, resize: 'vertical' }}
            value={exceptions}
            placeholder={'example.com\n192.168.1.1'}
            spellCheck={false}
            aria-label={t('proxy.exceptions')}
            onChange={(e) => setExceptions(e.target.value)}
            onBlur={commitExceptions}
          />
        </Card>
      </Section>
      <div className="notice warn">{t('proxy.limits')}</div>
    </>
  );
}
