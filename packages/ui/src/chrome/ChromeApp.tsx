import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BOOKMARK_BAR_ID, internalUrl, type BookmarkNode, type DownloadEntry, type AuthRequest, type PermissionRequest, type Suggestion, type TabGroup, type WindowState } from '@browser/shared';
import { call, useEvent, useOnionStatus, useSettings } from '../api.js';
import { Icon } from '../icons.js';
import { LanguageProvider, useT } from '../i18n.js';
import { useAppearance } from '../theme.js';
import { AddressBar } from './AddressBar.js';
import { DownloadsPopup, GroupPopup, ShieldPopup } from './Popups.js';
import { TabStrip } from './TabStrip.js';
import './chrome.css';

type Overlay = null | { kind: 'shield' } | { kind: 'downloads' } | { kind: 'group'; group: TabGroup; left: number };

function FindBar({ tabId, onClose }: { tabId: number; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ matches: number; activeMatch: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEvent('find-result', (r) => r.tabId === tabId && setResult(r));
  useEvent('ui-command', (command) => command === 'open-find' && (inputRef.current?.focus(), inputRef.current?.select()));
  useEffect(() => () => void call('tabs.stopFind', tabId), [tabId]);
  const find = (value: string, forward: boolean, findNext: boolean) => {
    if (value === '') setResult(null);
    void call('tabs.find', { tabId, text: value, forward, findNext });
  };
  return (
    <div className="bar find" role="search">
      <Icon name="search" size={14} />
      <input
        ref={inputRef}
        className="input"
        autoFocus
        aria-label={t('find.placeholder')}
        placeholder={t('find.placeholder')}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          find(e.target.value, true, false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') find(text, !e.shiftKey, true);
          if (e.key === 'Escape') onClose();
        }}
      />
      <span className="muted num" aria-live="polite">{text === '' || !result ? '' : result.matches === 0 ? t('find.none') : t('find.count', { active: result.activeMatch, total: result.matches })}</span>
      <button className="icon-btn small" title={t('find.prev')} onClick={() => find(text, false, true)}><Icon name="back" size={13} /></button>
      <button className="icon-btn small" title={t('find.next')} onClick={() => find(text, true, true)}><Icon name="forward" size={13} /></button>
      <span className="grow" />
      <button className="icon-btn small" title={t('find.close')} onClick={onClose}><Icon name="close" size={12} /></button>
    </div>
  );
}

function PermissionBar({ request }: { request: PermissionRequest }) {
  const t = useT();
  const respond = (response: Parameters<typeof call<'permissions.respond'>>[1]['response']) => void call('permissions.respond', { requestId: request.requestId, response });
  return (
    <div className="bar permission" role="alertdialog">
      <Icon name="info" size={14} />
      <span className="grow selectable">{t('perm.ask', { origin: request.origin, permissions: request.permissions.map((p) => t(`perm.${p}`)).join(', ') })}</span>
      <button className="btn small" onClick={() => respond('allow-once')}>{t('perm.allowOnce')}</button>
      <button className="btn small" onClick={() => respond('allow-always')}>{t('perm.allowAlways')}</button>
      <button className="btn small" onClick={() => respond('block-once')}>{t('perm.block')}</button>
      <button className="btn small" onClick={() => respond('block-always')}>{t('perm.blockAlways')}</button>
    </div>
  );
}

/** HTTP authentication prompt. Drawn by the trusted toolbar; the page cannot imitate or read it. */
function AuthBar({ request }: { request: AuthRequest }) {
  const t = useT();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const respond = (credentials: { username: string; password: string } | null) => void call('auth.respond', { requestId: request.requestId, credentials });
  return (
    <form
      className="bar permission auth"
      role="alertdialog"
      aria-label={t(request.isProxy ? 'auth.titleProxy' : 'auth.title', { host: request.host })}
      onSubmit={(e) => {
        e.preventDefault();
        respond({ username, password });
      }}
      onKeyDown={(e) => e.key === 'Escape' && respond(null)}
    >
      <Icon name="info" size={14} />
      <span className="grow selectable">
        <strong>{t(request.isProxy ? 'auth.titleProxy' : 'auth.title', { host: request.host })}</strong>
        {request.realm ? <span className="muted"> {t('auth.realm', { realm: request.realm })}</span> : null}
        {!request.encrypted ? <span className="warn"> {t('auth.insecure')}</span> : null}
        {request.retry ? <span className="warn"> {t('auth.retry')}</span> : null}
      </span>
      <input autoFocus className="input small" aria-label={t('auth.username')} placeholder={t('auth.username')} value={username} maxLength={256} autoComplete="off" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
      <input className="input small" type="password" aria-label={t('auth.password')} placeholder={t('auth.password')} value={password} maxLength={1024} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
      <button className="btn small primary" type="submit">{t('auth.signIn')}</button>
      <button className="btn small" type="button" onClick={() => respond(null)}>{t('auth.cancel')}</button>
    </form>
  );
}

function BookmarksBar({ bookmarks }: { bookmarks: BookmarkNode[] }) {
  const t = useT();
  const items = bookmarks.filter((b) => b.parentId === BOOKMARK_BAR_ID).sort((a, b) => a.position - b.position);
  return (
    <div className="bar" role="toolbar" aria-label="Bookmarks">
      {items.length === 0 && <span className="faint">{t('bookmarks.barEmpty')}</span>}
      {items.slice(0, 30).map((item) => (
        <button
          key={item.id}
          className="bm-item"
          title={item.url ?? item.title}
          onClick={() => (item.type === 'url' && item.url ? void call('tabs.create', { url: item.url }) : void call('ui.bookmarkMenu', item.id))}
          onAuxClick={(e) => e.button === 1 && item.url && void call('tabs.create', { url: item.url, background: true })}
          onContextMenu={(e) => {
            e.preventDefault();
            void call('ui.bookmarkMenu', item.id);
          }}
        >
          <Icon name={item.type === 'folder' ? 'folder' : 'globe'} size={13} />
          <span className="ellipsis">{item.title}</span>
        </button>
      ))}
    </div>
  );
}

function Chrome() {
  const t = useT();
  const [state, setState] = useState<WindowState | null>(null);
  const [settings] = useSettings();
  const [downloads, setDownloads] = useState<DownloadEntry[]>([]);
  const [requests, setRequests] = useState<PermissionRequest[]>([]);
  const [authRequests, setAuthRequests] = useState<AuthRequest[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkNode[]>([]);
  const [bookmarkId, setBookmarkId] = useState<number | null>(null);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [findOpen, setFindOpen] = useState(false);
  const barsRef = useRef<HTMLDivElement>(null);

  const loadBookmarks = useCallback(() => void call('bookmarks.list', null).then(setBookmarks), []);
  useEffect(() => {
    void call('window.getState', null).then(setState);
    void call('downloads.list', null).then(setDownloads);
    loadBookmarks();
  }, [loadBookmarks]);
  useEvent('window-state', setState);
  useEvent('downloads-changed', setDownloads);
  useEvent('permission-request', setRequests);
  useEvent('auth-request', setAuthRequests);
  useEvent('bookmarks-changed', loadBookmarks);

  const tab = state?.tabs.find((x) => x.id === state.activeTabId) ?? null;
  const tabUrl = tab?.url ?? '';
  useEffect(() => {
    if (!tabUrl) return setBookmarkId(null);
    void call('bookmarks.findByUrl', tabUrl).then((node) => setBookmarkId(node?.id ?? null));
  }, [tabUrl, bookmarks]);

  const toggleBookmark = useCallback(() => {
    if (!tab) return;
    if (bookmarkId !== null) void call('bookmarks.remove', bookmarkId);
    else void call('bookmarks.add', { parentId: BOOKMARK_BAR_ID, type: 'url', title: tab.title || tab.url, url: tab.url });
  }, [tab, bookmarkId]);

  useEvent('ui-command', (command) => {
    if (command === 'open-find') setFindOpen(true);
    else if (command === 'close-overlays') setOverlay(null);
    else if (command === 'bookmark-current') toggleBookmark();
  });

  // Close the find bar when switching tabs; it belongs to one page.
  const activeId = tab?.id ?? null;
  useEffect(() => setFindOpen(false), [activeId]);

  // Tell the main process how tall the toolbar area is, and whether a dropdown needs the whole window.
  const overlayOpen = overlay !== null || suggestions.length > 0;
  useLayoutEffect(() => {
    const element = barsRef.current;
    if (!element) return;
    const report = () => void call('window.setLayout', { chromeHeight: element.offsetHeight, overlay: overlayOpen });
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [overlayOpen, state === null]);

  useEffect(() => {
    document.documentElement.dataset.private = String(state?.private ?? false);
    document.documentElement.dataset.onion = String(state?.onion ?? false);
  }, [state?.private, state?.onion]);

  if (!state) return null;
  const request = requests.find((r) => r.tabId === tab?.id);
  const authRequest = authRequests.find((r) => r.tabId === tab?.id);
  const blockedTotal = tab ? tab.blocked.ads + tab.blocked.trackers + tab.blocked.popups + tab.blocked.dangerous : 0;
  const activeDownloads = downloads.filter((d) => d.status === 'progressing' || d.status === 'paused' || d.status === 'awaiting-confirmation');
  const progress = (() => {
    const known = activeDownloads.filter((d) => d.totalBytes > 0);
    const total = known.reduce((sum, d) => sum + d.totalBytes, 0);
    return total > 0 ? known.reduce((sum, d) => sum + d.receivedBytes, 0) / total : null;
  })();
  const isWeb = /^https?:/.test(tabUrl);
  const command = (name: Parameters<typeof call<'tabs.command'>>[1]['command']) => tab && void call('tabs.command', { tabId: tab.id, command: name });
  const toggleOverlay = (kind: 'shield' | 'downloads') => {
    setSuggestions([]);
    setOverlay((current) => (current?.kind === kind ? null : { kind }));
  };

  return (
    <div className="chrome-root" onKeyDown={(e) => e.key === 'Escape' && overlay && setOverlay(null)}>
      <div className="bars" ref={barsRef}>
        <TabStrip state={state} onEditGroup={(group, left) => setOverlay({ kind: 'group', group, left })} />
        <div className="toolbar" role="toolbar">
          <button className="icon-btn" title={`${t('nav.back')} (Alt+←)`} aria-label={t('nav.back')} disabled={!tab?.canGoBack} onClick={() => command('back')}><Icon name="back" /></button>
          <button className="icon-btn" title={`${t('nav.forward')} (Alt+→)`} aria-label={t('nav.forward')} disabled={!tab?.canGoForward} onClick={() => command('forward')}><Icon name="forward" /></button>
          {tab?.loading ? (
            <button className="icon-btn" title={t('nav.stop')} aria-label={t('nav.stop')} onClick={() => command('stop')}><Icon name="stop" /></button>
          ) : (
            <button className="icon-btn" title={`${t('nav.reload')} (Ctrl+R)`} aria-label={t('nav.reload')} disabled={!tab} onClick={() => command('reload')}><Icon name="reload" /></button>
          )}
          {settings?.startup.homepage ? <button className="icon-btn" title={t('nav.home')} aria-label={t('nav.home')} onClick={() => command('home')}><Icon name="home" /></button> : null}
          <AddressBar tab={tab} bookmarked={bookmarkId !== null} onToggleBookmark={toggleBookmark} suggestions={suggestions} setSuggestions={setSuggestions} />
          <button
            className={`icon-btn shield-btn ${settings?.adblock.enabled === false ? 'off' : 'on'}`}
            title={t('shield.button')}
            aria-label={t('shield.button')}
            aria-expanded={overlay?.kind === 'shield'}
            disabled={!tab}
            onClick={() => toggleOverlay('shield')}
          >
            <Icon name={settings?.adblock.enabled === false ? 'shieldOff' : 'shieldCheck'} />
            {isWeb && blockedTotal > 0 && <span className="count">{blockedTotal > 999 ? '999+' : blockedTotal}</span>}
          </button>
          {downloads.length > 0 && (
            <button className="icon-btn dl-btn" title={t('nav.downloads')} aria-label={t('nav.downloads')} aria-expanded={overlay?.kind === 'downloads'} onClick={() => toggleOverlay('downloads')}>
              <Icon name="download" />
              {activeDownloads.length > 0 && <span className="ring"><div style={{ width: `${Math.round((progress ?? 0.5) * 100)}%` }} /></span>}
            </button>
          )}
          <button className="icon-btn" title={t('nav.menu')} aria-label={t('nav.menu')} onClick={() => void call('ui.appMenu', null)}><Icon name="menu" /></button>
        </div>
        {settings?.appearance.showBookmarksBar && <BookmarksBar bookmarks={bookmarks} />}
        {state.onion && <OnionBar />}
        {findOpen && tab && <FindBar tabId={tab.id} onClose={() => setFindOpen(false)} />}
        {authRequest && <AuthBar key={authRequest.requestId} request={authRequest} />}
        {request && <PermissionBar request={request} />}
      </div>
      {overlayOpen && (
        <div
          className="backdrop"
          onMouseDown={() => {
            setOverlay(null);
            setSuggestions([]);
          }}
        />
      )}
      {overlay?.kind === 'shield' && tab && <ShieldPopup tab={tab} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'downloads' && <DownloadsPopup downloads={downloads} onClose={() => setOverlay(null)} />}
      {overlay?.kind === 'group' && <GroupPopup group={state.groups.find((g) => g.id === overlay.group.id) ?? overlay.group} left={overlay.left} onClose={() => setOverlay(null)} />}
    </div>
  );
}

export function ChromeApp() {
  const [settings] = useSettings();
  useAppearance(settings, 'toolbar');
  return (
    <LanguageProvider settings={settings}>
      <Chrome />
    </LanguageProvider>
  );
}

/** Onion windows: as long as Tor is not connected, nothing is loaded – and the window says so. */
function OnionBar() {
  const t = useT();
  const status = useOnionStatus();
  if (!status || status.phase === 'connected') return null;
  const busy = status.phase === 'starting' || status.phase === 'stopping';
  return (
    <div className={`bar onion-bar ${status.phase}`} role="status">
      <Icon name="onion" size={14} />
      <span className="grow">
        {status.phase === 'starting'
          ? t('onion.bar.starting', { n: status.progress, step: status.summary || '…' })
          : status.phase === 'failed'
            ? t('onion.bar.failed', { error: t(`onion.error.${status.error?.split(':')[0] ?? 'unknown'}`) })
            : t(`onion.bar.${status.phase}`)}
      </span>
      {!busy && status.available && (
        <button className="btn small" onClick={() => void call('onion.connect', null)}>
          {t('onion.connect')}
        </button>
      )}
      <button className="btn small" onClick={() => void call('tabs.create', { url: internalUrl('onion') })}>
        {t('onion.details')}
      </button>
    </div>
  );
}
