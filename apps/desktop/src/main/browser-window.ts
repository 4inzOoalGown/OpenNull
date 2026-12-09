import { BaseWindow, WebContentsView, nativeTheme, type Session, type View, type Rectangle, type WebContents } from 'electron';
import {
  BRANDING, CHROME_HOST, GROUP_COLORS, MENU_STRINGS, internalUrl, isHttpUrl, isInternalUrl,
  type BrowserEventName, type BrowserEvents, type BrowsingScope, type GroupColor, type InternalPage, type TabGroup, type WindowState,
} from '@browser/shared';
import { menuText, savePdf, showAppMenu } from './menus.js';
import type { Services } from './services.js';
import { Tab, webPreferencesFor, type TabInit } from './tab.js';

let nextWindowId = 1;
const DEFAULT_CHROME_HEIGHT = 82;
const MAX_CLOSED_TABS = 25;

export interface WindowInit {
  isPrivate: boolean;
  /** OpenNull Onion window (implies isPrivate): all traffic through Tor, own in-memory session. */
  onion?: boolean;
  urls?: string[];
  bounds?: Rectangle;
  maximized?: boolean;
  restore?: { tabs: TabInit[]; activeIndex: number; groups: TabGroup[] };
  /** Create without any tab – the caller adopts an existing one right away. */
  empty?: boolean;
}

interface ClosedTab {
  url: string;
  title: string;
  index: number;
  pinned: boolean;
  groupId: string | null;
}

export class BrowserWindowController {
  readonly id = nextWindowId++;
  readonly win: BaseWindow;
  readonly chrome: WebContentsView;
  readonly isPrivate: boolean;
  readonly scope: BrowsingScope;
  readonly session: Session;
  tabs: Tab[] = [];
  activeTab: Tab | null = null;
  groups: TabGroup[] = [];
  closedTabs: ClosedTab[] = [];
  private attached: View[] = [];
  private chromeHeight = DEFAULT_CHROME_HEIGHT;
  private overlay = false;
  private htmlFullscreen = false;
  private wasFullscreenBeforeHtml = false;
  private pushTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(private readonly services: Services, init: WindowInit) {
    this.scope = init.onion ? 'onion' : init.isPrivate ? 'private' : 'normal';
    this.isPrivate = this.scope !== 'normal';
    this.session = this.scope === 'normal' ? services.sessions.web : services.sessions.acquire(this.scope);
    const dark = nativeTheme.shouldUseDarkColors;
    this.win = new BaseWindow({
      width: init.bounds?.width ?? 1280,
      height: init.bounds?.height ?? 820,
      x: init.bounds?.x,
      y: init.bounds?.y,
      minWidth: 480,
      minHeight: 360,
      show: false,
      title: this.isOnion
        ? `${BRANDING.productName} (${menuText(services, 'dialog.onionSuffix')})`
        : this.isPrivate
          ? `${BRANDING.productName} (${menuText(services, 'dialog.privateSuffix')})`
          : BRANDING.productName,
      backgroundColor: dark ? '#1c1c1f' : '#f3f3f5',
      titleBarStyle: 'hidden',
      titleBarOverlay: this.overlayColors(),
    });
    this.chrome = new WebContentsView({ webPreferences: webPreferencesFor('internal', services, this) });
    this.chrome.setBackgroundColor('#00000000');
    this.win.contentView.addChildView(this.chrome);
    services.windows.registerChrome(this.chrome.webContents.id, this);
    this.wireChrome(this.chrome.webContents);
    void this.chrome.webContents.loadURL(`${BRANDING.internalScheme}://${CHROME_HOST}/${this.isOnion ? '?private=1&onion=1' : this.isPrivate ? '?private=1' : ''}`);

    this.win.on('resize', () => this.layout());
    for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) {
      this.win.on(event as 'maximize', () => {
        this.layout();
        this.scheduleStatePush();
      });
    }
    this.win.on('focus', () => {
      services.windows.lastFocused = this;
      this.activeTab?.webContents?.focus();
    });
    this.win.on('close', () => {
      if (this.closing) return;
      this.closing = true;
      services.windows.onWindowClosing(this);
      for (const tab of [...this.tabs]) tab.destroy();
      this.tabs = [];
      this.activeTab = null;
      services.windows.unregisterChrome(this.chrome.webContents.id);
      if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.close({ waitForBeforeUnload: false });
    });
    this.win.on('closed', () => services.windows.onWindowClosed(this));

    if (init.maximized) this.win.maximize();
    let shown = false;
    const show = () => {
      if (shown || this.win.isDestroyed()) return;
      shown = true;
      this.win.show();
    };
    this.chrome.webContents.once('did-finish-load', show);
    setTimeout(show, 1500);

    if (init.restore && init.restore.tabs.length > 0) {
      this.groups = init.restore.groups;
      // Every tab starts asleep; only the one that becomes visible is loaded.
      const created = init.restore.tabs.map((tabInit) => this.createTab({ ...tabInit, discarded: true, activate: false }));
      const active = created[init.restore.activeIndex] ?? created[0];
      if (active) this.activateTab(active);
    } else if (!init.empty) {
      const urls = init.urls?.length ? init.urls : [undefined];
      urls.forEach((url, i) => this.createTab({ url, background: i > 0 }));
    }
    this.layout();
  }

  get isOnion(): boolean {
    return this.scope === 'onion';
  }

  private overlayColors(): { color: string; symbolColor: string; height: number } {
    const dark = nativeTheme.shouldUseDarkColors;
    if (this.isOnion) return { color: '#15302d', symbolColor: '#ffffff', height: 40 };
    if (this.isPrivate) return { color: '#2a2140', symbolColor: '#ffffff', height: 40 };
    return { color: dark ? '#1c1c1f' : '#e7e7eb', symbolColor: dark ? '#f2f2f2' : '#1b1b1f', height: 40 };
  }

  applyTheme(): void {
    if (this.win.isDestroyed()) return;
    try {
      this.win.setTitleBarOverlay(this.overlayColors());
    } catch {
      /* not supported on this platform */
    }
    this.win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1c1c1f' : '#f3f3f5');
  }

  private wireChrome(wc: WebContents): void {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event) => event.preventDefault());
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const id = this.services.windows.matchShortcut(input);
      // Escape, text editing keys etc. belong to the UI itself.
      if (!id || id === 'stop') return;
      if (this.handleShortcut(id, this.activeTab)) event.preventDefault();
    });
  }

  newTabUrl(): string {
    const { startup } = this.services.settings.get();
    return startup.newTabShowsHomepage && startup.homepage ? startup.homepage : internalUrl('newtab');
  }

  // ----------------------------------------------------------------- layout

  private layout(): void {
    if (this.win.isDestroyed()) return;
    const [width = 0, height = 0] = this.win.getContentSize();
    if (this.htmlFullscreen) {
      this.chrome.setVisible(false);
      for (const view of this.attached) view.setBounds({ x: 0, y: 0, width, height });
      return;
    }
    this.chrome.setVisible(true);
    this.chrome.setBounds({ x: 0, y: 0, width, height: this.overlay ? height : Math.min(this.chromeHeight, height) });
    const top = Math.min(this.chromeHeight, height);
    const area = { x: 0, y: top, width, height: Math.max(0, height - top) };
    // Onion windows: "letterboxing" like Tor Browser – the page sees a size rounded down to steps of
    // 200 × 100 px (at most 1400 × 900), centred, so the window size reveals less about the screen.
    if (this.isOnion && this.services.settings.get().onion.letterboxing) {
      const w = Math.min(1400, Math.max(200, Math.floor(area.width / 200) * 200));
      const h = Math.min(900, Math.max(100, Math.floor(area.height / 100) * 100));
      area.x = Math.max(0, Math.floor((width - w) / 2));
      area.y = top + Math.max(0, Math.floor((area.height - h) / 2));
      area.width = Math.min(w, width);
      area.height = Math.min(h, area.height);
    }
    for (const view of this.attached) view.setBounds(area);
  }

  relayout(): void {
    this.layout();
  }

  setLayout(chromeHeight: number, overlay: boolean): void {
    this.chromeHeight = Math.max(40, Math.min(400, Math.round(chromeHeight)));
    this.overlay = overlay;
    this.layout();
  }

  private syncViews(): void {
    if (this.win.isDestroyed()) return;
    const desired: View[] = [];
    const tab = this.activeTab;
    if (tab?.view) desired.push(tab.view);
    if (tab?.interstitial) desired.push(tab.interstitial.view);
    for (const view of this.attached) if (!desired.includes(view)) this.win.contentView.removeChildView(view);
    for (const view of desired) this.win.contentView.addChildView(view);
    // The browser chrome always stays on top so dropdowns can overlap the page.
    this.win.contentView.addChildView(this.chrome);
    this.attached = desired;
    this.layout();
  }

  detachView(view: View): void {
    const index = this.attached.indexOf(view);
    if (index === -1 || this.win.isDestroyed()) return;
    this.attached.splice(index, 1);
    this.win.contentView.removeChildView(view);
  }

  onTabViewChanged(tab: Tab): void {
    if (tab === this.activeTab) this.syncViews();
    this.scheduleStatePush();
  }

  setHtmlFullscreen(on: boolean): void {
    if (this.htmlFullscreen === on) return;
    this.htmlFullscreen = on;
    if (on) {
      this.wasFullscreenBeforeHtml = this.win.isFullScreen();
      this.win.setFullScreen(true);
    } else if (!this.wasFullscreenBeforeHtml) {
      this.win.setFullScreen(false);
    }
    this.layout();
    this.scheduleStatePush();
  }

  toggleFullscreen(): void {
    this.win.setFullScreen(!this.win.isFullScreen());
  }

  // ----------------------------------------------------------------- tabs

  createTab(init: TabInit & { background?: boolean; index?: number; openerTab?: Tab; activate?: boolean }): Tab {
    const tab = new Tab(this.services, this, init);
    let index = init.index ?? this.tabs.length;
    if (init.index === undefined && init.openerTab) index = this.tabs.indexOf(init.openerTab) + 1;
    else if (init.index === undefined && this.activeTab && this.services.settings.get().tabs.openNewTabNextToCurrent) index = this.tabs.indexOf(this.activeTab) + 1;
    if (init.openerTab?.groupId && tab.groupId === null) tab.groupId = init.openerTab.groupId;
    this.tabs.splice(Math.max(0, Math.min(index, this.tabs.length)), 0, tab);
    this.normalizeOrder();
    if (init.activate !== false && (!init.background || !this.activeTab)) this.activateTab(tab);
    this.scheduleStatePush();
    this.services.windows.markSessionDirty();
    return tab;
  }

  /** Takes over a tab that was detached from another window of the same kind. */
  adoptTab(tab: Tab): void {
    tab.window = this;
    this.tabs.push(tab);
    tab.groupId = null;
    this.normalizeOrder();
    this.activateTab(tab);
  }

  /** Removes a tab without destroying it (for moving between windows). */
  releaseTab(tab: Tab): void {
    const index = this.tabs.indexOf(tab);
    if (index === -1) return;
    this.tabs.splice(index, 1);
    if (tab.view) this.detachView(tab.view);
    if (tab.interstitial) this.detachView(tab.interstitial.view);
    if (this.activeTab === tab) {
      this.activeTab = null;
      const next = this.tabs[Math.min(index, this.tabs.length - 1)];
      if (next) this.activateTab(next);
    }
    if (this.tabs.length === 0) this.win.close();
    this.scheduleStatePush();
  }

  activateTab(tab: Tab): void {
    if (!this.tabs.includes(tab)) return;
    this.activeTab = tab;
    tab.lastActiveAt = Date.now();
    tab.ensureLoaded();
    tab.refreshStalePreferences();
    this.syncViews();
    if (tab.url && tab.url !== internalUrl('newtab')) tab.webContents?.focus();
    else this.focusAddressBar();
    this.scheduleStatePush();
    this.services.windows.markSessionDirty();
  }

  closeTab(tab: Tab): void {
    const index = this.tabs.indexOf(tab);
    if (index === -1) return;
    if (tab.url && !isInternalUrl(tab.url) && isHttpUrl(tab.url)) {
      this.closedTabs.push({ url: tab.url, title: tab.title, index, pinned: tab.pinned, groupId: tab.groupId });
      if (this.closedTabs.length > MAX_CLOSED_TABS) this.closedTabs.shift();
    }
    this.tabs.splice(index, 1);
    const wasActive = this.activeTab === tab;
    tab.destroy();
    this.pruneGroups();
    if (this.tabs.length === 0) {
      this.activeTab = null;
      this.win.close();
      return;
    }
    if (wasActive) this.activateTab(this.tabs[Math.min(index, this.tabs.length - 1)]!);
    this.scheduleStatePush();
    this.services.windows.markSessionDirty();
  }

  reopenClosedTab(): void {
    const closed = this.closedTabs.pop();
    if (!closed) return;
    this.createTab({ url: closed.url, title: closed.title, pinned: closed.pinned, groupId: this.groups.some((g) => g.id === closed.groupId) ? closed.groupId : null, index: closed.index });
  }

  duplicateTab(tab: Tab): void {
    if (tab.url) this.createTab({ url: tab.url, groupId: tab.groupId, index: this.tabs.indexOf(tab) + 1 });
  }

  setPinned(tab: Tab, pinned: boolean): void {
    tab.pinned = pinned;
    if (pinned) tab.groupId = null;
    this.normalizeOrder();
    this.pruneGroups();
    this.scheduleStatePush();
    this.services.windows.markSessionDirty();
  }

  moveTab(tab: Tab, index: number): void {
    const from = this.tabs.indexOf(tab);
    if (from === -1) return;
    this.tabs.splice(from, 1);
    this.tabs.splice(Math.max(0, Math.min(index, this.tabs.length)), 0, tab);
    this.normalizeOrder();
    this.scheduleStatePush();
    this.services.windows.markSessionDirty();
  }

  /** Pinned tabs always come first; relative order is otherwise kept. */
  private normalizeOrder(): void {
    this.tabs = [...this.tabs.filter((t) => t.pinned), ...this.tabs.filter((t) => !t.pinned)];
  }

  cycleTab(delta: number): void {
    if (this.tabs.length < 2 || !this.activeTab) return;
    const index = (this.tabs.indexOf(this.activeTab) + delta + this.tabs.length) % this.tabs.length;
    this.activateTab(this.tabs[index]!);
  }

  // ----------------------------------------------------------------- groups

  saveGroup(id: string | null, name: string, color: string): string {
    const safeColor: GroupColor = (GROUP_COLORS as readonly string[]).includes(color) ? (color as GroupColor) : 'grey';
    const safeName = name.trim().slice(0, 40) || menuText(this.services, 'menu.groupDefaultName' as keyof typeof MENU_STRINGS);
    const existing = id ? this.groups.find((g) => g.id === id) : undefined;
    if (existing) {
      existing.name = safeName;
      existing.color = safeColor;
      this.scheduleStatePush();
      return existing.id;
    }
    const group: TabGroup = { id: `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, name: safeName, color: safeColor };
    this.groups.push(group);
    this.scheduleStatePush();
    return group.id;
  }

  setTabGroup(tab: Tab, groupId: string | null): void {
    if (groupId !== null && !this.groups.some((g) => g.id === groupId)) return;
    if (tab.pinned && groupId !== null) return;
    tab.groupId = groupId;
    if (groupId !== null) {
      // Keep members of a group next to each other.
      const others = this.tabs.filter((t) => t !== tab);
      const lastMember = others.map((t) => t.groupId).lastIndexOf(groupId);
      this.tabs = others;
      this.tabs.splice(lastMember === -1 ? others.length : lastMember + 1, 0, tab);
      this.normalizeOrder();
    }
    this.pruneGroups();
    this.scheduleStatePush();
    this.services.windows.markSessionDirty();
  }

  removeGroup(groupId: string): void {
    for (const tab of this.tabs) if (tab.groupId === groupId) tab.groupId = null;
    this.groups = this.groups.filter((g) => g.id !== groupId);
    this.scheduleStatePush();
  }

  private pruneGroups(): void {
    this.groups = this.groups.filter((g) => this.tabs.some((t) => t.groupId === g.id));
  }

  // ----------------------------------------------------------------- commands

  openInternalPage(page: InternalPage, params?: Record<string, string>): void {
    const url = internalUrl(page, params);
    const base = internalUrl(page);
    const existing = this.tabs.find((t) => t.url.startsWith(base));
    if (existing) {
      if (params) existing.loadUrl(url);
      this.activateTab(existing);
    } else if (this.activeTab && this.activeTab.url === internalUrl('newtab')) {
      this.activeTab.loadUrl(url);
    } else {
      this.createTab({ url });
    }
  }

  focusAddressBar(): void {
    if (this.chrome.webContents.isDestroyed()) return;
    this.chrome.webContents.focus();
    this.sendToChrome('ui-command', 'focus-address');
  }

  /** Returns true when the shortcut was consumed. */
  handleShortcut(id: string, tab: Tab | null): boolean {
    const windows = this.services.windows;
    const tabNumber = /^tab-(\d)$/.exec(id);
    if (tabNumber) {
      const n = Number(tabNumber[1]);
      const target = n === 9 ? this.tabs[this.tabs.length - 1] : this.tabs[n - 1];
      if (target) this.activateTab(target);
      return true;
    }
    switch (id) {
      case 'new-tab': this.createTab({}); return true;
      case 'close-tab': if (tab) this.closeTab(tab); return true;
      case 'reopen-tab': this.reopenClosedTab(); return true;
      case 'new-window': windows.createWindow({ isPrivate: false }); return true;
      case 'new-private-window': windows.createWindow({ isPrivate: true }); return true;
      case 'new-onion-window': this.services.onion.newWindow(); return true;
      case 'next-tab': this.cycleTab(1); return true;
      case 'prev-tab': this.cycleTab(-1); return true;
      case 'focus-address': case 'focus-address-alt': this.focusAddressBar(); return true;
      case 'reload': case 'reload-f5': tab?.reload(); return true;
      case 'hard-reload': tab?.reload(true); return true;
      case 'back': tab?.goBack(); return true;
      case 'forward': tab?.goForward(); return true;
      case 'home': {
        const home = this.services.settings.get().startup.homepage;
        tab?.loadUrl(home || internalUrl('newtab'));
        return true;
      }
      case 'find': this.chrome.webContents.focus(); this.sendToChrome('ui-command', 'open-find'); return true;
      case 'zoom-in': case 'zoom-in-alt': tab?.setZoom('in'); return true;
      case 'zoom-out': tab?.setZoom('out'); return true;
      case 'zoom-reset': tab?.setZoom('reset'); return true;
      case 'fullscreen': this.toggleFullscreen(); return true;
      case 'print': tab?.webContents?.print({}); return true;
      case 'bookmark': this.sendToChrome('ui-command', 'bookmark-current'); return true;
      case 'bookmarks': this.openInternalPage('bookmarks'); return true;
      case 'toggle-bookmarks-bar': {
        const s = this.services.settings.get();
        this.services.updateSettings({ ...s, appearance: { ...s.appearance, showBookmarksBar: !s.appearance.showBookmarksBar } });
        return true;
      }
      case 'history': this.openInternalPage('history'); return true;
      case 'downloads': this.openInternalPage('downloads'); return true;
      case 'task-manager': this.openInternalPage('tasks'); return true;
      case 'settings': this.openInternalPage('settings'); return true;
      case 'clear-data': this.openInternalPage('settings', { section: 'cookies' }); return true;
      case 'devtools': case 'devtools-alt':
        if (tab?.kind === 'web') tab.webContents?.toggleDevTools();
        return true;
      default: return false;
    }
  }

  runTabCommand(tab: Tab, command: string): void {
    switch (command) {
      case 'back': tab.goBack(); break;
      case 'forward': tab.goForward(); break;
      case 'reload': tab.reload(); break;
      case 'hard-reload': tab.reload(true); break;
      case 'stop': tab.stop(); break;
      case 'duplicate': this.duplicateTab(tab); break;
      case 'pin': this.setPinned(tab, true); break;
      case 'unpin': this.setPinned(tab, false); break;
      case 'mute': tab.setMuted(true); break;
      case 'unmute': tab.setMuted(false); break;
      case 'zoom-in': tab.setZoom('in'); break;
      case 'zoom-out': tab.setZoom('out'); break;
      case 'zoom-reset': tab.setZoom('reset'); break;
      case 'print': tab.webContents?.print({}); break;
      case 'save-pdf': void savePdf(this.services, tab); break;
      case 'move-to-new-window': this.services.windows.moveTabToNewWindow(tab); break;
      case 'devtools': if (tab.kind === 'web') tab.webContents?.toggleDevTools(); break;
      case 'home': this.handleShortcut('home', tab); break;
    }
  }

  showAppMenu(): void {
    showAppMenu(this.services, this);
  }

  // ----------------------------------------------------------------- state

  sendToChrome<E extends BrowserEventName>(event: E, payload: BrowserEvents[E]): void {
    this.services.windows.sendEvent(this.chrome.webContents, event, payload);
  }

  getState(): WindowState {
    return {
      id: this.id,
      private: this.isPrivate,
      onion: this.isOnion,
      tabs: this.tabs.map((t) => t.toState()),
      activeTabId: this.activeTab?.id ?? null,
      groups: this.groups,
      maximized: this.win.isMaximized(),
      fullscreen: this.win.isFullScreen(),
      platform: process.platform,
    };
  }

  scheduleStatePush(): void {
    if (this.pushTimer || this.closing) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      if (this.closing || this.win.isDestroyed()) return;
      this.sendToChrome('window-state', this.getState());
      const title = this.activeTab?.title;
      this.win.setTitle(title ? `${title} – ${BRANDING.productName}` : BRANDING.productName);
    }, 16);
  }
}
