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
| @duckduckgo/autoconsent (Code und Regeln) | 18.19.0 | MPL-2.0 | Cookie-Dialoge ablehnen; unverändert, Quelltext: https://github.com/duckduckgo/autoconsent |
| React, React DOM, scheduler | 19.3.1 / 0.28.0 | MIT | Oberfläche |
| Tor (`tor.exe`, Tor Expert Bundle 16.0.4) | 0.4.9.18 | BSD-3-Clause (Tor); dieser Windows-Build meldet sich als GPL-3.0-lizenziert; enthält OpenSSL (Apache-2.0), Libevent (BSD-3-Clause), zlib (zlib) | OpenNull Onion; unverändert vom Tor Project, Signatur geprüft (siehe [docs/ONION.md](docs/ONION.md)) |
| GeoIP-Daten des Tor Expert Bundle | 16.0.4 | wie Tor | Länderzuordnung in Tor |

Die Icons der Oberfläche sind für dieses Projekt gezeichnet.

Die vollständigen Lizenztexte der eingebauten npm-Pakete schreibt der Build automatisch nach
`resources/licenses/THIRD_PARTY_LICENSES.txt` (aus den Modulen, die die Bundler tatsächlich verwendet haben;
fehlt bei einem Paket der Lizenztext, bricht der Build ab). Electron und Chromium liefern ihre Texte selbst mit:
`LICENSE.electron.txt` und `LICENSES.chromium.html` im Programmordner. Die Lizenztexte von Tor und den darin
eingebauten Bibliotheken liegen unter `resources/tor/docs/` (`tor.txt`, `openssl.txt`, `libevent.txt`, `zlib.txt`).
«Tor» und das Zwiebel-Logo sind Marken des Tor Project; OpenNull ist kein Produkt des Tor Project und verwendet das
Logo nicht.

## Nur zum Bauen und Testen

esbuild (MIT), Vite (MIT), @vitejs/plugin-react (MIT), TypeScript (Apache-2.0), Vitest (MIT), electron-builder (MIT)
samt deren Abhängigkeiten. Sie sind nicht Teil der ausgelieferten Anwendung.

## Mitgelieferte und nachgeladene Filterdaten

Seit Version 0.2.0 (Entwicklungsstand) enthält das Installationspaket einen Schnappschuss der Filterlisten
(`resources/baseline/lists/*.txt.gz`, unverändert; ausser den Listen mit «nein» in der Tabelle), die daraus kompilierten Engines und die Scriptlet-Bibliothek
(`dist/assets/scriptlets.json`), damit der Schutz ab dem ersten Start wirkt. Danach lädt der Browser die Listen direkt
bei den Herausgebern nach. Herkunft und SHA-256 jeder Datei stehen in `resources/baseline/manifest.json`.
Lizenzangaben wurden am 7. Dezember 2026 aus den Kopfzeilen der Listen bzw. den Projektseiten übernommen.

| Liste | Herausgeber | Lizenz laut Herausgeber | im Paket |
| --- | --- | --- | --- |
| EasyList, EasyPrivacy, EasyList Germany | The EasyList authors | GPL-3.0 oder CC BY-SA 3.0 | ja |
| EasyList Cookie List | Fanboy / EasyList | CC BY 3.0 | ja |
| uBlock filters (Basis, Privacy, Quick fixes, Unbreak, Badware, Annoyances) | uBlock Origin | GPL-3.0 | ja |
| AdGuard Base, Tracking Protection, URL Tracking, Annoyances | AdGuard | GPL-3.0 | ja |
| Peter Lowe's Ad and tracking server list | Peter Lowe | **unklar**, siehe offene Frage 2 | nein, der Browser lädt sie beim Autor |
| Online Malicious URL Blocklist (URLhaus), Phishing URL Blocklist | malware-filter | MIT / CC0-1.0 | ja |
| Scriptlets und Redirect-Ressourcen (`resources.json`) | uBlock Origin, verteilt über das Ghostery-Adblocker-Repository | GPL-3.0-or-later | ja |
| SponsorBlock-Daten (optional) | SponsorBlock | CC BY-NC-SA 4.0 | nein, nur zur Laufzeit |

## Projektlizenz

Der eigene Code steht seit dem 8. Dezember 2026 unter `GPL-3.0-or-later` ([LICENSE](LICENSE)). Die Lizenz passt zu
den mitgelieferten Scriptlets und Listen (GPL-3.0) und ist mit der Engine (MPL-2.0, Abschnitt 3.3 erlaubt die
Verbindung mit GPL-Code) sowie mit den MIT- und BSD-Komponenten vereinbar. Änderungen an den MPL-Dateien der Engine
bleiben unter MPL-2.0.

## Offene Lizenzfragen

1. **SponsorBlock-Daten** (nicht kommerziell): werden nicht mitgeliefert, nur auf Wunsch des Benutzers abgerufen.
2. **Peter Lowe's Liste.** Die Seite der Liste erlaubt formlos, sie mit anderen Listen zu kombinieren und
   weiterzuverbreiten, nennt aber keine Lizenz. Die allgemeine Lizenzseite des Autors (pgl.yoyo.org/license,
   geprüft am 8. Dezember 2026) verbietet jede Weitergabe, mit der jemand Geld verdient, sagt aber nicht, ob sie für die
   Liste gilt. Deshalb wird sie seit dem 8. Dezember 2026 **nicht mehr mitgeliefert** (`bundle: false` im Katalog):
   Der Browser lädt sie beim ersten Start direkt beim Autor herunter und baut sie dann ein; bis dahin schützen die
   übrigen mitgelieferten Listen (End-to-End-Test «first start: partial-baseline»). Mit einer schriftlichen
   Erlaubnis des Autors könnte sie wieder mitgeliefert werden.
3. **Marken.** «YouTube», «Chrome», «Edge» und andere Namen werden nur beschreibend verwendet.
