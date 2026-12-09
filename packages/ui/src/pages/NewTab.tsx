import { useEffect, useState } from 'react';
import { BRANDING, internalUrl, type AdblockStatus, type StatsSnapshot } from '@browser/shared';
import { call, useEvent, useOnionStatus, useQuery } from '../api.js';
import { Icon } from '../icons.js';
import { formatNumber, useLanguage, useT } from '../i18n.js';

export function NewTabPage() {
  const t = useT();
  const lang = useLanguage();
  const [query, setQuery] = useState('');
  const [stats, setStats] = useState<StatsSnapshot | null>(null);
  const context = useQuery('page.context', null).data;
  const top = useQuery('history.top', 8).data ?? [];
  const [status, setStatus] = useState<AdblockStatus | null>(null);
  // The notice below must disappear by itself as soon as the filters are ready.
  useEvent('adblock-status', setStatus);
  useEffect(() => {
    document.title = t('newtab.title');
    void call('stats.get', null).then(setStats);
    void call('adblock.status', null).then(setStatus);
  }, []);
  const hostOf = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  };
  return (
    <div className="newtab">
      <div className="brand">{BRANDING.productName}</div>
      <form
        className="searchbox"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) void call('page.navigate', query);
        }}
      >
        <Icon name="search" />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('address.placeholder')} aria-label={t('address.placeholder')} spellCheck={false} />
      </form>
      {context?.onion && <OnionNotice />}
      {context?.private && !context.onion && (
        <div className="notice" style={{ maxWidth: 640 }}>
          <strong>{t('newtab.privateTitle')}</strong>
          <p style={{ marginTop: 4 }}>{t('newtab.privateText')}</p>
        </div>
      )}
      {status && !status.ready && <div className="notice warn" style={{ maxWidth: 640 }}>{status.updating ? t('newtab.filtersLoading') : t('newtab.filtersMissing')}</div>}
      {!context?.private && top.length > 0 && (
        <div className="top-sites">
          {top.map((site) => (
            <button key={site.url} className="top-site" title={site.url} onClick={() => void call('page.navigate', site.url)}>
              <Icon name="globe" size={14} />
              <span className="ellipsis">{site.title || hostOf(site.url)}</span>
            </button>
          ))}
        </div>
      )}
      {stats && !context?.private && (
        <div className="stat-grid" style={{ maxWidth: 840 }}>
          {(['ads', 'trackers', 'popups', 'dangerous'] as const).map((key) => (
            <div className="stat" key={key}>
              <div className="n">{formatNumber(stats.totals[key], lang)}</div>
              <div className="muted small">{t(`shield.${key}`)}</div>
            </div>
          ))}
        </div>
      )}
      <a className="small" onClick={() => void call('page.navigate', internalUrl('protection'))}>{t('shield.center')}</a>
    </div>
  );
}

function OnionNotice() {
  const t = useT();
  const status = useOnionStatus();
  const connected = status?.phase === 'connected';
  return (
    <div className={`notice${connected ? '' : ' warn'}`} style={{ maxWidth: 640 }}>
      <strong>
        <Icon name="onion" size={14} /> {t('newtab.onionTitle')}
      </strong>
      <p style={{ marginTop: 4 }}>{connected ? t('newtab.onionConnected') : t('newtab.onionWaiting')}</p>
      <p style={{ marginTop: 4 }} className="faint">{t('newtab.onionLimits')}</p>
    </div>
  );
}
