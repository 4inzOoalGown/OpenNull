# Änderungen

Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), die Versionen folgen SemVer.

## [0.1.0] – 2026-12-08

Erster funktionsfähiger Stand.

### Hinzugefügt

- Browser auf Basis von Electron 45.6.1 (Chromium 156) mit Tabs, mehreren Fenstern und privaten Fenstern.
- Prozessmodell mit Sandbox, Kontextisolation, vier getrennten Sitzungen und einem geprüften IPC-Einstieg.
- Integrierte Werbeblockierung: Netzwerkfilter, kosmetische und prozedurale Filter, Scriptlets, Redirects, `$csp`, `$removeparam`.
- Filterlistenverwaltung mit 17 Listen, automatischer Aktualisierung, eigenen Listen und Regeln, Prüfung und Rollback.
- YouTube-Modul mit Rückfallebene und optionalem SponsorBlock.
- Pop-up-Schutz mit nachträglicher Freigabe.
- Schutz vor gefährlichen Webseiten, HTTPS bevorzugt, Warnseiten, Berechtigungsverwaltung, Download-Schutz.
- Tracking-Parameter-Entfernung, Global Privacy Control, WebRTC-Schutz, optionales Blockieren von Drittanbieter-Cookies.
- Lesezeichen (Import/Export), Verlauf, Downloads, Sitzungswiederherstellung, Tab-Ruhezustand, Tab-Gruppen.
- Schutz-Kontrollzentrum, Schild-Menü pro Webseite, Einstellungen mit 18 Bereichen, Taskmanager.
- Oberfläche in Deutsch und Englisch, helles und dunkles Farbschema, Design-Tokens.
- Windows-Installer und portable Version (unsigniert).
- 98 Unit-, Integrations- und Sicherheitstests, 35 End-to-End-Tests, Live-Kompatibilitätslauf, Benchmarks.

### Bekannte Einschränkungen

Siehe [README](README.md#bekannte-einschränkungen-ehrlich) und [Testbericht](docs/TEST_REPORT.md).
