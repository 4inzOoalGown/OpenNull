import { useEffect, useState } from 'react';
import type { Settings, SettingsPatch, YouTubeModuleStatus, YouTubePatchStatus } from '@browser/shared';
import { call, useEvent } from '../api.js';
import { Card, Section, ToggleSetting } from '../components.js';
import { useLanguage, useT } from '../i18n.js';

const STATE_BADGE: Record<YouTubePatchStatus['state'], string> = { active: 'ok', disabled: '', suspended: 'danger', 'inactive-dependency': 'warn', incompatible: 'danger' };
const seconds = (ms: number | null) => (ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`);

/** YouTube compatibility module: every patch with its real state, individually switchable; optional local diagnostics. */
export function YouTubeModuleSection({ settings, patch }: { settings: Settings; patch: (p: SettingsPatch) => void }) {
  const t = useT();
  const lang = useLanguage();
  const [status, setStatus] = useState<YouTubeModuleStatus | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    void call('youtube.status', null).then(setStatus);
  }, [settings.youtube.module, settings.youtube.diagnostics, settings.youtube.disabledPatches.join(','), settings.adblock.enabled]);
  useEvent('youtube-status', setStatus);
  if (!status) return null;
  const disabled = new Set(settings.youtube.disabledPatches);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(disabled);
    if (on) next.delete(id);
    else next.add(id);
    patch({ youtube: { disabledPatches: [...next] } });
  };

  return (
    <Section title={t('yt.title')} hint={t('yt.hint')}>
      <Card>
        <ToggleSetting label={t('yt.module')} desc={status.adblockEnabled ? t('yt.module.desc') : t('yt.module.adblockOff')} checked={settings.youtube.module} onChange={(module) => patch({ youtube: { module } })} />
        <div className="setting">
          <div className="grow">
            <div>{t('yt.seen')}</div>
            <div className="muted small">
              {status.clientVersion ? t('yt.version', { version: status.clientVersion }) : t('yt.noPage')}
              {status.totals.pages > 0 ? ` · ${t('yt.totals', { pages: status.totals.pages, ads: status.totals.adsReachedPlayer, warnings: status.totals.enforcementMessages, errors: status.totals.playerErrors })}` : ''}
            </div>
          </div>
        </div>
      </Card>

      <Card>
        <table className="data">
          <thead>
            <tr>
              <th>{t('yt.patch')}</th>
              <th>{t('yt.kind')}</th>
              <th>{t('yt.state')}</th>
              <th className="r">{t('yt.checks')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {status.patches.map((p) => (
              <tr key={p.id}>
                <td>
                  <button className="link" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
                    {p.title[lang]}
                  </button>
                  {open === p.id && (
                    <div className="small" style={{ marginTop: 6, maxWidth: 640 }}>
                      <p>{p.description[lang]}</p>
                      <p className="muted">
                        <span className="mono">{p.id}</span> · {t('yt.affects')}: {p.affects}
                      </p>
                      <p className="muted">{t('yt.when')}: {p.conditions}</p>
                      <p className="muted">{t('yt.security')}: {p.security}</p>
                      <p className="muted">{t('yt.sideEffects')}: {p.sideEffects}</p>
                      <p className="muted">
                        {t('yt.verified', { from: p.verifiedFrom, to: p.verifiedTo })} · {t(`yt.test.${p.testStatus}`)}
                        {p.dependsOn.length ? ` · ${t('yt.needs', { ids: p.dependsOn.join(', ') })}` : ''}
                      </p>
                      {p.lastFailed.length > 0 && <p style={{ color: 'var(--c-danger)' }}>{t('yt.failed', { checks: p.lastFailed.join(', ') })}</p>}
                    </div>
                  )}
                </td>
                <td className="small">{p.preventive ? t('yt.preventive') : p.kind === 'diagnostic' ? t('yt.observing') : t('yt.reactive')}</td>
                <td>
                  <span className={`badge ${STATE_BADGE[p.state]}`}>{t(`yt.state.${p.state}`)}</span>
                  {p.state === 'active' && p.compatibility === 'unverified-version' ? <span className="muted small"> {t('yt.unverified')}</span> : null}
                </td>
                <td className="r num small">{p.passes + p.failures === 0 ? '–' : `${p.passes} / ${p.passes + p.failures}`}</td>
                <td className="r">
                  {p.state === 'suspended' ? (
                    <button className="btn small" onClick={() => void call('youtube.resetPatch', p.id)}>
                      {t('yt.retry')}
                    </button>
                  ) : (
                    <input type="checkbox" className="toggle" aria-label={p.title[lang]} checked={!disabled.has(p.id)} disabled={!settings.youtube.module} onChange={(e) => toggle(p.id, e.target.checked)} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card>
        <ToggleSetting label={t('yt.diagnostics')} desc={t('yt.diagnostics.desc')} checked={settings.youtube.diagnostics} onChange={(diagnostics) => patch({ youtube: { diagnostics } })} />
      </Card>
      {settings.youtube.diagnostics && (
        <div className="card log">
          <table className="data">
            <thead>
              <tr>
                <th>{t('yt.col.video')}</th>
                <th className="r">{t('yt.col.player')}</th>
                <th className="r">{t('yt.col.frame')}</th>
                <th className="r">{t('yt.col.buffer')}</th>
                <th className="r">{t('yt.col.ad')}</th>
                <th className="r">{t('yt.col.frames')}</th>
                <th>{t('yt.col.notes')}</th>
              </tr>
            </thead>
            <tbody>
              {status.reports.map((r, i) => (
                <tr key={i}>
                  <td className="small mono">{r.surface} {r.videoId ?? ''}</td>
                  <td className="r num small">{seconds(r.playerSeenAt)}</td>
                  <td className="r num small">{seconds(r.firstFrameAt)}</td>
                  <td className="r num small">{seconds(r.bufferingMs)}</td>
                  <td className="r num small">{r.adShownMs > 0 || r.adsSkipped > 0 ? `${seconds(r.adShownMs)} (${r.adsSkipped})` : '0'}</td>
                  <td className="r num small">{r.totalFrames > 0 ? `${r.droppedFrames} / ${r.totalFrames}` : '–'}</td>
                  <td className="small">
                    {[r.enforcementMessage ? t('yt.note.warning') : '', r.playerError ? `${t('yt.note.error')}: ${r.playerError}` : '', r.initialAdKeys.length || r.playerAdKeys.length ? `${t('yt.note.adData')}: ${[...r.initialAdKeys, ...r.playerAdKeys].join(', ')}` : '']
                      .filter(Boolean)
                      .join(' · ') || '–'}
                  </td>
                </tr>
              ))}
              {status.reports.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    {t('yt.noReports')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="row" style={{ padding: 8 }}>
            <span className="grow" />
            <button className="btn small" onClick={() => void call('youtube.clearReports', null)}>
              {t('yt.clear')}
            </button>
          </div>
        </div>
      )}
    </Section>
  );
}
