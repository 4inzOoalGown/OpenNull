# Sicherheit

## Status

Version 0.1.0 und der Entwicklungsbranch `v0.2.0-dev` sind Entwicklungsstände. **Die Pakete sind nicht signiert und es
gibt keinen automatischen Update-Mechanismus.** Solange beides fehlt, darf die Software nicht als produktionsreif oder als sicherer Ersatz
für einen gepflegten Browser bezeichnet werden. Wer sie nutzt, muss neue Versionen von Hand installieren, um
Sicherheitskorrekturen von Chromium zu erhalten.

Bekannte, offene kritische Sicherheitsprobleme in eigenem Code: **keine** (Stand 8. Dezember 2026, Branch `v0.2.0-dev`;
im Branch behobene Funde stehen mit Ursache und Test in [docs/BUG_REPORT.md](docs/BUG_REPORT.md), SEC-001 bis SEC-009).
Das ist eine Aussage über das, was getestet und geprüft wurde, kein Nachweis der Fehlerfreiheit.
Ein unabhängiges Sicherheitsaudit hat nicht stattgefunden.

## Schwachstellen melden

Bitte **nicht** als öffentliches Issue. Nutzen Sie «Report a vulnerability» im Reiter *Security* des Repositorys
(GitHub Private Vulnerability Reporting). Eine Rückmeldung ist innerhalb von 7 Tagen angestrebt.

## Sicherheitskonzept in Kürze

| Massnahme | Umsetzung | Nachweis |
| --- | --- | --- |
| Sandbox, Kontextisolation, kein Node in Webseiten | `webPreferencesFor()` in `tab.ts` | E2E «web page has no privileged globals» |
| Getrennte Sitzungen (intern / web / privat / system) | `web-sessions.ts` | E2E «private window: … isolated and discarded» |
| Ein IPC-Einstieg mit Absender-, Bereichs- und Argumentprüfung | `ipc.ts`, `api.ts` | E2E «IPC is refused for untrusted senders …» (10 Angriffsversuche) |
| Interne Seiten nur über eigenes Schema, strikte CSP | `protocol.ts` | E2E «internal pages enforce CSP and escape untrusted text» |
| Webseiten erreichen keine internen Seiten, Dateien, Protokoll-Handler | `checkContentNavigation()` | Unit + E2E «cannot reach internal or file URLs» |
| HTTPS bevorzugt, HTTP nur nach Warnung | Pipeline + Warnseite | Unit `shouldUpgradeToHttps` |
| Ungültige Zertifikate werden nie akzeptiert | kein `certificate-error`-Handler, keine Umgehung in der Warnseite | E2E «invalid certificate is rejected without override» |
| Schadsoftware- und Phishing-Listen, unabhängig von Ausnahmen | eigene Engine in der Pipeline | E2E «dangerous site: blocked before loading» |
| Berechtigungen: Standard ist Ablehnung | `permissions.ts`, `mapElectronPermission()` | Unit + E2E «permissions: prompt appears …» |
| Downloads: sichere Namen, kein Überschreiben, ausführbare Dateien zurückgehalten, Mark of the Web | `downloads.ts` | Unit + E2E «downloads: …» |
| Filterlisten: nur HTTPS, Grössen- und Formatprüfung, Rollback | `filter-manager` | Unit + E2E «corrupted download keeps working rules» |
| Laufzeit-Härtung des Pakets | Electron Fuses: `RunAsNode` aus, `NODE_OPTIONS` aus, Inspect-Argumente aus, ASAR-Integrität an, nur aus ASAR laden | Build-Protokoll |
| Befehlszeile des installierten Programms (Branch) | Schalter, die Schutz abschalten (`--ignore-certificate-errors`, `--disable-web-security`, `--disable-gpu-sandbox`, `--host-resolver-rules` u. a.), werden ignoriert; mit `--no-sandbox` oder `--js-flags` startet das Programm nicht; Fern-Debugging nur mit eigenem Profil (`--user-data-dir`), wie Chrome ab Version 136 | Unit `hardening.test.ts`; Prüfung des gebauten Programms `scripts/compare/verify-hardening.mjs` (9 von 9) |
| Kein Fernzugriff auf die Oberfläche | Standardmenü entfernt, DevTools nur für Web-Tabs; Debugging-Port siehe Zeile davor. **In 0.1.0 liess sich das installierte Programm mit `--remote-debugging-port` starten.** | Code |
| Importe | Grösse wird vor dem Lesen geprüft (Lesezeichen und Daten 50 MB, Filterlisten 40 MB) | Unit `hardening.test.ts` |

Das vollständige Bedrohungsmodell steht in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Was der Browser nicht leistet

- Er erkennt nur **bekannte** gefährliche Adressen aus Listen. Unbekannte Schadsoftware erkennt er nicht.
- Er ersetzt kein Antivirenprogramm. Heruntergeladene Dateien werden nicht inhaltlich geprüft; unter Windows erhalten
  sie die Kennzeichnung «aus dem Internet», damit SmartScreen und der installierte Virenschutz greifen.
- Die Erkennung täuschend ähnlicher Adressen ist eine Heuristik für 18 bekannte Marken, kein Phishing-Schutz im allgemeinen Sinn.
- Der private Modus schützt nicht vor Beobachtung durch Webseiten, Internetanbieter oder Netzwerkbetreiber.

## Update- und Release-Prozess

### Ist-Zustand

- Die Anwendung zeigt ihre Version an und kann auf Knopfdruck nachsehen, ob auf GitHub eine neuere Version veröffentlicht ist.
  Im Branch berücksichtigt die Prüfung auch Vorabversionen und meldet eine nicht erreichbare Versionsliste als Fehler statt als
  «aktuell». **Solange das Repository privat ist, kann sie keine Version finden** (GitHub antwortet ohne Anmeldung mit 404).
- Es wird **nichts automatisch heruntergeladen oder installiert**.
- Pakete sind unsigniert. `release/SHA256SUMS.txt` enthält Prüfsummen; sie schützen vor Übertragungsfehlern, nicht vor
  einem kompromittierten Veröffentlichungsweg.

### Sicherheitsupdates von Chromium

Electron folgt Chromium mit einer neuen Hauptversion etwa alle acht Wochen und liefert dazwischen Patches.
Vorgehen für jede neue Electron-Patchversion der genutzten Hauptlinie:

1. `apps/desktop/package.json`: `electron` anheben, `npm install`.
2. `npm run test:all` (Typprüfung, 98 Tests, 35 End-to-End-Tests).
3. `npm run test:live` und Ergebnis mit dem letzten Bericht vergleichen.
4. `npm audit` prüfen; Meldungen zu ausgeliefertem Code blockieren das Release.
5. Version anheben, `CHANGELOG.md` ergänzen, `npm run dist`, Prüfsummen veröffentlichen.

Ziel: höchstens 7 Tage zwischen einer Electron-Sicherheitsversion und einem eigenen Release. Dieses Ziel ist ohne
Automatisierung nicht garantiert und heute nicht erfüllt.

### Voraussetzungen für automatische Updates (offen)

1. Code-Signing-Zertifikat für Windows (und Apple Developer ID für macOS).
2. Signierte Update-Metadaten mit eigenem, offline gehaltenem Schlüssel; Prüfung im Client vor jeder Installation.
3. Schutz vor Downgrades (Versionsvergleich, Ablaufdatum der Metadaten).
4. Reproduzierbare Builds in einer CI-Umgebung statt auf einem Entwicklerrechner.

## Abhängigkeiten

`npm audit` vom 8. Dezember 2026: 12 Meldungen (11 mittel, 1 hoch), **alle in Build-Werkzeugen** von
`electron-builder` (`tar`, `glob`, `minimatch`). Keine Meldung betrifft Code, der ausgeliefert wird
(Electron, Ghostery-Engine, tldts, React). Die Build-Werkzeuge verarbeiten nur eigene Dateien; das Risiko wird
bis zu einer bereinigten `electron-builder`-Version akzeptiert.
