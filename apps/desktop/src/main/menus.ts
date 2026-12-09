import { app, clipboard, dialog, Menu, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron';
import { writeFile } from 'node:fs/promises';
import { BRANDING, GROUP_COLORS, MENU_STRINGS, hostnameOf, internalUrl, isHttpUrl, resolveLanguage, resolveSearchEngine, translate } from '@browser/shared';
import { isSavableResourceUrl } from '@browser/security-engine';
import type { BrowserWindowController } from './browser-window.js';
import type { Services } from './services.js';
import type { Tab } from './tab.js';

export function menuText(services: Services, key: keyof typeof MENU_STRINGS, vars?: Record<string, string | number>): string {
  return translate(MENU_STRINGS, resolveLanguage(services.settings.get().general.language, app.getLocale()), key, vars);
}

export async function savePdf(services: Services, tab: Tab): Promise<void> {
  const wc = tab.webContents;
  if (!wc) return;
  const name = (tab.title || 'page').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80);
  const result = await dialog.showSaveDialog(tab.window.win, {
    defaultPath: `${name}.pdf`,
    filters: [{ name: menuText(services, 'dialog.pdfFilter'), extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return;
  const data = await wc.printToPDF({ printBackground: true });
  await writeFile(result.filePath, data);
}

export function showPageContextMenu(services: Services, tab: Tab, params: ContextMenuParams, internal: boolean): void {
  const wc = tab.webContents;
  if (!wc) return;
  const t = (key: keyof typeof MENU_STRINGS, vars?: Record<string, string | number>) => menuText(services, key, vars);
  const items: MenuItemConstructorOptions[] = [];
  const window = tab.window;

  if (!internal && params.linkURL && isHttpUrl(params.linkURL)) {
    const link = params.linkURL;
    items.push(
      { label: t('menu.openLinkTab'), click: () => window.createTab({ url: link, background: true, openerTab: tab }) },
      // A new window of the same kind: a link from an Onion window never ends up outside Tor.
      { label: t('menu.openLinkWindow'), click: () => services.windows.createWindow({ isPrivate: window.isPrivate, onion: window.isOnion, urls: [link] }) },
      ...(window.isOnion
        ? []
        : [
            { label: t('menu.openLinkPrivate'), click: () => services.windows.createWindow({ isPrivate: true, urls: [link] }) },
            { label: t('menu.openLinkOnion'), click: () => services.onion.newWindow(link) },
          ]),
      { label: t('menu.copyLink'), click: () => clipboard.writeText(link) },
      { type: 'separator' },
    );
  }
  if (!internal && params.mediaType === 'image' && params.srcURL) {
    const src = params.srcURL;
    if (isHttpUrl(src)) items.push({ label: t('menu.openImageTab'), click: () => window.createTab({ url: src, openerTab: tab }) });
    // Only addresses a page may legitimately have us download (never file: or other schemes).
    if (isSavableResourceUrl(src)) items.push({ label: t('menu.saveImage'), click: () => wc.downloadURL(src) });
    items.push(
      { label: t('menu.copyImage'), click: () => wc.copyImageAt(params.x, params.y) },
      { label: t('menu.copyImageAddress'), click: () => clipboard.writeText(src) },
      { type: 'separator' },
    );
  }
  if (params.isEditable) {
    items.push(
      { label: t('menu.undo'), enabled: params.editFlags.canUndo, click: () => wc.undo() },
      { label: t('menu.redo'), enabled: params.editFlags.canRedo, click: () => wc.redo() },
      { type: 'separator' },
      { label: t('menu.cut'), enabled: params.editFlags.canCut, click: () => wc.cut() },
      { label: t('menu.copy'), enabled: params.editFlags.canCopy, click: () => wc.copy() },
      { label: t('menu.paste'), enabled: params.editFlags.canPaste, click: () => wc.paste() },
      { label: t('menu.selectAll'), enabled: params.editFlags.canSelectAll, click: () => wc.selectAll() },
      { type: 'separator' },
    );
  } else if (params.selectionText.trim()) {
    const text = params.selectionText.trim();
    const engine = resolveSearchEngine(services.settings.get());
    items.push({ label: t('menu.copy'), click: () => wc.copy() });
    if (!internal) {
      items.push({
        label: t('menu.searchFor', { engine: engine.name, text: text.length > 30 ? `${text.slice(0, 30)}…` : text }),
        click: () => window.createTab({ url: engine.url.replace('%s', encodeURIComponent(text.slice(0, 500))), openerTab: tab }),
      });
    }
    items.push({ type: 'separator' });
  }
  if (!internal && items.length === 0) {
    items.push(
      { label: t('menu.back'), enabled: wc.navigationHistory.canGoBack(), click: () => tab.goBack() },
      { label: t('menu.forward'), enabled: wc.navigationHistory.canGoForward(), click: () => tab.goForward() },
      { label: t('menu.reload'), click: () => tab.reload() },
      { type: 'separator' },
    );
    const colors = tab.pageColorsFor(tab.url);
    const host = hostnameOf(tab.url);
    if (colors && host) {
      items.push(
        {
          label: colors === 'dark' ? t('menu.pageOwnColors') : t('menu.pageDark'),
          click: () => {
            const current = { ...services.siteSettings.get(host) };
            if (colors === 'dark') current.darkMode = false;
            else delete current.darkMode;
            services.siteSettings.set(host, current);
            services.windows.refreshPageColors(host);
          },
        },
        { type: 'separator' },
      );
    }
    items.push(
      { label: t('menu.print'), click: () => wc.print({}) },
      { label: t('menu.savePdf'), click: () => void savePdf(services, tab) },
      { type: 'separator' },
    );
  }
  if (!internal) items.push({ label: t('menu.devtools'), click: () => wc.inspectElement(params.x, params.y) });
  while (items.length && items[items.length - 1]!.type === 'separator') items.pop();
  if (items.length === 0) return;
  Menu.buildFromTemplate(items).popup({ window: window.win });
}

export function showTabMenu(services: Services, window: BrowserWindowController, tab: Tab): void {
  const t = (key: keyof typeof MENU_STRINGS, vars?: Record<string, string | number>) => menuText(services, key, vars);
  const index = window.tabs.indexOf(tab);
  const groupItems: MenuItemConstructorOptions[] = [
    {
      label: t('menu.groupNew'),
      click: () => {
        const id = window.saveGroup(null, `${t('menu.groupDefaultName')} ${window.groups.length + 1}`, GROUP_COLORS[(window.groups.length + 1) % GROUP_COLORS.length]!);
        window.setTabGroup(tab, id);
      },
    },
    ...window.groups.map((g): MenuItemConstructorOptions => ({ label: g.name, type: 'radio', checked: tab.groupId === g.id, click: () => window.setTabGroup(tab, g.id) })),
  ];
  if (tab.groupId) groupItems.push({ type: 'separator' }, { label: t('menu.groupRemove'), click: () => window.setTabGroup(tab, null) });
  const template: MenuItemConstructorOptions[] = [
    { label: t('menu.newTab'), click: () => window.createTab({ index: index + 1 }) },
    { type: 'separator' },
    { label: t('menu.reload'), click: () => tab.reload() },
    { label: t('menu.duplicate'), click: () => window.duplicateTab(tab) },
    { label: tab.pinned ? t('menu.unpin') : t('menu.pin'), click: () => window.setPinned(tab, !tab.pinned) },
    { label: tab.muted ? t('menu.unmute') : t('menu.mute'), click: () => tab.setMuted(!tab.muted) },
    { label: t('menu.group'), submenu: groupItems },
    { label: t('menu.moveToWindow'), enabled: window.tabs.length > 1, click: () => services.windows.moveTabToNewWindow(tab) },
    { label: t('menu.hibernate'), enabled: tab !== window.activeTab && tab.canHibernate(), click: () => tab.discard() },
    { type: 'separator' },
    { label: t('menu.closeTab'), click: () => window.closeTab(tab) },
    { label: t('menu.closeOthers'), enabled: window.tabs.length > 1, click: () => window.tabs.filter((x) => x !== tab && !x.pinned).forEach((x) => window.closeTab(x)) },
    { label: t('menu.closeRight'), enabled: index < window.tabs.length - 1, click: () => window.tabs.slice(index + 1).filter((x) => !x.pinned).forEach((x) => window.closeTab(x)) },
    { label: t('menu.reopen'), enabled: window.closedTabs.length > 0, click: () => window.reopenClosedTab() },
  ];
  Menu.buildFromTemplate(template).popup({ window: window.win });
}

export function showAppMenu(services: Services, window: BrowserWindowController): void {
  const t = (key: keyof typeof MENU_STRINGS, vars?: Record<string, string | number>) => menuText(services, key, vars);
  const tab = window.activeTab;
  const open = (page: Parameters<typeof internalUrl>[0]) => () => window.openInternalPage(page);
  const template: MenuItemConstructorOptions[] = [
    { label: t('menu.newTab'), accelerator: 'Ctrl+T', registerAccelerator: false, click: () => window.createTab({}) },
    { label: t('menu.newWindow'), accelerator: 'Ctrl+N', registerAccelerator: false, click: () => services.windows.createWindow({ isPrivate: false }) },
    { label: t('menu.newPrivateWindow'), accelerator: 'Ctrl+Shift+N', registerAccelerator: false, click: () => services.windows.createWindow({ isPrivate: true }) },
    { label: t('menu.newOnionWindow'), accelerator: 'Alt+Shift+N', registerAccelerator: false, click: () => services.onion.newWindow() },
    { label: t('menu.onionPanel'), click: open('onion') },
    { type: 'separator' },
    { label: t('menu.bookmarks'), accelerator: 'Ctrl+Shift+O', registerAccelerator: false, click: open('bookmarks') },
    { label: t('menu.history'), accelerator: 'Ctrl+H', registerAccelerator: false, click: open('history') },
    { label: t('menu.downloads'), accelerator: 'Ctrl+J', registerAccelerator: false, click: open('downloads') },
    { type: 'separator' },
    {
      label: t('menu.zoom'),
      submenu: [
        { label: t('menu.zoomIn'), accelerator: 'Ctrl+Plus', registerAccelerator: false, click: () => tab?.setZoom('in') },
        { label: t('menu.zoomOut'), accelerator: 'Ctrl+-', registerAccelerator: false, click: () => tab?.setZoom('out') },
        { label: t('menu.zoomReset', { percent: tab?.toState().zoomPercent ?? 100 }), accelerator: 'Ctrl+0', registerAccelerator: false, click: () => tab?.setZoom('reset') },
      ],
    },
    { label: t('menu.fullscreen'), accelerator: 'F11', registerAccelerator: false, click: () => window.toggleFullscreen() },
    { label: t('menu.find'), accelerator: 'Ctrl+F', registerAccelerator: false, click: () => window.sendToChrome('ui-command', 'open-find') },
    { label: t('menu.print'), accelerator: 'Ctrl+P', registerAccelerator: false, enabled: !!tab?.webContents, click: () => tab?.webContents?.print({}) },
    { label: t('menu.savePdf'), enabled: !!tab?.webContents, click: () => tab && void savePdf(services, tab) },
    { type: 'separator' },
    { label: t('menu.protection'), click: open('protection') },
    { label: t('menu.tasks'), accelerator: 'Shift+Esc', registerAccelerator: false, click: open('tasks') },
    { label: t('menu.settings'), accelerator: 'Ctrl+,', registerAccelerator: false, click: open('settings') },
    { label: t('menu.about', { name: BRANDING.productName }), click: open('about') },
    { type: 'separator' },
    { label: t('menu.quit'), click: () => app.quit() },
  ];
  const [width] = window.win.getContentSize();
  Menu.buildFromTemplate(template).popup({ window: window.win, x: Math.max(0, (width ?? 300) - 290), y: 78 });
}

export function showBookmarkMenu(services: Services, window: BrowserWindowController, bookmarkId: number): void {
  const node = services.bookmarks.get(bookmarkId);
  if (!node) return;
  const t = (key: keyof typeof MENU_STRINGS) => menuText(services, key);
  const template: MenuItemConstructorOptions[] = [];
  if (node.type === 'url' && node.url) {
    const url = node.url;
    template.push({ label: t('menu.bookmarkOpen'), click: () => window.createTab({ url }) });
  }
  template.push(
    { label: t('menu.bookmarkManage'), click: () => window.openInternalPage('bookmarks') },
    { type: 'separator' },
    {
      label: t('menu.bookmarkDelete'),
      click: () => {
        services.bookmarks.remove(bookmarkId);
        services.windows.broadcast('bookmarks-changed', null);
      },
    },
  );
  Menu.buildFromTemplate(template).popup({ window: window.win });
}
