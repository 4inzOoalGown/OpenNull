# OpenNull

Ein eigenständiger Desktop-Webbrowser auf Chromium-Basis mit fest eingebauter Werbe-, Tracker- und Pop-up-Blockierung.
Es ist keine Erweiterung nötig, der Schutz ist ab dem ersten Start aktiv.

> **Was OpenNull ist – und was nicht.** OpenNull ist ein Browser gegen Werbung und Tracking, mit besonderem Augenmerk
> auf YouTube. Bekannte Sicherheitslücken schliessen wir so gut und so schnell wie möglich – aber kein Browser ist
> 100 % sicher, auch dieser nicht. Werbeblockierung ist ein Wettlauf: Ändert eine Webseite wie YouTube etwas, kann
> Werbung zeitweise wieder durchkommen, bis die Filter nachziehen. OpenNull ist ein kostenloses Freizeitprojekt und wird
> ohne jede Garantie weitergegeben (siehe [LICENSE](LICENSE), Abschnitte 15 und 16). Sicherheitslücken bitte vertraulich
> melden: [SECURITY.md](SECURITY.md).

> **Veröffentlichte Version: 0.1.0 (8. Dezember 2026).** Die Abschnitte «Was funktioniert», «Bekannte Einschränkungen»
> und «Installation» beschreiben diese Version. Der Browser startet, zeigt Webseiten an, blockiert nachweislich Werbung und
> Pop-ups und bestand bei der Veröffentlichung 133 automatisierte Tests. Er ist **noch nicht für den produktiven
> Alltagseinsatz freigegeben**: Die Pakete sind nicht signiert und es gibt kein automatisches Sicherheitsupdate.
> Die bekannten Einschränkungen stehen unten und in [docs/TEST_REPORT.md](docs/TEST_REPORT.md).
>
> Was sich im Entwicklungsbranch `v0.2.0-dev` geändert hat, steht gesondert im Abschnitt
> [Entwicklungsbranch v0.2.0-dev](#entwicklungsbranch-v020-dev). Für diesen Branch gibt es noch keine Version,
> keine Pakete und keine Release-Notizen.

Name, Logo und Design sind vorläufig. Der Produktname steht an genau einer Stelle
([packages/shared/src/branding.ts](packages/shared/src/branding.ts)) und lässt sich dort austauschen.

## Was funktioniert

| Bereich | Umfang |
| --- | --- |
| Werbeblockierung | Netzwerkfilter (vor dem Download), kosmetische Filter inkl. nachgeladener Elemente, prozedurale Filter (`:has-text`, `:upward`, `:remove`), Scriptlets, Redirect-Regeln, `$csp`, `$removeparam` |
| Filterlisten | 17 Listen im Katalog (EasyList, EasyPrivacy, EasyList Germany, uBlock-Listen, AdGuard, Peter Lowe, URLhaus, Phishing), automatische und manuelle Aktualisierung, eigene Listen und Regeln, Rollback, Prüfung manipulierter Dateien |
| YouTube | Eigenes Modul; im Test wurde mit Schutz in 4 von 4 Videos keine Werbung angezeigt. Einschränkung: verzögerter Videostart, siehe unten |
| Pop-ups | Fenster ohne Benutzeraktion, mehrere Fenster pro Klick und Ziele bei Werbenetzwerken werden blockiert; nachträgliche Freigabe im Schild-Menü |
| Datenschutz | Tracking-Parameter, Global Privacy Control, Cookie-Banner automatisch ablehnen (nie zustimmen), Drittanbieter-Cookies (Stufe «Strikt»), WebRTC-IP-Schutz, private Fenster, keine Telemetrie |
| Sicherheit | Sandbox und Prozessisolation, geprüfte IPC, HTTPS bevorzugt, Zertifikatsfehler ohne Umgehung, Listen gegen Schadsoftware und Phishing, Warnung vor täuschend ähnlichen Adressen, Berechtigungsverwaltung, Download-Schutz |
| Browser | Tabs (anheften, stummschalten, gruppieren, verschieben, wiederherstellen, Ruhezustand), mehrere Fenster, Lesezeichen mit Import/Export, Verlauf, Downloads, Seitensuche, Zoom, Vollbild, Drucken, PDF-Export, Sitzungswiederherstellung |
| Oberfläche | Schutz-Kontrollzentrum, Einstellungen mit 18 Bereichen, Taskmanager, helles und dunkles Farbschema, Deutsch und Englisch |

## Bekannte Einschränkungen (ehrlich)

- **YouTube verzögert den Videostart.** Mit Schutz wird keine Werbung gezeigt, aber YouTube lässt das Video erst nach einer
  Wartezeit starten (gemessen 4,6 bis 12,8 Sekunden). Das ist eine serverseitige Gegenmassnahme, die auch die aktuellen
  uBlock-Regeln in dieser Messung nicht aufgehoben haben. Mid-Roll- und Post-Roll-Werbung wurde nicht gemessen.
- **Mehr Speicher und langsamerer Start als Microsoft Edge.** Gemessen: 478 ms gegen 281 ms bis zum Fenster,
  1952 MB gegen 1538 MB mit 20 Tabs. In der Messung war auch kein schnellerer Seitenaufbau durch die Werbeblockierung nachweisbar.
- **Keine signierten Pakete, keine automatischen Updates.** Windows SmartScreen warnt beim Start des Installers.
  Chromium-Sicherheitskorrekturen kommen nur über eine neue, von Hand installierte Version.
- **Kein Widevine-DRM.** Netflix, Disney+, Spotify-Webplayer und ähnliche Dienste spielen keine geschützten Inhalte ab.
- **Google-Anmeldung** kann den Browser als «nicht unterstützt» ablehnen (betrifft alle Electron-basierten Browser).
- **Keine Erweiterungen, kein Passwortmanager, keine Profile, keine Synchronisierung** in dieser Version (siehe [Roadmap](docs/ROADMAP.md)).
- **USB, Bluetooth, HID, serielle Schnittstellen, Dateisystemzugriff und Bildschirmfreigabe** werden immer abgelehnt.
- **Nur Windows 10/11 x64 ist gebaut und getestet.** Linux- und macOS-Ziele sind in der Paketierung vorbereitet, aber ungetestet.
- **HTTP-Basic-Auth-Dialoge** fehlen in 0.1.0; solche Seiten laden nicht. *Im Entwicklungsbranch umgesetzt, siehe unten.*

## Entwicklungsbranch v0.2.0-dev

Dieser Abschnitt gilt **nur für den Branch `v0.2.0-dev`**, nicht für die veröffentlichte Version 0.1.0. Der Branch ist
Arbeitsstand: Die Paketversion lautet weiterhin 0.1.0, es gibt daraus weder Installer noch portable Version, und er ist
nicht als Vorabversion veröffentlicht.

Geprüft am 9. Dezember 2026 auf Windows 11 x64 (Electron 45.6.1):

| Prüfung | Ergebnis |
| --- | --- |
| `npm run typecheck` | ohne Fehler |
| `npm test` (Unit-, Integrations- und Sicherheitstests) | 228 von 228 bestanden |
| `npm run build` | erfolgreich |
| `npm run test:e2e` (Electron, lokale Testseiten, inkl. Erststart- und Neustart-Szenarien, Onion und Proxy) | 109 von 109 bestanden |
| Paketierung (`npm run dist`), signierte Pakete, Updates | nicht geprüft / nicht vorhanden |

Wichtigste Unterschiede zu 0.1.0 (Einzelheiten mit Ursache und Test in [docs/BUG_REPORT.md](docs/BUG_REPORT.md)):

- **HTTP-Basic-Auth:** Seiten mit Anmeldedialog (HTTP 401) zeigen eine Anmeldeleiste in der Werkzeugleiste des Tabs;
  Abbrechen und erneuter Versuch funktionieren, eingebettete fremde Inhalte können keinen Dialog auslösen. Bei
  unverschlüsselter Verbindung zeigt die Leiste einen Hinweis (der Test prüft die Kennzeichnung der Verbindung, nicht die
  angezeigte Meldung). Geprüft mit einem E2E-Test gegen einen lokalen Testserver; gegen öffentliche Webseiten ist das
  nicht getestet.
- **Schutz ab dem ersten Start:** Filterlisten und kompilierte Filter werden mitgeliefert und vor dem ersten Fenster
  geladen. Ohne sie werden Webanfragen angehalten, bis Filter bereitstehen, oder es wird ehrlich «nicht geschützt» angezeigt.
- **Downloads:** Unfertige und unbestätigte Downloads werden beim Beenden und nach einem Absturz aufgeräumt; lässt Windows
  eine Datei nicht löschen, werden die übrigen trotzdem aufgeräumt, die Sitzung wird gespeichert und der nächste Start
  versucht es erneut.
- **YouTube:** eigenes Kompatibilitätsmodul. Die Startverzögerung von 4,6 bis 12,8 s aus dem 0.1.0-Bericht war grösstenteils
  ein Messfehler; der Vergleich (nicht angemeldet, ein Tag, Zwischenstand) steht in
  [docs/YOUTUBE_TEST_REPORT.md](docs/YOUTUBE_TEST_REPORT.md). Dauerhafte Werbefreiheit wird nicht behauptet.
- **Aussehen:** acht Akzentfarben oder eine eigene Farbe (wird für helles und dunkles Schema automatisch lesbar gemacht),
  auf Wunsch eingefärbte Tab- und Symbolleiste.
- **Webseiten dunkel darstellen:** Chromiums automatischer Dunkelmodus, pro Tab über dessen eigene DevTools-Schnittstelle
  geschaltet, auch für eingebettete Inhalte anderer Webseiten. Sieht eine Seite falsch aus, schaltet das Mond-Symbol in der
  Adressleiste (oder das Kontextmenü) diese Webseite auf ihre eigenen Farben zurück. Geprüft mit E2E-Tests auf lokalen
  Testseiten (Pixelvergleich); wie gut Chromiums Algorithmus auf einzelnen echten Webseiten aussieht, ist nicht geprüft.
- **Mausgesten:** rechte Maustaste halten und ziehen: ← zurück, → vorwärts, ↓ neuer Tab, ↓→ Tab schliessen, ↑↓ neu laden.
  Ein normaler Rechtsklick öffnet weiterhin das Kontextmenü. Abschaltbar unter Einstellungen → Aussehen. Nur unter Windows
  getestet; unter Linux und macOS öffnet Chromium das Kontextmenü schon beim Drücken der Taste.
- **OpenNull Onion (Tor-Fenster):** eigene Fenster, deren Verkehr nur über das offizielle Tor-Programm läuft
  (`Alt+Umschalt+N`), inklusive `.onion`-Adressen, mit Panel für Verbinden/Trennen, Status, neue Verbindungskette,
  neue Identität und Verbindungsprüfung. Ohne Tor-Verbindung lädt ein Onion-Fenster nichts – auch nicht direkt.
  **Nicht gleichwertig mit dem Tor Browser:** Webseiten können Onion-Fenster an Browser-Merkmalen wiedererkennen.
  Geprüft mit 20 automatischen Tests gegen ein Ersatz-Tor (Lecks, DNS, WebRTC, Trennung, Abstürze) und einmal von Hand
  gegen das echte Tor-Netz. Dabei gefunden und behoben: ein DNS-Leck über `<link rel="dns-prefetch">` – DNS-Prefetching
  ist deshalb jetzt im ganzen Browser aus. Einzelheiten und offene Risiken in [docs/ONION.md](docs/ONION.md).
- **Cookie-Banner automatisch ablehnen** (in allen Fenstern): Regeln von DuckDuckGo «autoconsent» wählen in Dialogen
  bekannter Anbieter «Ablehnen» – nie «Akzeptieren»; ein Dialog, dessen einzige Schaltfläche zustimmt, bleibt stehen.
  Dialoge, die die Filterlisten der Stufe «Strikt» (EasyList Cookie, AdGuard Annoyances) ausblenden, werden trotzdem
  abgelehnt: Für jede Sichtbarkeitsprüfung werden die eigenen kosmetischen Regeln kurz herausgenommen, in einem
  einzigen Skriptdurchlauf, sodass kein Bild ohne Filter gezeichnet wird. Das Schild-Menü zeigt, was auf der Seite
  geschah, und erlaubt eine Ausnahme pro Webseite.
- **Onion-Fenster «Strikt: nur anzeigen»:** keine Cookies (weder gesendet noch gespeichert), kein JavaScript, kein
  Webspeicher. Einschalten löscht die bisherigen Onion-Daten und baut offene Onion-Seiten sofort ohne Skripte neu auf.
- **Proxy für alle Webseiten** (Einstellungen › Proxy): SOCKS5-, HTTP- oder HTTPS-Proxy, zum Beispiel der eines
  VPN-Anbieters, für normale und private Fenster; Webseiten sehen dann Adresse und Land des Proxys. Ist der Proxy nicht
  erreichbar, lädt keine Seite – es gibt keinen stillen Rückfall auf eine direkte Verbindung. Ausnahmen pro Adresse,
  Anmeldung bei HTTP-Proxys über die Abfrage der Werkzeugleiste, Hinweis «Proxy» in der Tab-Leiste. Onion-Fenster
  laden weiter nur über Tor; Anfragen des Browsers selbst (Filterlisten, Update-Prüfung, Suchvorschläge) gehen direkt.

## Installation

Fertige Pakete (unsigniert) liegen nach dem Build in `release/`:

- `OpenNull-0.1.0-x64-setup.exe` – Installer (pro Benutzer, Zielordner wählbar, Deinstallation über Windows)
- `OpenNull-0.1.0-x64-portable.exe` – portable Version; das Profil liegt neben der Datei im Ordner `OpenNull-Data`

## Entwicklung

Voraussetzungen: Node.js 26 (siehe `.nvmrc`) und Git. Es wird kein C++-Compiler benötigt.

```powershell
npm ci
npm start            # baut alles und startet den Browser
npm run typecheck    # TypeScript im Strict Mode
npm test             # Unit-, Integrations- und Sicherheitstests (0.1.0: 98, Branch v0.2.0-dev: 166)
npm run test:e2e     # End-to-End-Tests im echten Browser gegen lokale Testseiten (0.1.0: 35, Branch v0.2.0-dev: 66)
npm run test:live    # Kompatibilitätslauf gegen öffentliche Webseiten und YouTube (benötigt Internet)
npm run dist         # Windows-Installer und portable Version
```

Details: [docs/BUILD.md](docs/BUILD.md).

Adressen beim Start übergeben: `OpenNull.exe https://example.org` öffnet eine Adresse. Mehrere Adressen müssen hinter
`--` stehen (`OpenNull.exe -- https://a.example https://b.example`); Electron beendet sich sonst aus Sicherheitsgründen.
Mit `--no-session-restore` startet der Browser ohne die Tabs der letzten Sitzung.

## Aufbau

```
apps/desktop            Electron-Anwendung: Hauptprozess, Preload-Skripte, Einstiegspunkte der Oberfläche
packages/shared         Typen, Einstellungen, IPC-Vertrag, Validierung, Branding
packages/database       SQLite-Zugriff, Migrationen, Datenspeicher
packages/adblock-engine Austauschbare Filterengine (Schnittstelle + Ghostery-Adapter)
packages/filter-manager Listenkatalog, Download, Prüfung, Cache, Rollback, Kompilierung
packages/privacy-engine Tracking-Parameter, SponsorBlock-Client, Drittanbieter-Erkennung
packages/security-engine Navigations-, Download-, Pop-up- und Berechtigungsregeln
packages/ui             React-Oberfläche, Design-Tokens, Icons, Übersetzungen
tests/                  unit · integration · security · e2e · performance
docs/                   Architektur, Datenschutz, Bedrohungsmodell, Testbericht, Build, Roadmap
```

## Dokumentation

- [Architektur und Entscheidungen](docs/ARCHITECTURE.md)
- [Sicherheit](SECURITY.md) und [Bedrohungsmodell](docs/THREAT_MODEL.md)
- [Code-Signierung](CODE_SIGNING_POLICY.md) – geplant über SignPath, bisherige Versionen sind unsigniert
- [Datenschutz und Netzwerkverbindungen](docs/PRIVACY.md)
- [OpenNull Onion (Tor-Fenster): Bedrohungsmodell, Umsetzung, Tests, offene Risiken](docs/ONION.md)
- [Testbericht mit Messwerten](docs/TEST_REPORT.md)
- [Build und Release](docs/BUILD.md)
- [Roadmap und offene Aufgaben](docs/ROADMAP.md)
- [Mitwirken](CONTRIBUTING.md) · [Änderungen](CHANGELOG.md) · [Drittanbieter und Lizenzen](THIRD_PARTY_NOTICES.md)

## Lizenz

OpenNull ist freie Software unter der **GNU General Public License, Version 3 oder neuer** (`GPL-3.0-or-later`),
Volltext in [LICENSE](LICENSE). Jeder darf das Programm nutzen, untersuchen, verändern und weitergeben, auch
verändert – aber weitergegebene Fassungen müssen ebenfalls mit Quellcode unter dieser Lizenz erscheinen.
Gewählt am 8. Dezember 2026, weil das Programm die Scriptlets von uBlock Origin (GPL-3.0-or-later) mitliefert.
Mitgelieferte Komponenten anderer Herausgeber behalten ihre eigenen Lizenzen: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
