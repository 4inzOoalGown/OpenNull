# Änderungen

Das Format folgt [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), die Versionen folgen SemVer.

## [0.2.0-dev.20261209.1] – 2026-12-09

### Hinzugefügt

- Proxy für alle Webseiten (Einstellungen › Proxy): SOCKS5, HTTP oder HTTPS, für normale und private Fenster, mit Ausnahmen pro Adresse. Ist der Proxy nicht erreichbar, lädt keine Seite und eine eigene Fehlerseite sagt warum; es gibt keine direkte Verbindung als Ersatz. Solange er aktiv ist, darf WebRTC nur über den Proxy laufen, und die Tab-Leiste zeigt «Proxy». Onion-Fenster bleiben bei Tor.

## [0.2.0-dev.20261209] – 2026-12-09

Entwicklungsstand auf dem Weg zu 0.2.0 (Vorabversion, unsigniert). Noch offen für 0.2.0: Sicherheitsbewertung, Signierung.

### Hinzugefügt

- OpenNull Onion: eigene Fenster (Alt+Umschalt+N), die über das offizielle Tor-Programm surfen, auch `.onion`-Adressen. Ohne Tor-Verbindung geht keine Anfrage hinaus. Schalter «Strikt: nur anzeigen» (keine Cookies, kein Speicher, kein JavaScript). Nicht gleichwertig mit dem Tor Browser, siehe [docs/ONION.md](docs/ONION.md).
- Cookie-Dialoge werden automatisch abgelehnt (DuckDuckGo autoconsent), in allen Fenstern, nie akzeptiert; auch Dialoge, die Filterlisten ausblenden. Ausnahme pro Webseite.
- Darstellung: Akzentfarbe, getönte Leisten, Webseiten dunkel anzeigen (pro Webseite abschaltbar), Mausgesten.
- YouTube-Modul mit Patch-Verzeichnis, Zustandsprüfung und Diagnose.
- Filter-Grundausstattung und Scriptlet-Bibliothek werden mitgeliefert und per Prüfsumme geprüft; Vertrauensstufen für Listen; kompakte Malware-Sperrliste.
- HTTP-Anmeldung, zugeklappte blockierte Bilder und Frames, Anfragen mit Methoden-Einschränkung.
- Lizenz GPL-3.0-or-later; Lizenzhinweise aller mitgelieferten Pakete.

### Behoben

- Scriptlet-Argumente konnten Code in die Seite bringen (SEC-001).
- Schalter, die Schutzfunktionen abschalten, werden entfernt oder verweigern den Start (SEC-006).
- Update-Prüfung berücksichtigt Vorabversionen und meldet Fehler nicht mehr als «aktuell» (SEC-009).
- DNS-Vorabauflösung ist in allen Seiten aus (sie lief in Onion-Seiten am Proxy vorbei).
- Erster Start von YouTube: 11–14 s in 0.1.0, jetzt rund 3 s.
- Fehler bei Navigation, Autoplay, Herunterfahren, Downloads und privaten Sitzungen; Details in [docs/BUG_REPORT.md](docs/BUG_REPORT.md).

### Geändert

- Die Liste von Peter Lowe wird nicht mehr mitgeliefert, sondern beim ersten Start vom Autor geladen.
- 215 Unit-, Integrations- und Sicherheitstests, 98 End-to-End-Tests; CI baut die Pakete nur nach bestandenen Tests.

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
