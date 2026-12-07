import { useEffect, useState } from 'react';
import { SITE_SETTING_KEYS, SPONSORBLOCK_CATEGORIES, internalUrl, type AdblockStatus, type RuleError, type Settings, type SponsorBlockCategory } from '@browser/shared';
import { call, useEvent, useQuery } from '../api.js';
import { Card, Section, Setting, ToggleSetting } from '../components.js';
import { Icon } from '../icons.js';
import { formatBytes, formatDateTime, formatNumber, useLanguage, type Translate } from '../i18n.js';
import type { SectionProps } from './SettingsBasic.js';

export function LevelSelector({ s, t }: { s: Settings; t: Translate }) {
  return (
    <Card>
      {(['standard', 'strict', 'custom'] as const).map((level) => (
        <label className="setting" key={level} style={{ cursor: 'pointer' }}>
          <input type="radio" name="level" checked={s.adblock.level === level} onChange={() => void call('settings.setLevel', level)} style={{ accentColor: 'var(--c-accent)' }} />
          <div className="label">
            <div>{t(`shield.level.${level}`)}</div>
            <div className="desc">{t(`set.level.${level}.desc`)}</div>
          </div>
        </label>
      ))}
    </Card>
  );
}

export function Adblock({ s, patch, t }: SectionProps) {
  const [rules, setRules] = useState(s.adblock.customRules);
  const [errors, setErrors] = useState<RuleError[] | null>(null);
  useEffect(() => setRules(s.adblock.customRules), [s.adblock.customRules]);
  const toggleCategory = (category: SponsorBlockCategory, on: boolean) => {
    const set = new Set(s.sponsorblock.categories);
    if (on) set.add(category);
    else set.delete(category);
    patch({ sponsorblock: { categories: [...set] } });
  };
  const off = !s.adblock.enabled;
  return (
    <>
      <Card>
        <ToggleSetting label={t('set.adblock')} desc={t('set.adblock.desc')} checked={s.adblock.enabled} onChange={(enabled) => patch({ adblock: { enabled } })} />
      </Card>
      <Section title={t('shield.level')}>
        <LevelSelector s={s} t={t} />
      </Section>
      <Section title={t('set.adblock.details')}>
        <Card>
          <ToggleSetting label={t('shield.cosmetic')} desc={t('set.cosmetic.desc')} checked={s.adblock.cosmetic} disabled={off} onChange={(cosmetic) => patch({ adblock: { cosmetic } })} />
          <ToggleSetting label={t('shield.scriptlets')} desc={t('set.scriptlets.desc')} checked={s.adblock.scriptlets} disabled={off} onChange={(scriptlets) => patch({ adblock: { scriptlets } })} />
          <ToggleSetting label={t('set.ytFallback')} desc={t('set.ytFallback.desc')} checked={s.adblock.youtubeFallback} disabled={off} onChange={(youtubeFallback) => patch({ adblock: { youtubeFallback } })} />
        </Card>
      </Section>
      <Section title={t('set.popups')}>
        <Card>
          <ToggleSetting label={t('shield.popupBlock')} desc={t('set.popups.desc')} checked={s.popups.enabled} onChange={(enabled) => patch({ popups: { enabled } })} />
          <ToggleSetting
            label={t('set.popupAdTargets')}
            desc={t('set.popupAdTargets.desc')}
            checked={s.popups.blockAdTargets}
            disabled={!s.popups.enabled}
            onChange={(blockAdTargets) => patch({ popups: { blockAdTargets } })}
          />
        </Card>
      </Section>
      <Section title="SponsorBlock" hint={t('set.sponsorblock.privacy')}>
        <Card>
          <ToggleSetting label={t('set.sponsorblock')} desc={t('set.sponsorblock.desc')} checked={s.sponsorblock.enabled} onChange={(enabled) => patch({ sponsorblock: { enabled } })} />
          {SPONSORBLOCK_CATEGORIES.map((category) => (
            <label className="list-row" key={category} style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                className="checkbox"
                disabled={!s.sponsorblock.enabled}
                checked={s.sponsorblock.categories.includes(category)}
                onChange={(e) => toggleCategory(category, e.target.checked)}
              />
              <span>{t(`sb.${category}`)}</span>
            </label>
          ))}
        </Card>
      </Section>
      <Section title={t('set.customRules')} hint={t('set.customRules.desc')}>
        <textarea
          className="textarea"
          rows={8}
          spellCheck={false}
          value={rules}
          onChange={(e) => setRules(e.target.value)}
          placeholder={'||ads.example.com^\nexample.com##.banner\n@@||example.org^$document'}
        />
        <div className="row">
          <button
            className="btn primary"
            disabled={rules === s.adblock.customRules}
            onClick={() => {
              void call('adblock.validateRules', rules).then(setErrors);
              patch({ adblock: { customRules: rules } });
            }}
          >
            {t('common.save')}
          </button>
          <button className="btn" onClick={() => void call('adblock.validateRules', rules).then(setErrors)}>
            {t('set.customRules.check')}
          </button>
          {errors && errors.length === 0 && <span className="badge ok">{t('set.customRules.ok')}</span>}
        </div>
        {errors && errors.length > 0 && (
          <div className="notice warn selectable">
            {errors.slice(0, 20).map((e) => (
              <div key={e.line} className="mono">
                {t('set.customRules.error', { line: e.line })}: {e.text} ({e.reason})
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

export function Lists({ s, patch, t }: SectionProps) {
  const lang = useLanguage();
  const [status, setStatus] = useState<AdblockStatus | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  useEffect(() => {
    void call('adblock.status', null).then(setStatus);
  }, [s.adblock.enabledLists.length, s.adblock.customLists.length]);
  useEvent('adblock-status', setStatus);
  if (!status) return null;
  const toggle = (id: string, on: boolean) => {
    const set = new Set(s.adblock.enabledLists);
    if (on) set.add(id);
    else set.delete(id);
    patch({ adblock: { enabledLists: [...set] } });
  };
  const categories = ['ads', 'privacy', 'security', 'annoyances', 'regional', 'custom'] as const;
  const headline = status.updating
    ? t('lists.updating')
    : status.ready
      ? t('lists.ready', { network: formatNumber(status.networkFilters, lang), cosmetic: formatNumber(status.cosmeticFilters, lang) })
      : t('lists.notReady');
  return (
    <>
      <Card>
        <Setting
          label={headline}
          desc={
            <>
              {t('lists.lastUpdate')}: {formatDateTime(status.lastUpdate, lang)} · {status.engineName} {status.engineVersion}
              {status.lastError ? <span style={{ color: 'var(--c-danger)' }}> · {status.lastError}</span> : null}
            </>
          }
        >
          <button className="btn primary" disabled={status.updating} onClick={() => void call('adblock.update', null)}>
            {t('lists.updateNow')}
          </button>
        </Setting>
        <ToggleSetting label={t('lists.auto')} checked={s.adblock.autoUpdateLists} onChange={(autoUpdateLists) => patch({ adblock: { autoUpdateLists } })} />
        <Setting label={t('lists.interval')}>
          <input
            className="input num"
            type="number"
            min={1}
            max={720}
            style={{ width: 90 }}
            disabled={!s.adblock.autoUpdateLists}
            value={s.adblock.updateIntervalHours}
            onChange={(e) => patch({ adblock: { updateIntervalHours: Number(e.target.value) || 24 } })}
          />
        </Setting>
      </Card>
      {categories.map((category) => {
        const lists = status.lists.filter((l) => l.category === category);
        if (lists.length === 0) return null;
        return (
          <Section key={category} title={t(`lists.cat.${category}`)}>
            <Card>
              {lists.map((list) => (
                <div className="setting" key={list.id}>
                  <input type="checkbox" className="toggle" aria-label={list.name} checked={list.enabled} onChange={(e) => toggle(list.id, e.target.checked)} />
                  <div className="label">
                    <div className="row">
                      <span className="ellipsis">{list.name}</span>
                      {list.error && (
                        <span className="badge danger" title={list.error}>
                          {t('lists.error')}
                        </span>
                      )}
                    </div>
                    <div className="desc selectable">
                      {list.lastUpdated
                        ? `${formatDateTime(list.lastUpdated, lang)} · ${formatBytes(list.bytes)} · ${formatNumber(list.networkFilters + list.cosmeticFilters, lang)} ${t('lists.rules')}`
                        : t('lists.notLoaded')}
                      {list.unsupported > 0 ? ` · ${formatNumber(list.unsupported, lang)} ${t('lists.unsupported')}` : ''}
                      {list.version ? ` · ${list.version}` : ''} · {t('lists.license')}: {list.license}
                    </div>
                  </div>
                  {list.hasPrevious && (
                    <button className="btn small" title={t('lists.restore.desc')} onClick={() => void call('adblock.restorePrevious', list.id)}>
                      {t('lists.restore')}
                    </button>
                  )}
                  {list.custom && (
                    <button className="icon-btn small" title={t('common.delete')} onClick={() => void call('adblock.removeCustomList', list.id)}>
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </div>
              ))}
            </Card>
          </Section>
        );
      })}
      <Section title={t('lists.add')} hint={t('lists.add.desc')}>
        <Card>
          <div className="list-row">
            <input className="input" style={{ width: 180 }} placeholder={t('common.name')} value={name} onChange={(e) => setName(e.target.value)} />
            <input className="input grow" placeholder="https://example.org/filters.txt" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} />
            <button
              className="btn"
              disabled={!name.trim() || !/^https:\/\/.+/.test(url.trim())}
              onClick={() => {
                void call('adblock.addCustomList', { name: name.trim(), url: url.trim() });
                setName('');
                setUrl('');
              }}
            >
              {t('common.add')}
            </button>
            <button className="btn" onClick={() => void call('adblock.importListFile', null)}>
              {t('lists.importFile')}
            </button>
          </div>
        </Card>
      </Section>
    </>
  );
}

export function Exceptions({ t }: SectionProps) {
  const { data, reload } = useQuery('siteSettings.list', null);
  const [host, setHost] = useState('');
  const clean = host
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  return (
    <Section hint={t('exc.desc')}>
      <Card>
        <div className="list-row">
          <input className="input grow" placeholder="example.org" spellCheck={false} value={host} onChange={(e) => setHost(e.target.value)} />
          <button
            className="btn"
            disabled={!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(clean)}
            onClick={() => {
              void call('site.setSetting', { host: clean, key: 'adblock', value: false }).then(reload);
              setHost('');
            }}
          >
            {t('exc.add')}
          </button>
        </div>
        {(data ?? []).map((entry) => (
          <div className="list-row" key={entry.host}>
            <span className="grow selectable">{entry.host}</span>
            {SITE_SETTING_KEYS.filter((key) => entry.settings[key] === false).map((key) => (
              <span className="badge warn" key={key}>
                {t(`exc.off.${key}`)}
              </span>
            ))}
            <button className="icon-btn small" title={t('common.delete')} onClick={() => void call('siteSettings.remove', entry.host).then(reload)}>
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
        {data?.length === 0 && <div className="list-row muted">{t('exc.empty')}</div>}
      </Card>
    </Section>
  );
}

export function Permissions({ s, patch, t }: SectionProps) {
  const { data, reload } = useQuery('permissions.list', null);
  return (
    <>
      <Card>
        <ToggleSetting
          label={t('set.blockNotifications')}
          desc={t('set.blockNotifications.desc')}
          checked={s.permissions.blockNotificationRequests}
          onChange={(blockNotificationRequests) => patch({ permissions: { blockNotificationRequests } })}
        />
      </Card>
      <Section title={t('set.storedPermissions')} hint={t('set.storedPermissions.desc')}>
        <Card>
          {(data ?? []).map((p) => (
            <div className="list-row" key={p.id}>
              <span className="grow ellipsis selectable">{p.origin}</span>
              <span>{t(`perm.${p.permission}`)}</span>
              <select
                className="select"
                value={p.decision}
                onChange={(e) => void call('permissions.set', { origin: p.origin, permission: p.permission, decision: e.target.value as 'allow' | 'block' }).then(reload)}
              >
                <option value="allow">{t('perm.allowAlways')}</option>
                <option value="block">{t('perm.blockAlways')}</option>
              </select>
              <button className="icon-btn small" title={t('shield.revoke')} onClick={() => void call('permissions.remove', p.id).then(reload)}>
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))}
          {data?.length === 0 && <div className="list-row muted">{t('set.storedPermissions.empty')}</div>}
        </Card>
      </Section>
    </>
  );
}

export function Cookies({ t }: SectionProps) {
  const { data, reload } = useQuery('siteData.cookieHosts', null);
  const [what, setWhat] = useState({ cookies: true, cache: true, storage: true });
  const [done, setDone] = useState(false);
  const [filter, setFilter] = useState('');
  const hosts = (data ?? []).filter((h) => h.host.includes(filter.toLowerCase()));
  return (
    <>
      <Section title={t('cookies.clear')}>
        <Card>
          {(['cookies', 'cache', 'storage'] as const).map((key) => (
            <label className="list-row" key={key} style={{ cursor: 'pointer' }}>
              <input type="checkbox" className="checkbox" checked={what[key]} onChange={(e) => setWhat({ ...what, [key]: e.target.checked })} />
              {t(`cookies.${key}`)}
            </label>
          ))}
          <div className="list-row">
            <button
              className="btn danger"
              disabled={!what.cookies && !what.cache && !what.storage}
              onClick={() =>
                void call('siteData.clear', what).then(() => {
                  setDone(true);
                  reload();
                })
              }
            >
              {t('cookies.clearNow')}
            </button>
            {done && <span className="badge ok">{t('common.done')}</span>}
            <span className="grow" />
            <a onClick={() => void call('page.navigate', internalUrl('history'))}>{t('cookies.historyLink')}</a>
          </div>
        </Card>
      </Section>
      <Section title={t('cookies.perSite', { count: data?.length ?? 0 })}>
        <input className="input" placeholder={t('common.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Card>
          {hosts.slice(0, 300).map((h) => (
            <div className="list-row" key={h.host}>
              <span className="grow ellipsis selectable">{h.host}</span>
              <span className="muted num">{h.cookies} Cookies</span>
              <button className="icon-btn small" title={t('common.delete')} onClick={() => void call('siteData.clearHost', h.host).then(reload)}>
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))}
          {hosts.length === 0 && <div className="list-row muted">{t('cookies.none')}</div>}
        </Card>
      </Section>
    </>
  );
}
