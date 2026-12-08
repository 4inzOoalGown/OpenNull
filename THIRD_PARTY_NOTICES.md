# Drittanbieter-Komponenten und Lizenzen

Stand: 8. Dezember 2026. Versionen laut `package-lock.json`.

## Im Programm enthalten

| Komponente | Version | Lizenz | Verwendung |
| --- | --- | --- | --- |
| Electron | 45.6.1 | MIT | Laufzeit |
| Chromium (in Electron) | 156.0.8078.129 | BSD-3-Clause und weitere; vollständige Liste in `LICENSES.chromium.html` im Programmordner | Browser-Engine |
| Node.js (in Electron) | 24.23.0 | MIT | Hauptprozess, enthält SQLite (Public Domain) |
| @ghostery/adblocker | 2.20.3 | MPL-2.0 | Filterengine |
| @ghostery/adblocker-content | 2.20.3 | MPL-2.0 | DOM-Beobachter im Content-Skript |
| @ghostery/adblocker-extended-selectors | 2.20.3 | MPL-2.0 | prozedurale Selektoren |
| @ghostery/url-parser | 1.3.1 | MPL-2.0 | URL-Verarbeitung der Engine |
| @remusao/guess-url-type, small, smaz, smaz-compress, smaz-decompress, trie | 2.1–2.2 | MPL-2.0 | Hilfsbibliotheken der Engine |
| tldts, tldts-experimental, tldts-core | 7.6.6 | MIT | Domain-Zerlegung (Public Suffix List, MPL-2.0) |
| React, React DOM, scheduler | 19.3.1 / 0.28.0 | MIT | Oberfläche |

Die Icons der Oberfläche sind für dieses Projekt gezeichnet.

## Nur zum Bauen und Testen

esbuild (MIT), Vite (MIT), @vitejs/plugin-react (MIT), TypeScript (Apache-2.0), Vitest (MIT), electron-builder (MIT)
samt deren Abhängigkeiten. Sie sind nicht Teil der ausgelieferten Anwendung.

## Zur Laufzeit geladene Daten (nicht im Paket enthalten)

Filterlisten und die Scriptlet-Bibliothek werden vom Browser direkt bei den Herausgebern abgerufen. Das Projekt
verteilt sie nicht weiter. Lizenzangaben wurden am 7. Dezember 2026 aus den Kopfzeilen der Listen bzw. den
Projektseiten übernommen.

| Liste | Herausgeber | Lizenz laut Herausgeber |
| --- | --- | --- |
| EasyList, EasyPrivacy, EasyList Germany | The EasyList authors | GPL-3.0 oder CC BY-SA 3.0 |
| EasyList Cookie List | Fanboy / EasyList | CC BY 3.0 |
| uBlock filters (Basis, Privacy, Quick fixes, Unbreak, Badware, Annoyances) | uBlock Origin | GPL-3.0 |
| AdGuard Base, Tracking Protection, URL Tracking, Annoyances | AdGuard | GPL-3.0 |
| Peter Lowe's Ad and tracking server list | Peter Lowe | siehe pgl.yoyo.org/license – **noch nicht abschliessend geprüft** |
| Online Malicious URL Blocklist (URLhaus), Phishing URL Blocklist | malware-filter | MIT / CC0-1.0 |
| Scriptlets und Redirect-Ressourcen (`resources.json`) | uBlock Origin, verteilt über das Ghostery-Adblocker-Repository | GPL-3.0 |
| SponsorBlock-Daten (optional) | SponsorBlock | CC BY-NC-SA 4.0 |

## Offene Lizenzfragen

1. **Projektlizenz.** Die Engine (MPL-2.0) erlaubt die Kombination mit Code unter anderer Lizenz, verlangt aber die
   Offenlegung von Änderungen an den MPL-Dateien. Der eigene Code ist bisher unlizenziert.
   Naheliegende Kandidaten: MPL-2.0 (passt zur Engine und zu Brave/Firefox) oder GPL-3.0 (passt zu uBlock und den Listen).
2. **Scriptlet-Bibliothek (GPL-3.0).** Sie wird zur Laufzeit als Datei geladen und im Browser des Benutzers ausgeführt,
   nicht mit dem Programm verteilt. Ob das für eine nicht-GPL-Projektlizenz genügt, ist vor einer Veröffentlichung
   rechtlich zu klären. Wird die Datei künftig mitgeliefert (für Schutz ab der ersten Sekunde), spricht das für GPL-3.0.
3. **Peter Lowe's Liste** und **SponsorBlock-Daten** (nicht kommerziell): Bedingungen vor jeder kommerziellen Nutzung prüfen.
4. **Marken.** «YouTube», «Chrome», «Edge» und andere Namen werden nur beschreibend verwendet.
