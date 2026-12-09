export type Language = 'de' | 'en';

export function resolveLanguage(setting: 'system' | 'de' | 'en', systemLocale: string): Language {
  if (setting === 'de' || setting === 'en') return setting;
  return systemLocale.toLowerCase().startsWith('de') ? 'de' : 'en';
}

export type Dictionary = Record<string, readonly [de: string, en: string]>;

/** Looks up `key`; `{name}` placeholders are replaced from `vars`. Unknown keys are returned as-is so they are easy to spot. */
export function translate(dict: Dictionary, lang: Language, key: string, vars?: Record<string, string | number>): string {
  const entry = Object.hasOwn(dict, key) ? dict[key] : undefined;
  let text = entry ? entry[lang === 'de' ? 0 : 1] : key;
  if (vars) for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

/** Strings used by native menus and dialogs of the main process. UI strings live in @browser/ui. */
export const MENU_STRINGS = {
  // Tab titles of warning pages: say what happened, not just where.
  'interstitial.title.dangerous': ['Warnung: gefährliche Seite – {host}', 'Warning: dangerous site – {host}'],
  'interstitial.title.lookalike': ['Warnung: täuschend ähnliche Adresse – {host}', 'Warning: look-alike address – {host}'],
  'interstitial.title.certificate': ['Unsichere Verbindung – {host}', 'Connection not secure – {host}'],
  'interstitial.title.http': ['Keine sichere Verbindung möglich – {host}', 'No secure connection available – {host}'],
  'interstitial.title.network': ['Seite nicht erreichbar – {host}', 'Site cannot be reached – {host}'],
  'interstitial.title.proxy': ['Proxy nicht erreichbar – {host}', 'Proxy cannot be reached – {host}'],
  'interstitial.title.crash': ['Seite abgestürzt – {host}', 'Page crashed – {host}'],
  'interstitial.title.blocked-ad-redirect': ['Werbe-Weiterleitung blockiert – {host}', 'Ad redirect blocked – {host}'],
  'interstitial.title.onion-only': ['Onion-Adresse – {host}', 'Onion address – {host}'],
  'interstitial.title.onion-offline': ['Tor nicht verbunden – {host}', 'Tor not connected – {host}'],
  'menu.newTab': ['Neuer Tab', 'New tab'],
  'menu.newWindow': ['Neues Fenster', 'New window'],
  'menu.newPrivateWindow': ['Neues privates Fenster', 'New private window'],
  'menu.bookmarks': ['Lesezeichen', 'Bookmarks'],
  'menu.history': ['Verlauf', 'History'],
  'menu.downloads': ['Downloads', 'Downloads'],
  'menu.zoom': ['Zoom', 'Zoom'],
  'menu.zoomIn': ['Vergrössern', 'Zoom in'],
  'menu.zoomOut': ['Verkleinern', 'Zoom out'],
  'menu.zoomReset': ['Zurücksetzen ({percent} %)', 'Reset ({percent} %)'],
  'menu.print': ['Drucken…', 'Print…'],
  'menu.savePdf': ['Als PDF speichern…', 'Save as PDF…'],
  'menu.find': ['Auf Seite suchen…', 'Find in page…'],
  'menu.fullscreen': ['Vollbild', 'Full screen'],
  'menu.protection': ['Schutz-Kontrollzentrum', 'Protection centre'],
  'menu.tasks': ['Taskmanager', 'Task manager'],
  'menu.settings': ['Einstellungen', 'Settings'],
  'menu.about': ['Über {name}', 'About {name}'],
  'menu.quit': ['Beenden', 'Quit'],
  'menu.devtools': ['Element untersuchen', 'Inspect element'],
  'menu.back': ['Zurück', 'Back'],
  'menu.forward': ['Vorwärts', 'Forward'],
  'menu.reload': ['Neu laden', 'Reload'],
  'menu.openLinkTab': ['Link in neuem Tab öffnen', 'Open link in new tab'],
  'menu.openLinkWindow': ['Link in neuem Fenster öffnen', 'Open link in new window'],
  'menu.openLinkPrivate': ['Link in privatem Fenster öffnen', 'Open link in private window'],
  'menu.copyLink': ['Linkadresse kopieren', 'Copy link address'],
  'menu.pageOwnColors': ['Webseite in eigenen Farben zeigen', 'Show site in its own colours'],
  'menu.pageDark': ['Webseite dunkel zeigen', 'Show site dark'],
  'menu.openImageTab': ['Bild in neuem Tab öffnen', 'Open image in new tab'],
  'menu.saveImage': ['Bild speichern unter…', 'Save image as…'],
  'menu.copyImage': ['Bild kopieren', 'Copy image'],
  'menu.copyImageAddress': ['Bildadresse kopieren', 'Copy image address'],
  'menu.undo': ['Rückgängig', 'Undo'],
  'menu.redo': ['Wiederholen', 'Redo'],
  'menu.cut': ['Ausschneiden', 'Cut'],
  'menu.copy': ['Kopieren', 'Copy'],
  'menu.paste': ['Einfügen', 'Paste'],
  'menu.selectAll': ['Alles auswählen', 'Select all'],
  'menu.searchFor': ['Mit {engine} nach «{text}» suchen', 'Search {engine} for “{text}”'],
  'menu.duplicate': ['Tab duplizieren', 'Duplicate tab'],
  'menu.pin': ['Tab anheften', 'Pin tab'],
  'menu.unpin': ['Tab lösen', 'Unpin tab'],
  'menu.mute': ['Tab stummschalten', 'Mute tab'],
  'menu.unmute': ['Stummschaltung aufheben', 'Unmute tab'],
  'menu.group': ['Zu Gruppe hinzufügen', 'Add to group'],
  'menu.groupNew': ['Neue Gruppe', 'New group'],
  'menu.groupRemove': ['Aus Gruppe entfernen', 'Remove from group'],
  'menu.groupDefaultName': ['Gruppe', 'Group'],
  'menu.moveToWindow': ['In neues Fenster verschieben', 'Move to new window'],
  'menu.closeTab': ['Tab schliessen', 'Close tab'],
  'menu.closeOthers': ['Andere Tabs schliessen', 'Close other tabs'],
  'menu.closeRight': ['Tabs rechts schliessen', 'Close tabs to the right'],
  'menu.reopen': ['Geschlossenen Tab wiederherstellen', 'Reopen closed tab'],
  'menu.hibernate': ['Tab in Ruhezustand versetzen', 'Hibernate tab'],
  'menu.bookmarkOpen': ['In neuem Tab öffnen', 'Open in new tab'],
  'menu.bookmarkDelete': ['Löschen', 'Delete'],
  'menu.bookmarkManage': ['Lesezeichen verwalten', 'Manage bookmarks'],
  'dialog.pdfFilter': ['PDF-Dokument', 'PDF document'],
  'dialog.htmlFilter': ['HTML-Datei', 'HTML file'],
  'dialog.jsonFilter': ['JSON-Datei', 'JSON file'],
  'dialog.textFilter': ['Filterliste (Text)', 'Filter list (text)'],
  'dialog.chooseDownloadDir': ['Download-Ordner wählen', 'Choose download folder'],
  'dialog.resetTitle': ['Browser vollständig zurücksetzen?', 'Reset the browser completely?'],
  'dialog.resetDetail': [
    'Einstellungen, Lesezeichen, Verlauf, Cookies, Webseitendaten und Filterlisten werden gelöscht. Der Browser wird neu gestartet.',
    'Settings, bookmarks, history, cookies, site data and filter lists will be deleted. The browser will restart.',
  ],
  'dialog.reset': ['Zurücksetzen', 'Reset'],
  'dialog.cancel': ['Abbrechen', 'Cancel'],
  'dialog.privateSuffix': ['Privat', 'Private'],
  'dialog.onionSuffix': ['Onion – über Tor', 'Onion – via Tor'],
  'menu.newOnionWindow': ['Neues Onion-Fenster (Tor)', 'New Onion window (Tor)'],
  'menu.onionPanel': ['OpenNull Onion…', 'OpenNull Onion…'],
  'menu.openLinkOnion': ['Link in Onion-Fenster öffnen', 'Open link in Onion window'],
} as const satisfies Dictionary;
