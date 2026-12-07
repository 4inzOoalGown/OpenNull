/** History, bookmarks, downloads and task manager pages. */
import { useCallback, useEffect, useState } from 'react';
import { BOOKMARK_BAR_ID, BOOKMARK_OTHER_ID, type BookmarkNode, type DownloadEntry, type HistoryEntry, type TaskSnapshot } from '@browser/shared';
import { call, useEvent, useQuery, useSettings } from '../api.js';
import { DownloadRow } from '../chrome/Popups.js';
import { Card, Section } from '../components.js';
import { Icon } from '../icons.js';
import { formatBytes, formatNumber, useLanguage, useT } from '../i18n.js';

const PAGE_SIZE = 150;

export function HistoryPage() {
  const t = useT();
  const lang = useLanguage();
  const [settings] = useSettings();
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const load = useCallback(
    (offset: number) => {
      void call('history.search', { query, limit: PAGE_SIZE, offset }).then((list) => {
        setEntries((current) => (offset === 0 ? list : [...current, ...list]));
        setHasMore(list.length === PAGE_SIZE);
      });
    },
    [query],
  );
  useEffect(() => {
    document.title = t('menu.history');
    const timer = setTimeout(() => load(0), 150);
    return () => clearTimeout(timer);
  }, [load]);
  const clear = (ms: number) => void call('history.clear', { since: ms === 0 ? 0 : Date.now() - ms }).then(() => load(0));
  const locale = lang === 'de' ? 'de-CH' : 'en-GB';
  let lastDay = '';
  return (
    <div className="page">
      <div className="page-header">
        <h1>{t('menu.history')}</h1>
      </div>
      {settings && !settings.privacy.historyEnabled && <div className="notice warn">{t('hist.disabled')}</div>}
      <div className="row wrap">
        <input className="input grow" placeholder={t('hist.search')} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        <span className="muted small">{t('hist.clear')}:</span>
        <button className="btn small" onClick={() => clear(3_600_000)}>{t('hist.hour')}</button>
        <button className="btn small" onClick={() => clear(86_400_000)}>{t('hist.day')}</button>
        <button className="btn small" onClick={() => clear(7 * 86_400_000)}>{t('hist.week')}</button>
        <button className="btn small danger" onClick={() => clear(0)}>{t('hist.all')}</button>
      </div>
      <div>
        {entries.map((entry) => {
          const day = new Date(entry.visitTime).toLocaleDateString(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
          const heading = day !== lastDay ? <div className="day-heading">{day}</div> : null;
          lastDay = day;
          return (
            <div key={entry.id}>
              {heading}
              <div className="tree-row">
                <span className="muted num small" style={{ width: 48 }}>
                  {new Date(entry.visitTime).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
                </span>
                <a className="ellipsis" style={{ maxWidth: '45%' }} onClick={() => void call('page.openTab', entry.url)}>
                  {entry.title || entry.url}
                </a>
                <span className="grow ellipsis faint small selectable">{entry.url}</span>
                <button className="icon-btn small" title={t('common.delete')} onClick={() => void call('history.remove', entry.id).then(() => setEntries((list) => list.filter((e) => e.id !== entry.id)))}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          );
        })}
        {entries.length === 0 && <p className="muted">{t('hist.empty')}</p>}
        {hasMore && (
          <button className="btn" style={{ marginTop: 12 }} onClick={() => load(entries.length)}>
            {t('common.more')}
          </button>
        )}
      </div>
    </div>
  );
}

function BookmarkTree({ nodes, parentId, reload, filter }: { nodes: BookmarkNode[]; parentId: number; reload: () => void; filter: string }) {
  const t = useT();
  const [editing, setEditing] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const children = nodes.filter((n) => n.parentId === parentId).sort((a, b) => a.position - b.position);
  const matches = (node: BookmarkNode): boolean => {
    if (!filter) return true;
    if (node.type === 'url') return `${node.title} ${node.url}`.toLowerCase().includes(filter);
    return nodes.some((n) => n.parentId === node.id && matches(n));
  };
  const folders = nodes.filter((n) => n.type === 'folder');
  return (
    <>
      {children.filter(matches).map((node, index) => (
        <div key={node.id}>
          {editing === node.id ? (
            <div className="tree-row">
              <input className="input" style={{ width: 220 }} value={title} onChange={(e) => setTitle(e.target.value)} aria-label={t('common.name')} autoFocus />
              {node.type === 'url' && <input className="input grow" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="URL" spellCheck={false} />}
              <button
                className="btn small primary"
                onClick={() => void call('bookmarks.update', node.type === 'url' ? { id: node.id, title, url } : { id: node.id, title }).then(() => (setEditing(null), reload()), () => undefined)}
              >
                {t('common.save')}
              </button>
              <button className="btn small" onClick={() => setEditing(null)}>{t('dl.cancel')}</button>
            </div>
          ) : (
            <div className="tree-row">
              {node.type === 'folder' ? (
                <button className="icon-btn small" aria-expanded={!collapsed.has(node.id)} onClick={() => setCollapsed((set) => { const next = new Set(set); if (next.has(node.id)) next.delete(node.id); else next.add(node.id); return next; })}>
                  <Icon name={collapsed.has(node.id) ? 'chevronRight' : 'chevronDown'} size={13} />
                </button>
              ) : (
                <span className="icon-btn small" style={{ cursor: 'default' }}><Icon name="globe" size={13} /></span>
              )}
              {node.type === 'folder' ? (
                <strong className="ellipsis grow">{node.title}</strong>
              ) : (
                <>
                  <a className="ellipsis" style={{ maxWidth: '45%' }} onClick={() => node.url && void call('page.openTab', node.url)}>{node.title}</a>
                  <span className="grow ellipsis faint small selectable">{node.url}</span>
                </>
              )}
              <select className="select" style={{ height: 24, maxWidth: 150 }} aria-label={t('bm.moveTo')} value={node.parentId ?? 0} onChange={(e) => void call('bookmarks.update', { id: node.id, parentId: Number(e.target.value) }).then(reload, () => undefined)}>
                {folders.filter((f) => f.id !== node.id).map((f) => (
                  <option key={f.id} value={f.id}>{f.id === BOOKMARK_BAR_ID ? t('bm.bar') : f.id === BOOKMARK_OTHER_ID ? t('bm.other') : f.title}</option>
                ))}
              </select>
              <button className="icon-btn small" title={t('bm.up')} disabled={index === 0} onClick={() => void call('bookmarks.update', { id: node.id, position: index - 1 }).then(reload)}>
                <span style={{ transform: 'rotate(90deg)', display: 'flex' }}><Icon name="back" size={12} /></span>
              </button>
              <button className="icon-btn small" title={t('common.edit')} onClick={() => (setEditing(node.id), setTitle(node.title), setUrl(node.url ?? ''))}>
                <Icon name="settings" size={13} />
              </button>
              <button className="icon-btn small" title={t('common.delete')} onClick={() => void call('bookmarks.remove', node.id).then(reload)}>
                <Icon name="trash" size={13} />
              </button>
            </div>
          )}
          {node.type === 'folder' && !collapsed.has(node.id) && (
            <div className="tree-children">
              <BookmarkTree nodes={nodes} parentId={node.id} reload={reload} filter={filter} />
            </div>
          )}
        </div>
      ))}
      {children.length === 0 && <div className="tree-row faint small">{t('bm.empty')}</div>}
    </>
  );
}

export function BookmarksPage() {
  const t = useT();
  const { data, reload } = useQuery('bookmarks.list', null);
  const [filter, setFilter] = useState('');
  const [message, setMessage] = useState('');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState(BOOKMARK_BAR_ID);
  useEvent('bookmarks-changed', reload);
  useEffect(() => {
    document.title = t('menu.bookmarks');
  });
  const nodes = data ?? [];
  const report = (promise: Promise<number | boolean>) => promise.then((result) => setMessage(typeof result === 'number' ? t('bm.imported', { count: result }) : result ? t('common.done') : ''), (e: unknown) => setMessage(String(e instanceof Error ? e.message : e)));
  const folders = nodes.filter((n) => n.type === 'folder');
  const folderName = (f: BookmarkNode) => (f.id === BOOKMARK_BAR_ID ? t('bm.bar') : f.id === BOOKMARK_OTHER_ID ? t('bm.other') : f.title);
  return (
    <div className="page">
      <div className="page-header">
        <h1>{t('menu.bookmarks')}</h1>
        <button className="btn" onClick={() => void report(call('bookmarks.importHtml', null))}>{t('bm.importHtml')}</button>
        <button className="btn" onClick={() => void report(call('bookmarks.exportHtml', null))}>{t('bm.exportHtml')}</button>
      </div>
      <div className="row wrap">
        <span className="muted small">{t('bm.importFrom')}:</span>
        {(['chrome', 'edge', 'brave'] as const).map((browser) => (
          <button key={browser} className="btn small" onClick={() => void report(call('bookmarks.importFromBrowser', browser))}>{browser[0]!.toUpperCase() + browser.slice(1)}</button>
        ))}
        {message && <span className="badge ok">{message}</span>}
      </div>
      <Card>
        <div className="list-row">
          <input className="input" style={{ width: 200 }} placeholder={t('common.name')} value={title} onChange={(e) => setTitle(e.target.value)} />
          <input className="input grow" placeholder={t('bm.urlOrEmpty')} value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
          <select className="select" value={parent} onChange={(e) => setParent(Number(e.target.value))} aria-label={t('bm.moveTo')}>
            {folders.map((f) => <option key={f.id} value={f.id}>{folderName(f)}</option>)}
          </select>
          <button
            className="btn"
            disabled={!title.trim() && !url.trim()}
            onClick={() => {
              const trimmed = url.trim();
              const full = trimmed && !/^[a-z]+:\/\//i.test(trimmed) ? `https://${trimmed}` : trimmed;
              void call('bookmarks.add', full ? { parentId: parent, type: 'url', title: title.trim() || full, url: full } : { parentId: parent, type: 'folder', title: title.trim() }).then(() => (setTitle(''), setUrl(''), reload()), (e: unknown) => setMessage(String(e instanceof Error ? e.message : e)));
            }}
          >
            {url.trim() ? t('bm.addBookmark') : t('bm.addFolder')}
          </button>
        </div>
      </Card>
      <input className="input" placeholder={t('common.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      <Section title={t('bm.bar')}>
        <BookmarkTree nodes={nodes} parentId={BOOKMARK_BAR_ID} reload={reload} filter={filter.toLowerCase()} />
      </Section>
      <Section title={t('bm.other')}>
        <BookmarkTree nodes={nodes} parentId={BOOKMARK_OTHER_ID} reload={reload} filter={filter.toLowerCase()} />
      </Section>
    </div>
  );
}

export function DownloadsPage() {
  const t = useT();
  const [list, setList] = useState<DownloadEntry[]>([]);
  useEffect(() => {
    document.title = t('menu.downloads');
    void call('downloads.list', null).then(setList);
  }, []);
  useEvent('downloads-changed', setList);
  return (
    <div className="page">
      <div className="page-header">
        <h1>{t('menu.downloads')}</h1>
        <button className="btn" onClick={() => void call('downloads.clear', null)}>{t('dlp.clear')}</button>
      </div>
      <div className="notice">{t('dlp.note')}</div>
      <Card>
        {list.map((entry) => <DownloadRow key={entry.id} entry={entry} />)}
        {list.length === 0 && <div className="list-row muted">{t('dl.empty')}</div>}
      </Card>
    </div>
  );
}

export function TasksPage() {
  const t = useT();
  const lang = useLanguage();
  const [snapshot, setSnapshot] = useState<TaskSnapshot | null>(null);
  useEffect(() => {
    document.title = t('menu.tasks');
    const load = () => void call('tasks.snapshot', null).then(setSnapshot);
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, []);
  if (!snapshot) return null;
  const totalMemory = snapshot.tasks.reduce((sum, task) => sum + task.memoryKb, 0);
  return (
    <div className="page wide">
      <div className="page-header">
        <h1>{t('menu.tasks')}</h1>
      </div>
      <div className="stat-grid">
        <div className="stat"><div className="n">{formatBytes(totalMemory * 1024)}</div><div className="muted small">{t('task.memoryTotal')}</div></div>
        <div className="stat"><div className="n">{snapshot.activeTabs}</div><div className="muted small">{t('task.activeTabs')}</div></div>
        <div className="stat"><div className="n">{snapshot.discardedTabs}</div><div className="muted small">{t('task.sleepingTabs')}</div></div>
        <div className="stat"><div className="n">{formatNumber(snapshot.requestsPerMinute, lang)}</div><div className="muted small">{t('task.requests')}</div></div>
        <div className="stat"><div className="n">{snapshot.filterMatchAvgMicros} µs</div><div className="muted small">{t('task.filterTime')}</div></div>
        <div className="stat"><div className="n">{formatBytes(snapshot.filterEngineMemoryKb * 1024)}</div><div className="muted small">{t('task.filterSize')}</div></div>
      </div>
      <Card>
        <table className="data">
          <thead>
            <tr>
              <th>{t('task.process')}</th>
              <th>{t('task.type')}</th>
              <th className="r">PID</th>
              <th className="r">CPU</th>
              <th className="r">{t('task.memory')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {snapshot.tasks.map((task) => (
              <tr key={task.pid}>
                <td className="ellipsis" style={{ maxWidth: 420 }}>{task.name}</td>
                <td><span className="badge">{task.type}</span></td>
                <td className="r num">{task.pid}</td>
                <td className="r num">{task.cpuPercent.toFixed(1)} %</td>
                <td className="r num">{formatBytes(task.memoryKb * 1024)}</td>
                <td className="r">{task.tabId !== null && <button className="btn small danger" onClick={() => void call('tasks.kill', task.pid)}>{t('task.end')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="faint small">{t('task.note')}</p>
    </div>
  );
}
