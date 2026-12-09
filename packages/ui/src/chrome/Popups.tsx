import { useEffect, useState } from 'react';
import { GROUP_COLORS, internalUrl, type DownloadEntry, type SiteInfo, type SiteSettingKey, type TabGroup, type TabState } from '@browser/shared';
import { call } from '../api.js';
import { Icon } from '../icons.js';
import { formatBytes, formatDateTime, useLanguage, useT } from '../i18n.js';

export function ShieldPopup({ tab, onClose }: { tab: TabState; onClose: () => void }) {
  const t = useT();
  const lang = useLanguage();
  const [info, setInfo] = useState<SiteInfo | null>(null);
  const load = () => void call('site.getInfo', tab.id).then(setInfo);
  useEffect(load, [tab.id, tab.url, tab.blocked.ads, tab.blocked.trackers, tab.blocked.popups, tab.cookieBanner]);
  if (!info) return <div className="popup shield-popup" />;

  const isWeb = /^https?:/.test(info.url);
  const set = (key: SiteSettingKey, enabled: boolean) => {
    // "enabled" is the default → store nothing; only deviations are remembered.
    void call('site.setSetting', { host: info.host, key, value: enabled ? null : false, reloadTabId: tab.id }).then(load);
  };
  const adblockOn = info.siteSettings.adblock !== false;
  const row = (key: SiteSettingKey, label: string, disabled = false) => (
    <label className="shield-row" key={key}>
      <span className="grow">{label}</span>
      <input type="checkbox" className="toggle" checked={info.siteSettings[key] !== false} disabled={disabled} onChange={(e) => set(key, e.target.checked)} />
    </label>
  );
  const cert = info.certificate;

  return (
    <div className="popup shield-popup" role="dialog" aria-label={t('shield.button')}>
      <div className="row">
        <Icon name={adblockOn && info.adblockEnabledGlobally ? 'shieldCheck' : 'shieldOff'} size={20} />
        <h2 className="ellipsis grow">{info.host ? t('shield.title', { host: info.host }) : t('shield.titleEmpty')}</h2>
        <button className="icon-btn small" onClick={onClose} aria-label="Close">
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className={`notice${info.connection === 'insecure' ? ' danger' : ''}`}>
        <div className="row">
          <Icon name={info.connection === 'secure' ? 'lock' : info.connection === 'insecure' ? 'warning' : 'info'} size={14} />
          <span>{t(`conn.${info.connection}`)}</span>
        </div>
        {cert && <div className="selectable" style={{ marginTop: 4 }}>{t('shield.cert', { subject: cert.subject, issuer: cert.issuer, date: formatDateTime(cert.validTo, lang) })}</div>}
      </div>
      {!isWeb ? (
        <p className="muted small">{t('shield.internal')}</p>
      ) : (
        <>
          {!info.filtersReady && <div className="notice warn">{t('shield.notReady')}</div>}
          {!info.adblockEnabledGlobally && <div className="notice warn">{t('shield.globalOff')}</div>}
          <div className="shield-counts">
            {(['ads', 'trackers', 'popups', 'dangerous'] as const).map((key) => (
              <div key={key}>
                <div className="n">{info.blocked[key]}</div>
                <div className="muted small">{t(`shield.${key}`)}</div>
              </div>
            ))}
          </div>
          <div className="row small">
            <span className="muted grow">{t('shield.level')}</span>
            <span className="badge ok">{t(`shield.level.${info.level}`)}</span>
          </div>
          <div>
            <h3 style={{ marginBottom: 4 }}>{t('shield.site')}</h3>
            {row('adblock', t('shield.adblock'), !info.adblockEnabledGlobally)}
            {row('cosmetic', t('shield.cosmetic'), !adblockOn || !info.adblockEnabledGlobally)}
            {row('scriptlets', t('shield.scriptlets'), !adblockOn || !info.adblockEnabledGlobally)}
            {row('popups', t('shield.popupBlock'))}
            {row('stripTrackingParams', t('shield.params'))}
            {/(^|\.)youtube\.com$/.test(info.host) && row('sponsorblock', t('shield.sponsorblock'))}
            {row('cookieBanners', t('shield.cookieBanners'), !info.cookieBanners.enabledGlobally || info.cookieBanners.unavailable)}
            {info.cookieBanners.unavailable ? (
              <p className="muted small">{t('shield.cookie.strict')}</p>
            ) : (
              info.cookieBanners.result && <p className="muted small cookie-banner-result">{t(`shield.cookie.${info.cookieBanners.result.state}`, { cmp: info.cookieBanners.result.cmp })}</p>
            )}
            {info.autoplay.blockedGlobally && (
              <label className="shield-row" key="autoplay">
                <span className="grow">{t('shield.autoplay')}</span>
                <input
                  type="checkbox"
                  className="toggle"
                  checked={info.autoplay.allowedHere}
                  // Only a deviation from the site's default is stored.
                  onChange={(e) => void call('site.setSetting', { host: info.host, key: 'autoplay', value: e.target.checked === info.autoplay.defaultHere ? null : e.target.checked, reloadTabId: tab.id }).then(load)}
                />
              </label>
            )}
            <p className="faint small" style={{ marginTop: 6 }}>{t('shield.securityNote')}</p>
          </div>
          {info.blockedPopups.length > 0 && (
            <div>
              <h3 style={{ marginBottom: 4 }}>{t('shield.blockedPopups')}</h3>
              {info.blockedPopups.slice(-5).map((popup, i, list) => (
                <div className="shield-row small" key={`${popup.time}-${i}`}>
                  <span className="grow ellipsis selectable" title={popup.url}>
                    {popup.url || 'about:blank'} <span className="faint">({t(`popup.reason.${popup.reason}`)})</span>
                  </span>
                  {/^https?:/.test(popup.url) && (
                    <button className="btn small" onClick={() => void call('site.openBlockedPopup', { tabId: tab.id, index: info.blockedPopups.length - list.length + i })}>
                      {t('shield.openPopup')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div>
            <h3 style={{ marginBottom: 4 }}>{t('shield.permissions')}</h3>
            {info.activePermissions.length === 0 && info.permissions.length === 0 && <p className="muted small">{t('shield.noPermissions')}</p>}
            {info.permissions.map((p) => (
              <div className="shield-row small" key={p.id}>
                <span className="grow">{t(`perm.${p.permission}`)}</span>
                <span className={`badge ${p.decision === 'allow' ? 'ok' : 'danger'}`}>{p.decision === 'allow' ? t('perm.allowAlways') : t('perm.blockAlways')}</span>
                <button className="btn small" onClick={() => void call('permissions.remove', p.id).then(load)}>{t('shield.revoke')}</button>
              </div>
            ))}
            {info.activePermissions.filter((name) => !info.permissions.some((p) => p.permission === name)).map((name) => (
              <div className="shield-row small" key={name}>
                <span className="grow">{t(`perm.${name}`)}</span>
                <span className="badge ok">{t('shield.once')}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <button
        className="btn"
        onClick={() => {
          onClose();
          void call('tabs.create', { url: internalUrl('protection') });
        }}
      >
        <Icon name="shield" size={14} />
        {t('shield.center')}
      </button>
    </div>
  );
}

export function DownloadRow({ entry }: { entry: DownloadEntry }) {
  const t = useT();
  const act = (action: Parameters<typeof call<'downloads.action'>>[1]['action']) => void call('downloads.action', { id: entry.id, action });
  const running = entry.status === 'progressing' || entry.status === 'paused';
  const percent = entry.totalBytes > 0 ? Math.min(100, Math.round((entry.receivedBytes / entry.totalBytes) * 100)) : null;
  const eta = entry.secondsRemaining;
  const etaText = eta === null || eta === undefined ? '' : eta >= 3600 ? `${Math.floor(eta / 3600)} h ${Math.round((eta % 3600) / 60)} min` : eta >= 60 ? `${Math.round(eta / 60)} min` : `${eta} s`;
  return (
    <div className="dl-item">
      <div className="row">
        <Icon name={entry.dangerous ? 'warning' : 'file'} size={15} />
        <span className="grow ellipsis selectable" title={entry.path || entry.filename}>{entry.filename}</span>
        {entry.status === 'awaiting-confirmation' && (
          <>
            <button className="btn small" onClick={() => act('keep')}>{t('dl.keep')}</button>
            <button className="btn small danger" onClick={() => act('discard')}>{t('dl.discard')}</button>
          </>
        )}
        {entry.status === 'progressing' && <button className="icon-btn small" title={t('dl.pause')} onClick={() => act('pause')}><Icon name="pause" size={13} /></button>}
        {entry.status === 'paused' && entry.canResume && <button className="icon-btn small" title={t('dl.resume')} onClick={() => act('resume')}><Icon name="play" size={13} /></button>}
        {running && <button className="icon-btn small" title={t('dl.cancel')} onClick={() => act('cancel')}><Icon name="close" size={12} /></button>}
        {entry.status === 'completed' && (
          <>
            <button className="btn small" onClick={() => act('open')}>{t('dl.open')}</button>
            <button className="icon-btn small" title={t('dl.show')} onClick={() => act('show')}><Icon name="folder" size={14} /></button>
          </>
        )}
        {!running && entry.status !== 'awaiting-confirmation' && <button className="icon-btn small" title={t('dl.remove')} onClick={() => act('remove')}><Icon name="trash" size={13} /></button>}
      </div>
      {entry.status === 'awaiting-confirmation' && <div className="notice warn">{t('dl.warning', { host: entry.sourceHost || '?' })}</div>}
      {running && percent !== null && <div className="progress"><div style={{ width: `${percent}%` }} /></div>}
      <div className="muted small num ellipsis">
        {t(`dl.status.${entry.status}`)} · {formatBytes(entry.receivedBytes)}
        {entry.totalBytes > 0 && entry.status !== 'completed' ? ` / ${formatBytes(entry.totalBytes)}` : ''}
        {entry.status === 'progressing' && entry.bytesPerSecond ? ` · ${formatBytes(entry.bytesPerSecond)}/s` : ''}
        {entry.status === 'progressing' && etaText ? ` · ${t('dl.remaining', { time: etaText })}` : ''}
        {entry.sourceHost ? ` · ${entry.sourceHost}` : ''}
      </div>
    </div>
  );
}

export function DownloadsPopup({ downloads, onClose }: { downloads: DownloadEntry[]; onClose: () => void }) {
  const t = useT();
  return (
    <div className="popup dl-popup" role="dialog" aria-label={t('nav.downloads')}>
      {downloads.length === 0 && <p className="muted" style={{ padding: 12 }}>{t('dl.empty')}</p>}
      {downloads.slice(0, 5).map((entry) => <DownloadRow key={entry.id} entry={entry} />)}
      <button
        className="btn"
        style={{ width: '100%', marginTop: 8 }}
        onClick={() => {
          onClose();
          void call('tabs.create', { url: internalUrl('downloads') });
        }}
      >
        {t('dl.showAll')}
      </button>
    </div>
  );
}

export function GroupPopup({ group, left, onClose }: { group: TabGroup; left: number; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState(group.name);
  const save = (next: Partial<TabGroup>) => void call('groups.save', { id: group.id, name: next.name ?? name, color: next.color ?? group.color });
  return (
    <div className="popup group-popup" style={{ left: Math.max(8, left) }} role="dialog">
      <input className="input" autoFocus aria-label={t('group.name')} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => save({})} onKeyDown={(e) => e.key === 'Enter' && (save({}), onClose())} />
      <div className="row wrap">
        {GROUP_COLORS.map((color) => (
          <button key={color} className={`color-dot${group.color === color ? ' selected' : ''}`} style={{ ['--dot' as string]: `var(--g-${color})` }} aria-label={color} onClick={() => save({ color })} />
        ))}
      </div>
      <button
        className="btn small"
        onClick={() => {
          void call('groups.remove', group.id);
          onClose();
        }}
      >
        {t('group.ungroup')}
      </button>
    </div>
  );
}
