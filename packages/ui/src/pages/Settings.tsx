import { useEffect, useState, type ReactNode } from 'react';
import { BRANDING, internalUrl, type UpdateCheckResult } from '@browser/shared';
import { call, useQuery, useSettings } from '../api.js';
import { Card, Section, Setting, ToggleSetting } from '../components.js';
import { Icon, type IconName } from '../icons.js';
import { useT } from '../i18n.js';
import { Appearance, Downloads, General, Privacy, Proxy, Search, Security, Startup, Tabs, type SectionProps } from './SettingsBasic.js';
import { Adblock, Cookies, Exceptions, Lists, Permissions } from './SettingsProtection.js';

const SECTIONS: { id: string; icon: IconName }[] = [
  { id: 'general', icon: 'settings' },
  { id: 'appearance', icon: 'window' },
  { id: 'startup', icon: 'home' },
  { id: 'search', icon: 'search' },
  { id: 'tabs', icon: 'window' },
  { id: 'downloads', icon: 'download' },
  { id: 'privacy', icon: 'eyeOff' },
  { id: 'proxy', icon: 'globe' },
  { id: 'adblock', icon: 'shieldCheck' },
  { id: 'lists', icon: 'file' },
  { id: 'exceptions', icon: 'shieldOff' },
  { id: 'security', icon: 'lock' },
  { id: 'permissions', icon: 'check' },
  { id: 'cookies', icon: 'cookie' },
  { id: 'performance', icon: 'gauge' },
  { id: 'shortcuts', icon: 'keyboard' },
  { id: 'advanced', icon: 'settings' },
  { id: 'updates', icon: 'reload' },
  { id: 'about', icon: 'info' },
];

function Performance({ s, patch, t }: SectionProps) {
  return (
    <Card>
      <ToggleSetting
        label={t('set.hwaccel')}
        desc={t('set.hwaccel.desc')}
        checked={s.performance.hardwareAcceleration}
        onChange={(hardwareAcceleration) => patch({ performance: { hardwareAcceleration } })}
      />
      <ToggleSetting label={t('set.hibernate')} desc={t('set.hibernate.desc')} checked={s.tabs.hibernateInactive} onChange={(hibernateInactive) => patch({ tabs: { hibernateInactive } })} />
      <Setting label={t('menu.tasks')} desc={t('set.tasks.desc')}>
        <button className="btn" onClick={() => void call('page.navigate', internalUrl('tasks'))}>
          {t('common.open')}
        </button>
      </Setting>
    </Card>
  );
}

function Shortcuts({ t }: SectionProps) {
  const list = useQuery('app.shortcuts', null).data ?? [];
  const visible = list.filter((k) => !/^tab-[2-8]$/.test(k.id) && !k.id.endsWith('-alt') && k.id !== 'reload-f5');
  return (
    <Section hint={t('keys.desc')}>
      <Card>
        {visible.map((k) => (
          <div className="list-row" key={k.id}>
            <span className="grow">{t(`keys.${k.id}`)}</span>
            <code>{k.accelerator}</code>
          </div>
        ))}
      </Card>
    </Section>
  );
}

function Advanced({ s, patch, t }: SectionProps) {
  const [message, setMessage] = useState('');
  const run = (promise: Promise<unknown>) =>
    promise.then(
      (ok) => setMessage(ok ? t('common.done') : ''),
      (e: unknown) => setMessage(String(e instanceof Error ? e.message : e)),
    );
  return (
    <>
      <Card>
        <ToggleSetting label={t('set.filterLog')} desc={t('set.filterLog.desc')} checked={s.advanced.filterLogging} onChange={(filterLogging) => patch({ advanced: { filterLogging } })} />
      </Card>
      <Section title={t('data.title')} hint={t('data.desc')}>
        <Card>
          <Setting label={t('data.export')} desc={t('data.export.desc')}>
            <button className="btn" onClick={() => void run(call('data.export', null))}>
              {t('data.export')}
            </button>
          </Setting>
          <Setting label={t('data.import')} desc={t('data.import.desc')}>
            <button className="btn" onClick={() => void run(call('data.import', null))}>
              {t('data.import')}
            </button>
          </Setting>
          <Setting label={t('data.resetSettings')} desc={t('data.resetSettings.desc')}>
            <button className="btn" onClick={() => void run(call('settings.reset', null))}>
              {t('common.reset')}
            </button>
          </Setting>
          <Setting label={t('data.resetAll')} desc={t('data.resetAll.desc')}>
            <button className="btn danger" onClick={() => void call('data.resetAll', null)}>
              {t('data.resetAll')}
            </button>
          </Setting>
        </Card>
        {message && <div className="notice selectable">{message}</div>}
      </Section>
    </>
  );
}

function Updates({ t }: SectionProps) {
  const info = useQuery('app.info', null).data;
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const check = () => {
    setBusy(true);
    void call('app.checkUpdate', null).then((r) => {
      setResult(r);
      setBusy(false);
    });
  };
  let outcome: ReactNode = null;
  if (result) {
    if (!result.ok) outcome = <span style={{ color: 'var(--c-danger)' }}>{t('upd.failed')}: {result.error}</span>;
    else if (result.updateAvailable)
      outcome = (
        <span>
          {t('upd.available', { version: result.latestVersion ?? '' })} {result.releaseUrl && <a onClick={() => void call('page.openTab', result.releaseUrl!)}>{t('upd.open')}</a>}
        </span>
      );
    else outcome = <span>{result.latestVersion ? t('upd.current') : t('upd.noRelease')}</span>;
  }
  return (
    <>
      <Card>
        <Setting label={`${BRANDING.productName} ${info?.version ?? ''}`} desc={`Chromium ${info?.chromium ?? ''} · Electron ${info?.electron ?? ''}`}>
          <button className="btn" disabled={busy} onClick={check}>
            {t('upd.check')}
          </button>
        </Setting>
        {outcome && <div className="list-row selectable">{outcome}</div>}
      </Card>
      <div className="notice warn">{t('upd.note')}</div>
    </>
  );
}

export function About({ t }: Pick<SectionProps, 't'>) {
  const info = useQuery('app.info', null).data;
  if (!info) return null;
  const rows: [string, string][] = [
    [t('about.version'), info.version],
    ['Chromium', info.chromium],
    ['Electron', info.electron],
    ['Node.js', info.node],
    ['V8', info.v8],
    [t('about.platform'), `${info.platform} ${info.arch}`],
    [t('about.profile'), info.userDataPath],
  ];
  return (
    <>
      <Card>
        {rows.map(([key, value]) => (
          <div className="list-row" key={key}>
            <span style={{ width: 160 }} className="muted">
              {key}
            </span>
            <span className="grow selectable mono">{value}</span>
          </div>
        ))}
      </Card>
      <div className="notice">
        {t('about.text')} <a onClick={() => void call('page.openTab', BRANDING.repositoryUrl)}>{BRANDING.repositoryUrl}</a>
      </div>
    </>
  );
}

const RENDERERS: Record<string, (props: SectionProps) => ReactNode> = {
  general: General,
  appearance: Appearance,
  startup: Startup,
  search: Search,
  tabs: Tabs,
  downloads: Downloads,
  privacy: Privacy,
  proxy: Proxy,
  adblock: Adblock,
  lists: Lists,
  exceptions: Exceptions,
  security: Security,
  permissions: Permissions,
  cookies: Cookies,
  performance: Performance,
  shortcuts: Shortcuts,
  advanced: Advanced,
  updates: Updates,
  about: About,
};

export function SettingsPage({ initialSection }: { initialSection?: string }) {
  const t = useT();
  const [settings, patch] = useSettings();
  const [active, setActive] = useState(initialSection && Object.hasOwn(RENDERERS, initialSection) ? initialSection : 'general');
  useEffect(() => {
    document.title = t('menu.settings');
  });
  if (!settings) return null;
  const Render = RENDERERS[active]!;
  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label={t('menu.settings')}>
        <h1>{t('menu.settings')}</h1>
        {SECTIONS.map((section) => (
          <button key={section.id} className={`nav-item${active === section.id ? ' active' : ''}`} aria-current={active === section.id} onClick={() => setActive(section.id)}>
            <Icon name={section.icon} size={15} />
            <span className="ellipsis">{t(`sec.${section.id}`)}</span>
          </button>
        ))}
      </nav>
      <main className="settings-content">
        <h1>{t(`sec.${active}`)}</h1>
        <Render s={settings} patch={patch} t={t} />
      </main>
    </div>
  );
}
