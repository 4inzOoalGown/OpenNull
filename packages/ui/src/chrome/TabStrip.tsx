import { useState, type DragEvent } from 'react';
import { internalUrl, proxyServerLabel, type TabGroup, type TabState, type WindowState } from '@browser/shared';
import { call, useOnionStatus, useSettings } from '../api.js';
import { Icon } from '../icons.js';
import { useT } from '../i18n.js';

export function TabStrip({ state, onEditGroup }: { state: WindowState; onEditGroup: (group: TabGroup, left: number) => void }) {
  const t = useT();
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const groups = new Map(state.groups.map((g) => [g.id, g]));

  const onDragOver = (event: DragEvent, index: number) => {
    if (dragId === null) return;
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setDropIndex(event.clientX > rect.left + rect.width / 2 ? index + 1 : index);
  };
  const onDrop = () => {
    if (dragId !== null && dropIndex !== null) {
      const from = state.tabs.findIndex((x) => x.id === dragId);
      // The tab is removed first, so targets to its right shift by one.
      void call('tabs.move', { tabId: dragId, index: dropIndex > from ? dropIndex - 1 : dropIndex });
    }
    setDragId(null);
    setDropIndex(null);
  };

  const renderTab = (tab: TabState, index: number) => {
    const group = tab.groupId ? groups.get(tab.groupId) : undefined;
    const active = tab.id === state.activeTabId;
    const title = tab.title || tab.url || t('tab.untitled');
    const classes = ['tab', active && 'active', tab.pinned && 'pinned', tab.discarded && 'discarded', dropIndex === index && dragId !== null && 'drop-before'].filter(Boolean).join(' ');
    const firstOfGroup = group && state.tabs[index - 1]?.groupId !== group.id;
    return [
      firstOfGroup ? (
        <button
          key={`g-${group.id}`}
          className="group-chip ellipsis"
          style={{ ['--group-color' as string]: `var(--g-${group.color})` }}
          onClick={(e) => onEditGroup(group, (e.currentTarget as HTMLElement).getBoundingClientRect().left)}
        >
          {group.name}
        </button>
      ) : null,
      <div
        key={tab.id}
        role="tab"
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        className={classes}
        data-group={group ? group.id : undefined}
        style={group ? { ['--group-color' as string]: `var(--g-${group.color})` } : undefined}
        title={tab.discarded ? `${title} (${t('tab.sleeping')})` : title}
        draggable
        onDragStart={(e) => {
          setDragId(tab.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => onDragOver(e, index)}
        onDrop={onDrop}
        onDragEnd={() => {
          setDragId(null);
          setDropIndex(null);
        }}
        onMouseDown={(e) => {
          if (e.button === 0) void call('tabs.activate', tab.id);
        }}
        onAuxClick={(e) => {
          if (e.button === 1) void call('tabs.close', tab.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          void call('ui.tabMenu', tab.id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') void call('tabs.activate', tab.id);
        }}
      >
        <span className="tab-icon">
          {tab.loading ? <span className="spinner" /> : tab.favicon ? <img src={tab.favicon} alt="" draggable={false} /> : <Icon name={tab.internal ? 'settings' : tab.crashed ? 'warning' : 'globe'} size={14} />}
        </span>
        {!tab.pinned && <span className="tab-title ellipsis">{tab.loading && !tab.title ? t('tab.loading') : title}</span>}
        {!tab.pinned && (tab.audible || tab.muted) && (
          <button
            className="icon-btn small always"
            title={tab.muted ? t('tab.muted') : t('tab.audible')}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => void call('tabs.command', { tabId: tab.id, command: tab.muted ? 'unmute' : 'mute' })}
          >
            <Icon name={tab.muted ? 'mute' : 'volume'} size={13} />
          </button>
        )}
        {!tab.pinned && (
          <button className="icon-btn small" aria-label={t('tab.close')} title={t('tab.close')} onMouseDown={(e) => e.stopPropagation()} onClick={() => void call('tabs.close', tab.id)}>
            <Icon name="close" size={12} />
          </button>
        )}
      </div>,
    ];
  };

  return (
    <div className={`tabstrip${state.platform === 'darwin' ? ' mac' : ''}`} role="tablist" onDoubleClick={(e) => e.target === e.currentTarget && void call('window.control', 'maximize')}>
      {state.onion && <OnionChip />}
      {state.private && !state.onion && (
        <span className="private-chip">
          <Icon name="eyeOff" size={13} />
          {t('tab.private')}
        </span>
      )}
      {!state.onion && <ProxyChip />}
      {state.tabs.map(renderTab)}
      <button className="icon-btn newtab-btn" aria-label={t('tab.new')} title={`${t('tab.new')} (Ctrl+T)`} onClick={() => void call('tabs.create', {})}>
        <Icon name="plus" />
      </button>
    </div>
  );
}

/** Normal and private windows while the user's proxy is on: a reminder, and a click opens its settings. */
function ProxyChip() {
  const t = useT();
  const [settings] = useSettings();
  if (!settings?.proxy.enabled) return null;
  return (
    <button className="private-chip proxy-chip" title={t('proxy.chip.title', { server: proxyServerLabel(settings.proxy) })} onClick={() => void call('tabs.create', { url: internalUrl('settings', { section: 'proxy' }) })}>
      <Icon name="globe" size={13} />
      {t('proxy.chip')}
    </button>
  );
}

/** Onion windows: what Tor reports, at a glance; a click opens the Onion panel. */
function OnionChip() {
  const t = useT();
  const status = useOnionStatus();
  const [settings] = useSettings();
  const phase = status?.phase ?? 'off';
  const label = phase === 'connected' ? t('onion.chip.connected') : phase === 'starting' ? t('onion.chip.starting', { n: status?.progress ?? 0 }) : t(`onion.chip.${phase}`);
  const strict = settings?.onion.strict === true;
  return (
    <button className={`private-chip onion-chip ${phase}`} title={strict ? `${t('onion.chip.title')} · ${t('onion.chip.strictTitle')}` : t('onion.chip.title')} onClick={() => void call('tabs.create', { url: internalUrl('onion') })}>
      <Icon name="onion" size={13} />
      {label}
      {strict && <span className="onion-chip-strict">{t('onion.chip.strict')}</span>}
    </button>
  );
}
