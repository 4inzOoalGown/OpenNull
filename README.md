# OpenNull

Ein eigenständiger Desktop-Webbrowser auf Chromium-Basis mit fest eingebauter Werbe-, Tracker- und Pop-up-Blockierung.
Es ist keine Erweiterung nötig, der Schutz ist ab dem ersten Start aktiv.

> **Stand: 0.1.0 (erster funktionsfähiger Entwicklungsstand, 8. Dezember 2026).**
> Der Browser startet, zeigt Webseiten an, blockiert nachweislich Werbung und Pop-ups und besteht 133 automatisierte Tests.
> Er ist **noch nicht für den produktiven Alltagseinsatz freigegeben**: Die Pakete sind nicht signiert und es gibt kein
> automatisches Sicherheitsupdate. Die bekannten Einschränkungen stehen unten und in [docs/TEST_REPORT.md](docs/TEST_REPORT.md).

Name, Logo und Design sind vorläufig. Der Produktname steht an genau einer Stelle
([packages/shared/src/branding.ts](packages/shared/src/branding.ts)) und lässt sich dort austauschen.

## Was funktioniert

| Bereich | Umfang |
| --- | --- |
| Werbeblockierung | Netzwerkfilter (vor dem Download), kosmetische Filter inkl. nachgeladener Elemente, prozedurale Filter (`:has-text`, `:upward`, `:remove`), Scriptlets, Redirect-Regeln, `$csp`, `$removeparam` |
| Filterlisten | 17 Listen im Katalog (EasyList, EasyPrivacy, EasyList Germany, uBlock-Listen, AdGuard, Peter Lowe, URLhaus, Phishing), automatische und manuelle Aktualisierung, eigene Listen und Regeln, Rollback, Prüfung manipulierter Dateien |
| YouTube | Eigenes Modul; im Test wurde mit Schutz in 4 von 4 Videos keine Werbung angezeigt. Einschränkung: verzögerter Videostart, siehe unten |
| Pop-ups | Fenster ohne Benutzeraktion, mehrere Fenster pro Klick und Ziele bei Werbenetzwerken werden blockiert; nachträgliche Freigabe im Schild-Menü |
| Datenschutz | Tracking-Parameter, Global Privacy Control, Drittanbieter-Cookies (Stufe «Strikt»), WebRTC-IP-Schutz, private Fenster, keine Telemetrie |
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
- **HTTP-Basic-Auth-Dialoge** fehlen; solche Seiten laden nicht.

## Installation

Fertige Pakete (unsigniert) liegen nach dem Build in `release/`:

- `OpenNull-0.1.0-x64-setup.exe` – Installer (pro Benutzer, Zielordner wählbar, Deinstallation über Windows)
- `OpenNull-0.1.0-x64-portable.exe` – portable Version; das Profil liegt neben der Datei im Ordner `OpenNull-Data`

## Entwicklung

Voraussetzungen: Node.js ab 22.13 und Git. Es wird kein C++-Compiler benötigt.

```powershell
npm ci
npm start            # baut alles und startet den Browser
npm run typecheck    # TypeScript im Strict Mode
npm test             # 98 Unit-, Integrations- und Sicherheitstests
npm run test:e2e     # 35 End-to-End-Tests im echten Browser gegen lokale Testseiten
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
- [Datenschutz und Netzwerkverbindungen](docs/PRIVACY.md)
- [Testbericht mit Messwerten](docs/TEST_REPORT.md)
- [Build und Release](docs/BUILD.md)
- [Roadmap und offene Aufgaben](docs/ROADMAP.md)
- [Mitwirken](CONTRIBUTING.md) · [Änderungen](CHANGELOG.md) · [Drittanbieter und Lizenzen](THIRD_PARTY_NOTICES.md)

## Lizenz

Die Projektlizenz ist **noch nicht festgelegt**. Die Entscheidung hängt von den eingebundenen Komponenten ab
(Filterengine unter MPL-2.0, Scriptlets und mehrere Filterlisten unter GPL-3.0); die Abwägung steht in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Bis dahin gilt: alle Rechte vorbehalten.
