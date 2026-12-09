import { dialog, type WebContents } from 'electron';
import { MAX_LIST_BYTES } from '@browser/filter-manager';
import { readTextFileLimited } from './files.js';
import { basename } from 'node:path';
import {
  BUILTIN_SEARCH_ENGINES, DEFAULT_SETTINGS, DOWNLOAD_ACTIONS, GROUP_COLORS, PERMISSION_NAMES, SITE_SETTING_KEYS, TAB_COMMANDS, ValidationError,
  applyProtectionLevel, applySettingsPatch, isAutoplaySite, isHttpUrl, safeParseUrl, siteAllowsAutoplay, v,
  type ApiArg, type ApiMethod, type ApiResult, type Settings, type SettingsPatch, type SiteInfo, type Validator,
} from '@browser/shared';
import { isAllowedBrowserInitiated } from '@browser/security-engine';
import {
  appInfo, checkForUpdate, exportBookmarksHtml, exportData, importBookmarksHtml, importData, importFromBrowser, killTask, querySuggestions, resetAll, shortcutList, taskSnapshot,
} from './api-helpers.js';
import type { BrowserWindowController } from './browser-window.js';
import { menuText, showBookmarkMenu, showTabMenu } from './menus.js';
import type { Services } from './services.js';
import type { Tab } from './tab.js';
import type { UiScope } from './window-manager.js';

export interface ApiContext {
  services: Services;
  sender: WebContents;
  scope: UiScope;
  /** Window the caller lives in. */
  window: BrowserWindowController;
  /** Tab hosting the calling internal page (scope `page` only). */
  tab: Tab | null;
}

interface HandlerDef<M extends ApiMethod> {
  scopes: readonly UiScope[];
  arg: Validator<ApiArg<M>>;
  run(arg: ApiArg<M>, ctx: ApiContext): ApiResult<M> | Promise<ApiResult<M>>;
}

const CHROME = ['chrome'] as const;
const PAGE = ['page'] as const;
const BOTH = ['chrome', 'page'] as const;
const none = v.literal(null);
const id = v.int(1);
const hostValidator: Validator<string> = (x, p) => {
  const s = v.string(253, 1)(x, p);
  if (!/^[a-z0-9.\-[\]:]+$/i.test(s)) throw new ValidationError(`${p ?? 'host'}: invalid host name`);
  return s.toLowerCase();
};

/** A toolbar may only address tabs of its own window. */
function ownTab(ctx: ApiContext, tabId: number): Tab {
  const tab = ctx.window.tabs.find((t) => t.id === tabId);
  if (!tab) throw new ValidationError('unknown tab');
  return tab;
}

/** Switches to "custom" as soon as an individual protection setting deviates from the selected preset. */
function reconcileLevel(next: Settings): Settings {
  const level = next.adblock.level;
  if (level === 'custom') return next;
  const preset = applyProtectionLevel(next, level);
  const relevant = (s: Settings) => JSON.stringify([s.adblock.enabled, s.adblock.cosmetic, s.adblock.scriptlets, [...s.adblock.enabledLists].sort(), s.popups, s.privacy.stripTrackingParams, s.privacy.sendGpc, s.privacy.rejectCookieBanners, s.privacy.blockThirdPartyCookies, s.privacy.webrtcPolicy, s.security.httpsFirst, s.security.blockDangerousSites, s.permissions.blockNotificationRequests]);
  if (relevant(preset) !== relevant(next)) return { ...next, adblock: { ...next.adblock, level: 'custom' } };
  return next;
}

function siteInfo(ctx: ApiContext, tab: Tab): SiteInfo {
  const { services } = ctx;
  const settings = services.settings.get();
  const url = tab.url;
  const parsed = safeParseUrl(url);
  const host = parsed?.hostname ?? '';
  const origin = parsed && isHttpUrl(url) ? parsed.origin : '';
  const scope = tab.window.scope;
  const stored = origin && scope === 'normal' ? services.permissionStore.forOrigin(origin) : [];
  return {
    tabId: tab.id,
    url,
    host,
    connection: tab.connectionState(),
    certificate: parsed?.protocol === 'https:' ? services.sessions.certificateFor(host, scope) : null,
    blocked: { ...tab.counts },
    blockedPopups: [...tab.blockedPopups],
    permissions: stored,
    activePermissions: tab.webContents && origin ? services.permissions.activeFor(tab.webContents.id, origin, scope) : [],
    siteSettings: services.siteSettings.get(host),
    level: settings.adblock.level,
    adblockEnabledGlobally: settings.adblock.enabled,
    filtersReady: services.adblock.engines !== null,
    autoplay: { blockedGlobally: settings.tabs.blockAutoplay, allowedHere: siteAllowsAutoplay(host, services.siteSettings.get(host)), defaultHere: isAutoplaySite(host) },
    cookieBanners: { enabledGlobally: settings.privacy.rejectCookieBanners, unavailable: scope === 'onion' && settings.onion.strict, result: tab.cookieBanner },
  };
}

export const API_HANDLERS: { [M in ApiMethod]: HandlerDef<M> } = {
  // ------------------------------------------------------------- window & tabs
  'window.getState': { scopes: CHROME, arg: none, run: (_a, ctx) => ctx.window.getState() },
  'window.new': { scopes: BOTH, arg: v.object({ private: v.boolean() }), run: (a, ctx) => void ctx.services.windows.createWindow({ isPrivate: a.private }) },
  'window.control': {
    scopes: CHROME,
    arg: v.literal('minimize', 'maximize', 'close', 'fullscreen'),
    run: (a, { window }) => {
      if (a === 'minimize') window.win.minimize();
      else if (a === 'maximize') window.win.isMaximized() ? window.win.unmaximize() : window.win.maximize();
      else if (a === 'fullscreen') window.toggleFullscreen();
      else window.win.close();
    },
  },
  'window.setLayout': { scopes: CHROME, arg: v.object({ chromeHeight: v.number(0, 2000), overlay: v.boolean() }), run: (a, { window }) => window.setLayout(a.chromeHeight, a.overlay) },
  'tabs.create': {
    scopes: CHROME,
    arg: v.object({ url: v.optional(v.string(8192)), background: v.optional(v.boolean()) }),
    run: (a, { window }) => {
      if (a.url !== undefined && !isAllowedBrowserInitiated(a.url)) throw new ValidationError('url not allowed');
      return window.createTab({ url: a.url, background: a.background }).id;
    },
  },
  'tabs.close': { scopes: CHROME, arg: id, run: (a, ctx) => ctx.window.closeTab(ownTab(ctx, a)) },
  'tabs.activate': { scopes: CHROME, arg: id, run: (a, ctx) => ctx.window.activateTab(ownTab(ctx, a)) },
  'tabs.navigate': { scopes: CHROME, arg: v.object({ tabId: id, input: v.string(8192) }), run: (a, ctx) => ownTab(ctx, a.tabId).navigateInput(a.input) },
  'tabs.command': { scopes: CHROME, arg: v.object({ tabId: id, command: v.literal(...TAB_COMMANDS) }), run: (a, ctx) => ctx.window.runTabCommand(ownTab(ctx, a.tabId), a.command) },
  'tabs.move': { scopes: CHROME, arg: v.object({ tabId: id, index: v.int(0, 10_000) }), run: (a, ctx) => ctx.window.moveTab(ownTab(ctx, a.tabId), a.index) },
  'tabs.reopenClosed': { scopes: CHROME, arg: none, run: (_a, { window }) => window.reopenClosedTab() },
  'tabs.find': {
    scopes: CHROME,
    arg: v.object({ tabId: id, text: v.string(500), forward: v.boolean(), findNext: v.boolean() }),
    run: (a, ctx) => {
      const wc = ownTab(ctx, a.tabId).webContents;
      if (!wc) return;
      if (a.text === '') wc.stopFindInPage('clearSelection');
      else wc.findInPage(a.text, { forward: a.forward, findNext: a.findNext });
    },
  },
  'tabs.stopFind': { scopes: CHROME, arg: id, run: (a, ctx) => ownTab(ctx, a).webContents?.stopFindInPage('clearSelection') },
  'tabs.setGroup': { scopes: CHROME, arg: v.object({ tabId: id, groupId: v.nullable(v.string(40)) }), run: (a, ctx) => ctx.window.setTabGroup(ownTab(ctx, a.tabId), a.groupId) },
  'groups.save': {
    scopes: CHROME,
    arg: v.object({ id: v.nullable(v.string(40)), name: v.string(40), color: v.literal(...GROUP_COLORS) }),
    run: (a, { window }) => window.saveGroup(a.id, a.name, a.color),
  },
  'groups.remove': { scopes: CHROME, arg: v.string(40), run: (a, { window }) => window.removeGroup(a) },
  'ui.tabMenu': { scopes: CHROME, arg: id, run: (a, ctx) => showTabMenu(ctx.services, ctx.window, ownTab(ctx, a)) },
  'ui.appMenu': { scopes: CHROME, arg: none, run: (_a, { window }) => window.showAppMenu() },
  'ui.bookmarkMenu': { scopes: CHROME, arg: id, run: (a, ctx) => showBookmarkMenu(ctx.services, ctx.window, a) },

  // ------------------------------------------------------------- site / shield
  'site.getInfo': { scopes: CHROME, arg: id, run: (a, ctx) => siteInfo(ctx, ownTab(ctx, a)) },
  'site.setSetting': {
    scopes: BOTH,
    arg: v.object({ host: hostValidator, key: v.literal(...SITE_SETTING_KEYS), value: v.nullable(v.boolean()), reloadTabId: v.optional(id) }),
    run: (a, ctx) => {
      const current = { ...ctx.services.siteSettings.get(a.host) };
      if (a.value === null) delete current[a.key];
      else current[a.key] = a.value;
      ctx.services.siteSettings.set(a.host, current);
      if (a.key === 'darkMode') ctx.services.windows.refreshPageColors(a.host);
      if (a.reloadTabId !== undefined) ctx.window.tabs.find((t) => t.id === a.reloadTabId)?.reload();
    },
  },
  'site.openBlockedPopup': { scopes: CHROME, arg: v.object({ tabId: id, index: v.int(0, 1000) }), run: (a, ctx) => ownTab(ctx, a.tabId).openBlockedPopup(a.index) },
  'permissions.respond': {
    scopes: CHROME,
    arg: v.object({ requestId: id, response: v.literal('allow-once', 'allow-always', 'block-once', 'block-always') }),
    run: (a, ctx) => {
      // The prompt must belong to a tab of the calling window.
      const request = ctx.services.permissions.pendingRequests().find((r) => r.requestId === a.requestId);
      if (!request || !ctx.window.tabs.some((t) => t.id === request.tabId)) throw new ValidationError('unknown permission request');
      ctx.services.permissions.respond(a.requestId, a.response);
    },
  },
  'auth.respond': {
    scopes: CHROME,
    arg: v.object({ requestId: id, credentials: v.nullable(v.object({ username: v.string(256), password: v.string(1024) })) }),
    run: (a, ctx) => {
      // The prompt must belong to a tab of the calling window.
      const request = ctx.services.auth.pendingRequests().find((r) => r.requestId === a.requestId);
      if (!request || !ctx.window.tabs.some((t) => t.id === request.tabId)) throw new ValidationError('unknown authentication request');
      ctx.services.auth.respond(a.requestId, a.credentials);
    },
  },

  // ------------------------------------------------------------- settings
  'settings.get': { scopes: BOTH, arg: none, run: (_a, { services }) => services.settings.get() },
  'settings.patch': {
    scopes: BOTH,
    arg: v.any() as Validator<SettingsPatch>,
    run: (a, { services }) => services.updateSettings(reconcileLevel(applySettingsPatch(services.settings.get(), a))),
  },
  'settings.setLevel': { scopes: BOTH, arg: v.literal('standard', 'strict', 'custom'), run: (a, { services }) => services.updateSettings(applyProtectionLevel(services.settings.get(), a)) },
  'settings.reset': { scopes: PAGE, arg: none, run: (_a, { services }) => services.updateSettings(structuredClone(DEFAULT_SETTINGS)) },
  'settings.chooseDownloadDirectory': {
    scopes: PAGE,
    arg: none,
    run: async (_a, { services, window }) => {
      const result = await dialog.showOpenDialog(window.win, { title: menuText(services, 'dialog.chooseDownloadDir'), properties: ['openDirectory', 'createDirectory'] });
      const dir = result.filePaths[0];
      if (result.canceled || !dir) return services.settings.get();
      const s = services.settings.get();
      return services.updateSettings({ ...s, downloads: { ...s.downloads, directory: dir } });
    },
  },
  'search.engines': { scopes: BOTH, arg: none, run: (_a, { services }) => [...BUILTIN_SEARCH_ENGINES, ...services.settings.get().search.customEngines] },
  'suggest.query': { scopes: BOTH, arg: v.string(500), run: (a, ctx) => querySuggestions(ctx.services, a, ctx.window.isPrivate) },

  // ------------------------------------------------------------- bookmarks
  'bookmarks.list': { scopes: BOTH, arg: none, run: (_a, { services }) => services.bookmarks.list() },
  'bookmarks.add': {
    scopes: BOTH,
    arg: v.object({ parentId: id, type: v.literal('folder', 'url'), title: v.string(300), url: v.optional(v.string(4096)) }),
    run: (a, { services }) => {
      if (a.type === 'url' && (!a.url || !/^(https?|file):\/\//i.test(a.url))) throw new ValidationError('bookmark url must be http(s) or file');
      const newId = services.bookmarks.add(a.parentId, a.type, a.title.trim() || a.url || 'Folder', a.type === 'url' ? a.url! : null);
      services.windows.broadcast('bookmarks-changed', null);
      return newId;
    },
  },
  'bookmarks.update': {
    scopes: BOTH,
    arg: v.object({ id, title: v.optional(v.string(300)), url: v.optional(v.string(4096)), parentId: v.optional(id), position: v.optional(v.int(0, 100_000)) }),
    run: (a, { services }) => {
      if (a.url !== undefined && !/^(https?|file):\/\//i.test(a.url)) throw new ValidationError('bookmark url must be http(s) or file');
      services.bookmarks.update(a.id, a);
      services.windows.broadcast('bookmarks-changed', null);
    },
  },
  'bookmarks.remove': {
    scopes: BOTH,
    arg: id,
    run: (a, { services }) => {
      services.bookmarks.remove(a);
      services.windows.broadcast('bookmarks-changed', null);
    },
  },
  'bookmarks.findByUrl': { scopes: BOTH, arg: v.string(8192), run: (a, { services }) => services.bookmarks.findByUrl(a) },
  'bookmarks.importHtml': { scopes: PAGE, arg: none, run: (_a, ctx) => importBookmarksHtml(ctx.services, ctx.window) },
  'bookmarks.exportHtml': { scopes: PAGE, arg: none, run: (_a, ctx) => exportBookmarksHtml(ctx.services, ctx.window) },
  'bookmarks.importFromBrowser': { scopes: PAGE, arg: v.literal('chrome', 'edge', 'brave'), run: (a, { services }) => importFromBrowser(services, a) },

  // ------------------------------------------------------------- history
  'history.search': { scopes: PAGE, arg: v.object({ query: v.string(200), limit: v.int(1, 500), offset: v.int(0, 1_000_000) }), run: (a, { services }) => services.history.search(a.query, a.limit, a.offset) },
  'history.top': { scopes: PAGE, arg: v.int(1, 50), run: (a, { services, window }) => (window.isPrivate ? [] : services.history.topSites(a)) },
  'history.remove': { scopes: PAGE, arg: id, run: (a, { services }) => services.history.remove(a) },
  'history.clear': { scopes: PAGE, arg: v.object({ since: v.int(0) }), run: (a, { services }) => services.history.clearSince(a.since) },

  // ------------------------------------------------------------- downloads
  'downloads.list': { scopes: BOTH, arg: none, run: (_a, ctx) => ctx.services.downloads.list(ctx.window.scope) },
  'downloads.action': { scopes: BOTH, arg: v.object({ id: v.int(), action: v.literal(...DOWNLOAD_ACTIONS) }), run: (a, { services }) => services.downloads.action(a.id, a.action) },
  'downloads.clear': { scopes: BOTH, arg: none, run: (_a, { services }) => services.downloads.clearFinished() },

  // ------------------------------------------------------------- ad blocking
  'adblock.status': { scopes: BOTH, arg: none, run: (_a, { services }) => services.adblock.status() },
  'adblock.update': { scopes: PAGE, arg: none, run: (_a, { services }) => void services.adblock.refresh({ download: true, force: true }) },
  'adblock.addCustomList': {
    scopes: PAGE,
    arg: v.object({ name: v.string(200, 1), url: v.string(2048, 9) }),
    run: (a, { services }) => {
      const url = safeParseUrl(a.url);
      if (!url || url.protocol !== 'https:') throw new ValidationError('filter lists must use https://');
      const s = services.settings.get();
      const listId = `custom-${Date.now().toString(36)}`;
      return services.updateSettings({
        ...s,
        adblock: { ...s.adblock, level: 'custom', customLists: [...s.adblock.customLists, { id: listId, name: a.name.trim(), url: url.href }], enabledLists: [...s.adblock.enabledLists, listId] },
      });
    },
  },
  'adblock.removeCustomList': {
    scopes: PAGE,
    arg: v.string(64),
    run: (a, { services }) => {
      const s = services.settings.get();
      return services.updateSettings({ ...s, adblock: { ...s.adblock, customLists: s.adblock.customLists.filter((l) => l.id !== a), enabledLists: s.adblock.enabledLists.filter((x) => x !== a) } });
    },
  },
  'adblock.importListFile': {
    scopes: PAGE,
    arg: none,
    run: async (_a, { services, window }) => {
      const result = await dialog.showOpenDialog(window.win, { properties: ['openFile'], filters: [{ name: menuText(services, 'dialog.textFilter'), extensions: ['txt'] }] });
      const file = result.filePaths[0];
      if (result.canceled || !file) return null;
      // Same upper bound as for downloaded lists, checked before the file is read.
      const text = await readTextFileLimited(file, MAX_LIST_BYTES);
      const listId = `custom-${Date.now().toString(36)}`;
      services.adblock.importListFile(listId, text);
      const s = services.settings.get();
      // Local imports have no update URL; the placeholder host can never resolve.
      return services.updateSettings({
        ...s,
        adblock: { ...s.adblock, level: 'custom', customLists: [...s.adblock.customLists, { id: listId, name: basename(file).slice(0, 200), url: 'https://local-import.invalid/' }], enabledLists: [...s.adblock.enabledLists, listId] },
      });
    },
  },
  'adblock.restorePrevious': { scopes: PAGE, arg: v.string(64), run: (a, { services }) => services.adblock.restorePrevious(a) },
  'adblock.validateRules': { scopes: PAGE, arg: v.string(500_000), run: (a, { services }) => services.adblock.validateRules(a) },
  'adblock.resetToBaseline': { scopes: PAGE, arg: none, run: (_a, { services }) => services.adblock.resetToBaseline() },
  'youtube.status': { scopes: PAGE, arg: none, run: (_a, { services }) => services.youtube.status() },
  'youtube.resetPatch': { scopes: PAGE, arg: v.string(40, 1), run: (a, { services }) => services.youtube.resetPatch(a) },
  'youtube.clearReports': { scopes: PAGE, arg: none, run: (_a, { services }) => services.youtube.clearReports() },
  'adblock.log': { scopes: PAGE, arg: none, run: (_a, { services }) => services.pipeline.getLog() },
  'adblock.clearLog': { scopes: PAGE, arg: none, run: (_a, { services }) => services.pipeline.clearLog() },
  'stats.get': { scopes: BOTH, arg: none, run: (_a, { services }) => services.stats.snapshot() },
  'stats.reset': { scopes: PAGE, arg: none, run: (_a, { services }) => services.stats.reset() },

  // ------------------------------------------------------------- permissions & site data
  'permissions.list': { scopes: PAGE, arg: none, run: (_a, { services }) => services.permissionStore.list() },
  'permissions.remove': { scopes: BOTH, arg: id, run: (a, { services }) => services.permissionStore.remove(a) },
  'permissions.set': {
    scopes: BOTH,
    arg: v.object({ origin: v.string(300, 9), permission: v.literal(...PERMISSION_NAMES), decision: v.literal('allow', 'block') }),
    run: (a, { services }) => {
      const url = safeParseUrl(a.origin);
      if (!url || url.origin !== a.origin || url.protocol !== 'https:') throw new ValidationError('origin must be an https origin');
      services.permissionStore.set(a.origin, a.permission, a.decision);
    },
  },
  'siteSettings.list': { scopes: PAGE, arg: none, run: (_a, { services }) => services.siteSettings.list() },
  'siteSettings.remove': {
    scopes: PAGE,
    arg: hostValidator,
    run: (a, { services }) => {
      services.siteSettings.remove(a);
      services.windows.refreshPageColors(a);
    },
  },
  'siteData.clear': { scopes: PAGE, arg: v.object({ cookies: v.boolean(), cache: v.boolean(), storage: v.boolean() }), run: (a, { services }) => services.sessions.clearWebData(a) },
  'siteData.cookieHosts': {
    scopes: PAGE,
    arg: none,
    run: async (_a, { services }) => {
      const counts = new Map<string, number>();
      for (const cookie of await services.sessions.web.cookies.get({})) {
        const host = (cookie.domain ?? '').replace(/^\./, '');
        if (host) counts.set(host, (counts.get(host) ?? 0) + 1);
      }
      return [...counts.entries()].map(([host, cookies]) => ({ host, cookies })).sort((x, y) => x.host.localeCompare(y.host));
    },
  },
  'siteData.clearHost': {
    scopes: PAGE,
    arg: hostValidator,
    run: async (a, { services }) => {
      const web = services.sessions.web;
      for (const cookie of await web.cookies.get({})) {
        const domain = (cookie.domain ?? '').replace(/^\./, '');
        if (domain !== a && !domain.endsWith(`.${a}`)) continue;
        await web.cookies.remove(`http${cookie.secure ? 's' : ''}://${domain}${cookie.path ?? '/'}`, cookie.name);
      }
      for (const scheme of ['https', 'http']) await web.clearStorageData({ origin: `${scheme}://${a}` });
    },
  },

  // ------------------------------------------------------------- tasks, app, data
  'tasks.snapshot': { scopes: PAGE, arg: none, run: (_a, { services }) => taskSnapshot(services) },
  'tasks.kill': { scopes: PAGE, arg: v.int(1), run: (a, { services }) => killTask(services, a) },
  'app.info': { scopes: BOTH, arg: none, run: (_a, { services }) => appInfo(services) },
  'app.checkUpdate': { scopes: PAGE, arg: none, run: (_a, { services }) => checkForUpdate(services) },
  'app.shortcuts': { scopes: PAGE, arg: none, run: () => shortcutList() },
  'data.export': { scopes: PAGE, arg: none, run: (_a, ctx) => exportData(ctx.services, ctx.window) },
  'data.import': { scopes: PAGE, arg: none, run: (_a, ctx) => importData(ctx.services, ctx.window) },
  'data.resetAll': { scopes: PAGE, arg: none, run: (_a, ctx) => resetAll(ctx.services, ctx.window) },

  // ------------------------------------------------------------- internal pages
  'page.context': { scopes: PAGE, arg: none, run: (_a, { window, services }) => ({ private: window.isPrivate, onion: window.isOnion, restoredAfterCrash: services.windows.previousRunCrashed }) },

  // ------------------------------------------------------------- OpenNull Onion
  'onion.status': { scopes: BOTH, arg: none, run: (_a, { services }) => services.onion.status() },
  'onion.connect': { scopes: BOTH, arg: none, run: (_a, { services }) => void services.onion.connect() },
  'onion.disconnect': { scopes: BOTH, arg: none, run: (_a, { services }) => services.onion.disconnect() },
  'onion.newCircuit': { scopes: BOTH, arg: none, run: (_a, { services }) => services.onion.newCircuit() },
  'onion.newIdentity': { scopes: BOTH, arg: none, run: (_a, { services }) => services.onion.newIdentity() },
  'onion.newWindow': {
    scopes: BOTH,
    arg: v.object({ url: v.optional(v.string(8192, 1)) }),
    run: (a, { services }) => {
      if (a.url !== undefined && !isHttpUrl(a.url)) throw new ValidationError('url not allowed');
      services.onion.newWindow(a.url);
    },
  },
  'onion.check': { scopes: BOTH, arg: none, run: (_a, { services }) => services.onion.check() },
  'page.navigate': { scopes: PAGE, arg: v.string(8192, 1), run: (a, { tab }) => tab?.navigateInput(a) },
  'page.openTab': {
    scopes: PAGE,
    arg: v.string(8192, 1),
    run: (a, { window, tab }) => {
      if (!isAllowedBrowserInitiated(a)) throw new ValidationError('url not allowed');
      window.createTab({ url: a, openerTab: tab ?? undefined });
    },
  },
  'interstitial.info': { scopes: PAGE, arg: none, run: (_a, { tab, sender }) => (tab?.interstitial?.view.webContents.id === sender.id ? tab.interstitial.info : null) },
  'interstitial.proceed': {
    scopes: PAGE,
    arg: none,
    run: (_a, { tab, sender }) => {
      if (tab?.interstitial?.view.webContents.id === sender.id) setImmediate(() => tab.interstitialProceed());
    },
  },
  'interstitial.back': {
    scopes: PAGE,
    arg: none,
    run: (_a, { tab, sender }) => {
      if (tab?.interstitial?.view.webContents.id === sender.id) setImmediate(() => tab.interstitialBack());
    },
  },
};

