import { useEffect, useState } from 'react';
import type { OnionCheckResult } from '@browser/shared';
import { call, useOnionStatus, useSettings } from '../api.js';
import { Card, Section, Setting, ToggleSetting } from '../components.js';
import { Icon } from '../icons.js';
import { formatDateTime, useLanguage, useT } from '../i18n.js';

/**
 * OpenNull Onion panel. It shows only what Tor itself reports and what the explicit check returned;
 * nothing here claims anonymity.
 */
export function OnionPage() {
  const t = useT();
  const lang = useLanguage();
  const status = useOnionStatus();
  const [settings, patch] = useSettings();
  const [check, setCheck] = useState<OnionCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [confirmIdentity, setConfirmIdentity] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    document.title = 'OpenNull Onion';
  }, []);
  if (!status || !settings) return null;
  const run = (promise: Promise<unknown>) => {
    setError(null);
    promise.catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const connected = status.phase === 'connected';
  const busy = status.phase === 'starting' || status.phase === 'stopping';
  const runCheck = () => {
    setChecking(true);
    void call('onion.check', null)
      .then(setCheck)
      .finally(() => setChecking(false));
  };

  return (
    <div className="page onion-page">
      <div className="page-header">
        <Icon name="onion" size={22} />
        <h1>OpenNull Onion</h1>
        <span className={`badge ${connected ? 'ok' : status.phase === 'failed' ? 'warn' : ''}`} role="status">
          {status.phase === 'starting' ? t('onion.chip.starting', { n: status.progress }) : t(`onion.chip.${status.phase}`)}
        </span>
      </div>

      <div className="notice warn">
        <strong>{t('onion.notTorBrowser.title')}</strong>
        <p style={{ marginTop: 4 }}>{t('onion.notTorBrowser.text')}</p>
      </div>

      {!status.available && <div className="notice danger">{t('onion.error.tor-missing')}</div>}
      {error && <div className="notice danger selectable">{error}</div>}

      <Section title={t('onion.connection')}>
        <Card>
          <Setting
            label={t('onion.state')}
            desc={
              status.phase === 'starting'
                ? t('onion.bar.starting', { n: status.progress, step: status.summary || '…' })
                : status.phase === 'failed'
                  ? t('onion.bar.failed', { error: t(`onion.error.${status.error?.split(':')[0] ?? 'unknown'}`) })
                  : t(`onion.state.${status.phase}`)
            }
          >
            {connected || busy ? (
              <button className="btn" disabled={status.phase === 'stopping'} onClick={() => run(call('onion.disconnect', null))}>
                {t('onion.disconnect')}
              </button>
            ) : (
              <button className="btn primary" disabled={!status.available} onClick={() => run(call('onion.connect', null))}>
                {t('onion.connect')}
              </button>
            )}
          </Setting>
          {status.phase === 'starting' && (
            <div className="list-row">
              <div className="progress grow" role="progressbar" aria-valuenow={status.progress} aria-valuemin={0} aria-valuemax={100}>
                <div style={{ width: `${status.progress}%` }} />
              </div>
            </div>
          )}
          <Setting label={t('onion.window')} desc={t('onion.window.desc')}>
            <button className="btn" disabled={!status.available} onClick={() => run(call('onion.newWindow', {}))}>
              <Icon name="onion" size={14} /> {t('onion.newWindow')}
            </button>
          </Setting>
        </Card>
      </Section>

      <Section title={t('onion.identity')}>
        <Card>
          <Setting label={t('onion.newCircuit')} desc={t('onion.newCircuit.desc')}>
            <button className="btn" disabled={!connected} onClick={() => run(call('onion.newCircuit', null))}>
              {t('onion.newCircuit')}
            </button>
          </Setting>
          <Setting label={t('onion.newIdentity')} desc={t('onion.newIdentity.desc')}>
            {confirmIdentity ? (
              <>
                <button className="btn" onClick={() => setConfirmIdentity(false)}>{t('onion.cancel')}</button>
                <button
                  className="btn danger"
                  onClick={() => {
                    setConfirmIdentity(false);
                    run(call('onion.newIdentity', null));
                  }}
                >
                  {t('onion.newIdentity.confirm', { n: status.windows })}
                </button>
              </>
            ) : (
              <button className="btn" onClick={() => setConfirmIdentity(true)}>{t('onion.newIdentity')}</button>
            )}
          </Setting>
          {status.lastNewnym && <div className="list-row muted small">{t('onion.lastNewnym', { time: formatDateTime(status.lastNewnym, lang) })}</div>}
        </Card>
      </Section>

      <Section title={t('onion.check')} hint={t('onion.check.desc')}>
        <Card>
          <Setting
            label={t('onion.check.run')}
            desc={
              check === null
                ? t('onion.check.none')
                : check.isTor === true
                  ? t('onion.check.tor', { ip: check.ip ?? '?', time: formatDateTime(check.time, lang) })
                  : check.isTor === false
                    ? t('onion.check.notTor', { ip: check.ip ?? '?' })
                    : t('onion.check.failed', { error: check.error ?? '?' })
            }
          >
            <button className="btn" disabled={!connected || checking} onClick={runCheck}>
              {checking ? t('onion.check.running') : t('onion.check.run')}
            </button>
          </Setting>
          {check?.isTor === false && <div className="list-row"><div className="notice danger grow">{t('onion.check.notTor.warning')}</div></div>}
        </Card>
      </Section>

      <Section title={t('onion.settings')}>
        <Card>
          <ToggleSetting label={t('onion.strict')} desc={t('onion.strict.desc')} checked={settings.onion.strict} onChange={(strict) => patch({ onion: { strict } })} />
          <ToggleSetting
            label={t('onion.javascript')}
            desc={settings.onion.strict ? t('onion.javascript.strict') : t('onion.javascript.desc')}
            checked={settings.onion.javascript && !settings.onion.strict}
            disabled={settings.onion.strict}
            onChange={(javascript) => patch({ onion: { javascript } })}
          />
          <ToggleSetting label={t('onion.letterboxing')} desc={t('onion.letterboxing.desc')} checked={settings.onion.letterboxing} onChange={(letterboxing) => patch({ onion: { letterboxing } })} />
        </Card>
      </Section>

      <Section title={t('onion.diagnostics')}>
        <Card>
          <div className="list-row small"><span className="grow muted">{t('onion.diag.version')}</span><span className="mono selectable">{status.torVersion ?? '–'}</span></div>
          <div className="list-row small"><span className="grow muted">{t('onion.diag.socks')}</span><span className="mono selectable">{status.socksPort ? `127.0.0.1:${status.socksPort}` : '–'}</span></div>
          <div className="list-row small"><span className="grow muted">{t('onion.diag.bootstrap')}</span><span className="mono selectable">{`${status.progress} % ${status.summary}`}</span></div>
          <div className="list-row small"><span className="grow muted">{t('onion.diag.circuits')}</span><span className="mono">{status.builtCircuits}</span></div>
          <div className="list-row small"><span className="grow muted">{t('onion.diag.windows')}</span><span className="mono">{status.windows}</span></div>
          <div className="list-row small">
            <span className="grow muted">{t('onion.diag.log')}</span>
          </div>
          <pre className="onion-log selectable mono small">{status.log.length ? status.log.join('\n') : t('onion.diag.logEmpty')}</pre>
        </Card>
      </Section>

      <Section title={t('onion.limits')}>
        <Card>
          <ul className="onion-limits small">
            {['fingerprint', 'isolation', 'updates', 'downloads', 'plugins', 'bridges'].map((key) => (
              <li key={key}>{t(`onion.limits.${key}`)}</li>
            ))}
          </ul>
        </Card>
      </Section>
    </div>
  );
}
