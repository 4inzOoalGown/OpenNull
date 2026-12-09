import { useEffect, useState } from 'react';
import type { InterstitialInfo } from '@browser/shared';
import { call } from '../api.js';
import { Icon } from '../icons.js';
import { useT } from '../i18n.js';

/** Warning and error pages. They are rendered by the browser itself and cannot be imitated by web content. */
export function InterstitialPage() {
  const t = useT();
  const [info, setInfo] = useState<InterstitialInfo | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    void call('interstitial.info', null).then(setInfo);
  }, []);
  if (!info) return null;
  const danger = info.kind === 'dangerous' || info.kind === 'certificate' || info.kind === 'lookalike';
  const needsConfirm = info.kind === 'dangerous' || info.kind === 'lookalike';
  return (
    <div className={`interstitial${danger ? ' danger' : ''}`}>
      <div className="box" role="alert">
        <div className="icon"><Icon name={info.kind === 'onion-only' || info.kind === 'onion-offline' ? 'onion' : info.kind === 'network' || info.kind === 'crash' ? 'info' : 'warning'} size={28} /></div>
        <h1>{t(`inter.${info.kind}.title`)}</h1>
        <p>{t(`inter.${info.kind}.text`, { host: info.host, detail: info.detail })}</p>
        <p className="muted small selectable url">{info.url}</p>
        {info.detail && info.kind !== 'lookalike' && <p className="faint small selectable mono">{info.detail}</p>}
        {needsConfirm && info.canProceed && (
          <label className="row small">
            <input type="checkbox" className="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            {t('inter.confirmRisk')}
          </label>
        )}
        <div className="row">
          <button className="btn primary" autoFocus onClick={() => void call('interstitial.back', null)}>{t('inter.back')}</button>
          {info.canProceed && (
            <button className={`btn${danger ? ' danger' : ''}`} disabled={needsConfirm && !confirm} onClick={() => void call('interstitial.proceed', null)}>
              {t(`inter.${info.kind}.proceed`)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
