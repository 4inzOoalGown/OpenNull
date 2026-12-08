import { useEffect, useState } from 'react';
import { internalUrl, type AdblockStatus, type FilterLogEntry, type StatsSnapshot } from '@browser/shared';
import { call, useEvent, useSettings } from '../api.js';
import { Card, Section, Setting, ToggleSetting } from '../components.js';
import { formatDateTime, formatNumber, useLanguage, useT } from '../i18n.js';
import { LevelSelector } from './SettingsProtection.js';
import { YouTubeModuleSection } from './YouTubeModule.js';

const COUNT_KEYS = ['ads', 'trackers', 'popups', 'dangerous', 'httpsUpgrades', 'paramsStripped'] as const;

/** Central page for everything related to ad blocking and privacy. All numbers are real, counted events. */
export function ProtectionPage() {
  const t = useT();
  const lang = useLanguage();
  const [settings, patch] = useSettings();
  const [stats, setStats] = useState<StatsSnapshot | null>(null);
  const [status, setStatus] = useState<AdblockStatus | null>(null);
  const [log, setLog] = useState<FilterLogEntry[]>([]);
  const [logFilter, setLogFilter] = useState('');
  const loadStats = () => void call('stats.get', null).then(setStats);
  const loadLog = () => void call('adblock.log', null).then(setLog);
  useEffect(() => {
    document.title = t('menu.protection');
    loadStats();
    loadLog();
    void call('adblock.status', null).then(setStatus);
    const timer = setInterval(() => {
      loadStats();
      loadLog();
    }, 3000);
    return () => clearInterval(timer);
  }, []);
  useEvent('adblock-status', setStatus);
  if (!settings || !stats || !status) return null;
  const settingsLink = (section: string) => () => void call('page.navigate', internalUrl('settings', { section }));
  const enabledLists = status.lists.filter((l) => l.enabled);
  const shownLog = logFilter ? log.filter((e) => e.url.includes(logFilter) || e.pageHost.includes(logFilter) || e.filter.includes(logFilter)) : log;

  return (
    <div className="page wide">
      <div className="page-header">
        <h1>{t('menu.protection')}</h1>
        <span className={`badge ${status.ready && settings.adblock.enabled ? 'ok' : 'warn'}`}>
          {!settings.adblock.enabled ? t('prot.off') : status.ready ? t('prot.active') : t('prot.loading')}
        </span>
      </div>

      <Section title={t('prot.totals')} hint={t('prot.totals.desc', { date: formatDateTime(stats.since, lang) })}>
        <div className="stat-grid">
          {COUNT_KEYS.map((key) => (
            <div className="stat" key={key}>
              <div className="n">{formatNumber(stats.totals[key], lang)}</div>
              <div className="muted small">{t(`prot.count.${key}`)}</div>
            </div>
          ))}
        </div>
        <div className="row">
          <span className="muted small grow">{t('prot.dataSaved')}</span>
          <button className="btn small" onClick={() => void call('stats.reset', null).then(loadStats)}>
            {t('prot.resetStats')}
          </button>
        </div>
      </Section>

      <Section title={t('prot.global')}>
        <Card>
          <ToggleSetting label={t('set.adblock')} desc={t('set.adblock.desc')} checked={settings.adblock.enabled} onChange={(enabled) => patch({ adblock: { enabled } })} />
          <ToggleSetting label={t('shield.popupBlock')} desc={t('set.popups.desc')} checked={settings.popups.enabled} onChange={(enabled) => patch({ popups: { enabled } })} />
          <ToggleSetting
            label={t('set.stripParams')}
            desc={t('set.stripParams.desc')}
            checked={settings.privacy.stripTrackingParams}
            onChange={(stripTrackingParams) => patch({ privacy: { stripTrackingParams } })}
          />
          <ToggleSetting label={t('set.sponsorblock')} desc={t('set.sponsorblock.privacy')} checked={settings.sponsorblock.enabled} onChange={(enabled) => patch({ sponsorblock: { enabled } })} />
        </Card>
      </Section>

      <Section title={t('shield.level')} hint={t('prot.level.desc')}>
        <LevelSelector s={settings} t={t} />
      </Section>

      <Section title={t('prot.engine')}>
        <Card>
          <Setting label={`${status.engineName} ${status.engineVersion}`} desc={t('prot.engine.rules', { network: formatNumber(status.networkFilters, lang), cosmetic: formatNumber(status.cosmeticFilters, lang) })}>
            <button className="btn" disabled={status.updating} onClick={() => void call('adblock.update', null)}>
              {status.updating ? t('lists.updating') : t('lists.updateNow')}
            </button>
          </Setting>
          <Setting
            label={t('prot.lists', { count: enabledLists.length })}
            desc={
              <>
                {t('lists.lastUpdate')}: {formatDateTime(status.lastUpdate, lang)}
                {status.compileMs !== null ? ` · ${t('prot.compile', { ms: status.compileMs })}` : ''}
                {status.loadMs !== null ? ` · ${t('prot.load', { ms: status.loadMs })}` : ''}
                {status.lastError ? <span style={{ color: 'var(--c-danger)' }}> · {status.lastError}</span> : null}
              </>
            }
          >
            <button className="btn" onClick={settingsLink('lists')}>
              {t('prot.manageLists')}
            </button>
          </Setting>
          <Setting label={t('set.customRules')} desc={status.customRuleErrors.length ? t('prot.ruleErrors', { count: status.customRuleErrors.length }) : undefined}>
            <button className="btn" onClick={settingsLink('adblock')}>
              {t('common.edit')}
            </button>
          </Setting>
          <Setting label={t('sec.exceptions')}>
            <button className="btn" onClick={settingsLink('exceptions')}>
              {t('common.edit')}
            </button>
          </Setting>
          <Setting
            label={t(`prot.source.${status.source}`, { date: formatDateTime(status.baselineDate, lang) })}
            desc={status.scriptlets ? t('prot.scriptlets', { tag: status.scriptlets.uboTag, count: status.scriptlets.count, hash: status.scriptlets.sha256.slice(0, 12) }) : <span style={{ color: 'var(--c-danger)' }}>{t('prot.scriptlets.off')}</span>}
          />
          {status.baselineDate !== null && (
            <Setting label={t('prot.resetBaseline')} desc={t('prot.resetBaseline.desc')}>
              <button className="btn" disabled={status.updating} onClick={() => void call('adblock.resetToBaseline', null)}>
                {t('prot.resetBaseline')}
              </button>
            </Setting>
          )}
        </Card>
      </Section>

      <YouTubeModuleSection settings={settings} patch={patch} />

      <Section title={t('prot.sites')} hint={t('prot.sites.desc')}>
        <Card>
          <table className="data">
            <thead>
              <tr>
                <th>{t('prot.site')}</th>
                <th className="r">{t('shield.ads')}</th>
                <th className="r">{t('shield.trackers')}</th>
                <th className="r">{t('shield.popups')}</th>
                <th className="r">{t('shield.dangerous')}</th>
              </tr>
            </thead>
            <tbody>
              {stats.topSites.map((site) => (
                <tr key={site.host}>
                  <td className="selectable">{site.host}</td>
                  <td className="r num">{formatNumber(site.counts.ads, lang)}</td>
                  <td className="r num">{formatNumber(site.counts.trackers, lang)}</td>
                  <td className="r num">{formatNumber(site.counts.popups, lang)}</td>
                  <td className="r num">{formatNumber(site.counts.dangerous, lang)}</td>
                </tr>
              ))}
              {stats.topSites.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    {t('prot.noData')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      </Section>

      <Section title={t('prot.log')} hint={t('prot.log.desc')}>
        <Card>
          <ToggleSetting label={t('set.filterLog')} desc={t('set.filterLog.desc')} checked={settings.advanced.filterLogging} onChange={(filterLogging) => patch({ advanced: { filterLogging } })} />
        </Card>
        {settings.advanced.filterLogging && (
          <>
            <div className="row">
              <input className="input grow" placeholder={t('common.filter')} value={logFilter} onChange={(e) => setLogFilter(e.target.value)} />
              <button className="btn" onClick={() => void call('adblock.clearLog', null).then(loadLog)}>
                {t('prot.clearLog')}
              </button>
            </div>
            <div className="card log">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('prot.log.time')}</th>
                    <th>{t('prot.log.action')}</th>
                    <th>{t('prot.site')}</th>
                    <th>URL</th>
                    <th>{t('prot.log.filter')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shownLog.slice(0, 300).map((entry, i) => (
                    <tr key={`${entry.time}-${i}`}>
                      <td className="num small">{new Date(entry.time).toLocaleTimeString()}</td>
                      <td>
                        <span className={`badge ${entry.action === 'exception' ? 'ok' : entry.action === 'dangerous' ? 'danger' : 'warn'}`}>{entry.action}</span>
                      </td>
                      <td className="small selectable">{entry.pageHost}</td>
                      <td className="small mono selectable" style={{ wordBreak: 'break-all' }}>
                        {entry.url.slice(0, 140)}
                      </td>
                      <td className="small mono selectable" style={{ wordBreak: 'break-all' }}>
                        {entry.filter.slice(0, 100)}
                      </td>
                    </tr>
                  ))}
                  {shownLog.length === 0 && (
                    <tr>
                      <td colSpan={5} className="muted">
                        {t('prot.noData')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Section>
    </div>
  );
}
