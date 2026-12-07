import { app, dialog } from 'electron';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BOOKMARK_BAR_ID, BOOKMARK_OTHER_ID, BRANDING, PERMISSION_NAMES, SHORTCUTS, parseBookmarksHtml, parseChromiumBookmarks, resolveAddressInput, resolveSearchEngine,
  sanitizeSettings, serializeBookmarksHtml,
  type AppInfo, type BookmarkNode, type BookmarkTreeNode, type PermissionName, type Suggestion, type TaskInfo, type TaskSnapshot, type UpdateCheckResult,
} from '@browser/shared';
import type { BrowserWindowController } from './browser-window.js';
import { menuText } from './menus.js';
import type { Services } from './services.js';

// ------------------------------------------------------------------ suggestions

export async function querySuggestions(services: Services, text: string, isPrivate: boolean): Promise<Suggestion[]> {
  const query = text.trim();
  if (query === '') return [];
  const settings = services.settings.get();
  const engine = resolveSearchEngine(settings);
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const push = (s: Suggestion) => {
    if (seen.has(s.url) || out.length >= 10) return;
    seen.add(s.url);
    out.push(s);
  };
  const resolved = resolveAddressInput(query, engine.url);
  if (resolved.kind === 'url') push({ kind: 'url', title: query, url: resolved.url });
  for (const b of services.bookmarks.search(query, 3)) if (b.url) push({ kind: 'bookmark', title: b.title, url: b.url });
  for (const h of services.history.suggest(query, 5)) push({ kind: 'history', title: h.title, url: h.url });
  push({ kind: 'search', title: query, url: engine.url.replace('%s', encodeURIComponent(query)) });

  // Remote suggestions are opt-in: every keystroke is sent to the search provider.
  if (settings.search.suggestions && !isPrivate && engine.suggestUrl && query.length >= 2 && query.length <= 100 && resolved.kind === 'search') {
    try {
      const response = await services.sessions.system.fetch(engine.suggestUrl.replace('%s', encodeURIComponent(query)), { credentials: 'omit', signal: AbortSignal.timeout(1200) });
      if (response.ok) {
        const body = (await response.json()) as unknown;
        const list = Array.isArray(body) && Array.isArray(body[1]) ? (body[1] as unknown[]) : [];
        for (const item of list.slice(0, 5)) {
          if (typeof item === 'string' && item.length <= 200) push({ kind: 'search', title: item, url: engine.url.replace('%s', encodeURIComponent(item)) });
        }
      }
    } catch {
      /* offline or slow provider – local suggestions are enough */
    }
  }
  return out;
}

// ------------------------------------------------------------------ task manager

export function taskSnapshot(services: Services): TaskSnapshot {
  const byPid = new Map<number, { tabId: number; title: string }[]>();
  let activeTabs = 0;
  let discardedTabs = 0;
  for (const window of services.windows.windows) {
    for (const tab of window.tabs) {
      if (tab.discarded) discardedTabs += 1;
      else activeTabs += 1;
      const wc = tab.webContents;
      if (!wc) continue;
      const pid = wc.getOSProcessId();
      const list = byPid.get(pid) ?? [];
      list.push({ tabId: tab.id, title: tab.title || tab.url });
      byPid.set(pid, list);
    }
  }
  const tasks: TaskInfo[] = app.getAppMetrics().map((metric) => {
    const tabs = byPid.get(metric.pid);
    let name = metric.serviceName || metric.name || metric.type;
    if (metric.type === 'Browser') name = BRANDING.productName;
    else if (tabs) name = tabs.map((t) => t.title).join(', ').slice(0, 200);
    else if (metric.type === 'Tab') name = 'UI';
    return {
      pid: metric.pid,
      type: tabs ? 'Tab' : metric.type === 'Tab' ? 'UI' : metric.type,
      name,
      tabId: tabs?.[0]?.tabId ?? null,
      cpuPercent: Math.round(metric.cpu.percentCPUUsage * 10) / 10,
      memoryKb: metric.memory.workingSetSize,
    };
  });
  tasks.sort((a, b) => b.memoryKb - a.memoryKb);
  const metrics = services.pipeline.metrics();
  return { tasks, activeTabs, discardedTabs, requestsPerMinute: metrics.requestsPerMinute, filterEngineMemoryKb: services.adblock.engineMemoryKb(), filterMatchAvgMicros: metrics.filterMatchAvgMicros };
}

export function killTask(services: Services, pid: number): boolean {
  for (const window of services.windows.windows) {
    for (const tab of window.tabs) {
      const wc = tab.webContents;
      // Only renderer processes of tabs may be ended – never the browser, GPU or UI process.
      if (wc && tab.kind === 'web' && wc.getOSProcessId() === pid) {
        wc.forcefullyCrashRenderer();
        return true;
      }
    }
  }
  return false;
}

// ------------------------------------------------------------------ app info & updates

export function appInfo(services: Services): AppInfo {
  return {
    productName: BRANDING.productName,
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chromium: process.versions.chrome ?? '',
    node: process.versions.node,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    userDataPath: services.userDataDir,
    updateSupport: 'manual-check-only',
  };
}

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/**
 * Looks up the newest published release. It never downloads or installs
 * anything: without a code-signing and update-signing infrastructure an
 * automatic updater would not be trustworthy.
 */
export async function checkForUpdate(services: Services): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion();
  try {
    const response = await services.sessions.system.fetch(BRANDING.releasesApiUrl, { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    if (response.status === 404) return { ok: true, currentVersion, latestVersion: null, updateAvailable: false, releaseUrl: null, error: null };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
    const latest = typeof body.tag_name === 'string' && /^v?\d+\.\d+\.\d+/.test(body.tag_name) ? body.tag_name.replace(/^v/, '') : null;
    const releaseUrl = typeof body.html_url === 'string' && body.html_url.startsWith(`${BRANDING.repositoryUrl}/`) ? body.html_url : null;
    return { ok: true, currentVersion, latestVersion: latest, updateAvailable: latest !== null && compareVersions(latest, currentVersion) > 0, releaseUrl, error: null };
  } catch (error) {
    return { ok: false, currentVersion, latestVersion: null, updateAvailable: false, releaseUrl: null, error: error instanceof Error ? error.message : String(error) };
  }
}

export const shortcutList = () => SHORTCUTS.map((s) => ({ id: s.id, accelerator: s.accelerator }));

// ------------------------------------------------------------------ bookmarks import / export

function insertTree(services: Services, parentId: number, nodes: BookmarkTreeNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type === 'url' && node.url) {
      services.bookmarks.add(parentId, 'url', node.title, node.url);
      count += 1;
    } else if (node.type === 'folder') {
      const id = services.bookmarks.add(parentId, 'folder', node.title, null);
      count += insertTree(services, id, node.children ?? []);
    }
  }
  return count;
}

function buildTree(nodes: BookmarkNode[], parentId: number): BookmarkTreeNode[] {
  return nodes
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((n) => (n.type === 'folder' ? { type: 'folder' as const, title: n.title, children: buildTree(nodes, n.id) } : { type: 'url' as const, title: n.title, url: n.url ?? '' }));
}

export function importBookmarkTree(services: Services, tree: BookmarkTreeNode[]): number {
  if (tree.length === 0) return 0;
  const count = services.db.transaction(() => {
    const folder = services.bookmarks.add(BOOKMARK_OTHER_ID, 'folder', `Import ${new Date().toISOString().slice(0, 10)}`, null);
    return insertTree(services, folder, tree);
  });
  services.windows.broadcast('bookmarks-changed', null);
  return count;
}

export async function importBookmarksHtml(services: Services, window: BrowserWindowController): Promise<number> {
  const result = await dialog.showOpenDialog(window.win, { properties: ['openFile'], filters: [{ name: menuText(services, 'dialog.htmlFilter'), extensions: ['html', 'htm'] }] });
  const file = result.filePaths[0];
  if (result.canceled || !file) return 0;
  const html = await readFile(file, 'utf8');
  if (html.length > 50 * 1024 * 1024) throw new Error('file too large');
  return importBookmarkTree(services, parseBookmarksHtml(html));
}

export async function exportBookmarksHtml(services: Services, window: BrowserWindowController): Promise<boolean> {
  const result = await dialog.showSaveDialog(window.win, { defaultPath: 'bookmarks.html', filters: [{ name: menuText(services, 'dialog.htmlFilter'), extensions: ['html'] }] });
  if (result.canceled || !result.filePath) return false;
  const all = services.bookmarks.list();
  const tree: BookmarkTreeNode[] = [...buildTree(all, BOOKMARK_BAR_ID), ...buildTree(all, BOOKMARK_OTHER_ID)];
  await writeFile(result.filePath, serializeBookmarksHtml(tree), 'utf8');
  return true;
}

/** Reads the bookmark file of another installed Chromium-based browser (read-only, default profile). */
export function importFromBrowser(services: Services, browser: 'chrome' | 'edge' | 'brave'): number {
  const local = process.env.LOCALAPPDATA ?? '';
  const home = app.getPath('home');
  const candidates: Record<typeof browser, string[]> = {
    chrome: [join(local, 'Google/Chrome/User Data/Default/Bookmarks'), join(home, 'Library/Application Support/Google/Chrome/Default/Bookmarks'), join(home, '.config/google-chrome/Default/Bookmarks')],
    edge: [join(local, 'Microsoft/Edge/User Data/Default/Bookmarks'), join(home, 'Library/Application Support/Microsoft Edge/Default/Bookmarks'), join(home, '.config/microsoft-edge/Default/Bookmarks')],
    brave: [join(local, 'BraveSoftware/Brave-Browser/User Data/Default/Bookmarks'), join(home, 'Library/Application Support/BraveSoftware/Brave-Browser/Default/Bookmarks'), join(home, '.config/BraveSoftware/Brave-Browser/Default/Bookmarks')],
  };
  const file = candidates[browser].find((p) => existsSync(p));
  if (!file) return 0;
  return importBookmarkTree(services, parseChromiumBookmarks(JSON.parse(readFileSync(file, 'utf8'))));
}

// ------------------------------------------------------------------ data export / import / reset

interface ExportFile {
  format: 'browser-data-export';
  version: 1;
  exportedAt: string;
  settings: unknown;
  bookmarks: BookmarkTreeNode[];
  siteSettings: { host: string; settings: unknown }[];
  permissions: { origin: string; permission: string; decision: string }[];
}

export async function exportData(services: Services, window: BrowserWindowController): Promise<boolean> {
  const result = await dialog.showSaveDialog(window.win, {
    defaultPath: `${BRANDING.productName.toLowerCase()}-export-${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: menuText(services, 'dialog.jsonFilter'), extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return false;
  const all = services.bookmarks.list();
  const data: ExportFile = {
    format: 'browser-data-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: services.settings.get(),
    bookmarks: [
      { type: 'folder', title: 'bar', children: buildTree(all, BOOKMARK_BAR_ID) },
      { type: 'folder', title: 'other', children: buildTree(all, BOOKMARK_OTHER_ID) },
    ],
    siteSettings: services.siteSettings.list(),
    permissions: services.permissionStore.list().map((p) => ({ origin: p.origin, permission: p.permission, decision: p.decision })),
  };
  await writeFile(result.filePath, JSON.stringify(data, null, 2), 'utf8');
  return true;
}

function sanitizeTree(input: unknown, depth = 0, budget = { left: 20_000 }): BookmarkTreeNode[] {
  if (!Array.isArray(input) || depth > 50) return [];
  const out: BookmarkTreeNode[] = [];
  for (const item of input) {
    if (budget.left-- <= 0 || typeof item !== 'object' || item === null) break;
    const { type, title, url, children } = item as Record<string, unknown>;
    const safeTitle = typeof title === 'string' ? title.slice(0, 300) : '';
    if (type === 'url' && typeof url === 'string' && /^https?:\/\//i.test(url) && url.length <= 4096) out.push({ type: 'url', title: safeTitle || url, url });
    else if (type === 'folder') out.push({ type: 'folder', title: safeTitle || 'Folder', children: sanitizeTree(children, depth + 1, budget) });
  }
  return out;
}

export async function importData(services: Services, window: BrowserWindowController): Promise<boolean> {
  const result = await dialog.showOpenDialog(window.win, { properties: ['openFile'], filters: [{ name: menuText(services, 'dialog.jsonFilter'), extensions: ['json'] }] });
  const file = result.filePaths[0];
  if (result.canceled || !file) return false;
  const text = await readFile(file, 'utf8');
  if (text.length > 50 * 1024 * 1024) throw new Error('file too large');
  const data = JSON.parse(text) as Partial<ExportFile>;
  if (data.format !== 'browser-data-export' || data.version !== 1) throw new Error('unsupported export file');

  // Every part is re-validated exactly like data coming from an untrusted source.
  services.updateSettings(sanitizeSettings(data.settings));
  const roots = sanitizeTree(data.bookmarks);
  services.db.transaction(() => {
    for (const root of roots) {
      const parent = root.title === 'bar' ? BOOKMARK_BAR_ID : BOOKMARK_OTHER_ID;
      if (root.type === 'folder') insertTree(services, parent, root.children ?? []);
    }
    if (Array.isArray(data.siteSettings)) {
      for (const entry of data.siteSettings.slice(0, 5000)) {
        if (entry && typeof entry.host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(entry.host)) services.siteSettings.set(entry.host, entry.settings as never);
      }
    }
    if (Array.isArray(data.permissions)) {
      for (const p of data.permissions.slice(0, 5000)) {
        if (!p || typeof p.origin !== 'string' || !/^https:\/\/[^/\s]{1,260}$/.test(p.origin)) continue;
        if (!(PERMISSION_NAMES as readonly string[]).includes(p.permission) || (p.decision !== 'allow' && p.decision !== 'block')) continue;
        services.permissionStore.set(p.origin, p.permission as PermissionName, p.decision);
      }
    }
  });
  services.windows.broadcast('bookmarks-changed', null);
  return true;
}

export async function resetAll(services: Services, window: BrowserWindowController): Promise<void> {
  const answer = await dialog.showMessageBox(window.win, {
    type: 'warning',
    message: menuText(services, 'dialog.resetTitle'),
    detail: menuText(services, 'dialog.resetDetail'),
    buttons: [menuText(services, 'dialog.cancel'), menuText(services, 'dialog.reset')],
    defaultId: 0,
    cancelId: 0,
  });
  if (answer.response !== 1) return;
  await services.sessions.clearWebData({ cookies: true, cache: true, storage: true });
  await services.sessions.web.clearAuthCache();
  services.adblock.stop();
  services.windows.stop();
  services.db.close();
  const dbFile = join(services.userDataDir, 'browser.db');
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbFile + suffix, { force: true });
  rmSync(join(services.userDataDir, 'filters'), { recursive: true, force: true });
  app.relaunch();
  app.exit(0);
}
