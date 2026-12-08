# YouTube-Werbeblockierung: Architektur

Stand 0.2.0 (8. Dezember 2026). Messergebnisse stehen in [YOUTUBE_TEST_REPORT.md](YOUTUBE_TEST_REPORT.md), die einzelnen Patches in [YOUTUBE_PATCHES.md](YOUTUBE_PATCHES.md), die Herleitung aus ReVanced in [REVANCED_ANALYSIS.md](REVANCED_ANALYSIS.md).

## 1. Wo im Ablauf die Werbelogik ansetzt

Beobachtet mit YouTube-Webversion `2.20261206.00.00`, Player-Build `4478f82b` (Messwerkzeug `scripts/compare/yt-probe.mjs`):

| # | Schritt | Was dabei mit Werbung passiert | Eingriff von OpenNull |
| --- | --- | --- | --- |
| 1 | Navigation zu `/watch?v=…` | – | Netzwerkfilter für das Dokument |
| 2 | **Dokumentstart** (vor jedem Seitenskript) | – | Inhaltsskript holt per synchronem IPC Scriptlets, Stile und Modulkonfiguration und spritzt die Scriptlets in die Hauptwelt der Seite ein |
| 3 | Inline-Skript der Seite setzt `ytInitialPlayerResponse` | Die Antwort enthält `adPlacements`, `playerAds`, `adSlots` (in der ungeschützten Referenz vorhanden) | Patch `initial-player-response`: die drei Einträge werden beim Setzen auf `undefined` gezwungen |
| 4 | Player (`base.js`) wird geladen und liest die Antwort | Aus den Werbeplätzen plant der Player Werbepausen (Pre-, Mid-, Post-Roll) | Gibt es keine Werbeplätze, wird nichts geplant – Gegenstück zum Rücksprung in ReVanceds Patch «Video ads» |
| 5 | Player fragt Videodaten an (SABR, `POST …/videoplayback`) | Der Server kann hier Werbe- statt Inhaltsdaten schicken | nicht verändert; Inhaltsdaten müssen fliessen |
| 6 | Player stellt zusätzlich `GET …/videoplayback` mit Ablaufdatum weit in der Zukunft (z. B. `expire=4803619061`, Jahr 2122), teils mit `ctier=L` | in der ungeschützten Referenz liefen über solche Anfragen Werbeclips | Patch `ad-requests` (Methodenregel) und die gleiche Regel der uBlock-Schnellkorrekturen blockieren sie vor dem ersten Byte |
| 7 | Werbe-Endpunkte (`/pagead/`, `/api/stats/ads`, `/youtubei/v1/player/ad_break`, DoubleClick) | Melden Werbeauslieferung, holen Werbepausen | Patch `ad-requests` und Filterlisten blockieren |
| 8 | Wechsel zu anderem Video ohne Neuladen (`/youtubei/v1/player`, `/get_watch`, Playlists) | Neue Player-Antwort mit Werbeplätzen | Patch `player-api-response` entfernt sie aus der Antwort, bevor der Player sie bekommt |
| 9 | Wiedergabe | Erreicht doch ein Werbeclip den Player, trägt das Player-Element die Klasse `ad-showing` | Patch `fallback-skip` überspringt ihn (Notfall, zählt als Fehlschlag der Prävention); `playback-watch` meldet Hinweise, Fehler und Hänger |

Nachgewiesen (Messungen vom 8.12.2026): Mit Schutz enthielten `ytInitialPlayerResponse` und die aktuelle Player-Antwort in jeder Messung keine der drei Werbe-Einträge; `adBreakHeartbeatParams` bleibt als Zeichenkette erhalten (wird von den Listen nicht entfernt und hatte in den Messungen keine sichtbare Wirkung).

## 2. Bausteine

```
packages/youtube-module/            eigenständiges Paket, unabhängig von der Filterengine weiterentwickelbar
  src/patches.ts                    Patch-Verzeichnis: Metadaten, Regeln, Versionsbereich, Abhängigkeiten
  src/health.ts                     Zustandsprüfungen und automatisches Aussetzen fehlerhafter Patches
  src/diagnostics.ts                Format und Bereinigung der Seitenberichte (nicht vertrauenswürdige Eingaben)
apps/desktop/src/main/youtube-service.ts   Browserseite: aktive Patches → Engine, Berichte → Zustand, Diagnose
apps/desktop/src/preload/youtube.ts        Seitenseite (isolierte Welt): Prüfung, Bericht, Notfall-Überspringen, SponsorBlock
packages/ui/src/pages/YouTubeModule.tsx    Anzeige und Schalter im Kontrollzentrum
```

Zuordnung zu den gewünschten Komponenten:

| Komponente | Umsetzung |
| --- | --- |
| Player Analyzer | `PROBE` in `preload/youtube.ts` liest Client-Version, Player-Build und verbliebene Werbe-Einträge (nur lesend, in der Seite) |
| Player Configuration Filter | Patches `initial-player-response`, `player-api-response`, `shorts-feed` |
| Scriptlet Manager | fest eingebundene, per SHA-256 geprüfte Scriptlet-Bibliothek (uBlock Origin 1.77.4), Vertrauensstufen, Argumentprüfung |
| Document Start Injector | `preload/content.ts`: synchroner Abruf beim Dokumentstart, Einspritzung vor dem ersten Seitenskript |
| Resource Replacement Manager | Umleitungsressourcen der Bibliothek (`redirect=` in Filterregeln) |
| Compatibility Patch Manager | `patches.ts` + `health.ts` + `youtube-service.ts` |
| Playback / Network Diagnostics | Seitenbericht (`diagnostics.ts`), Filterprotokoll (Kontrollzentrum), Messwerkzeuge in `scripts/compare/` |
| Regression Test Suite | `tests/unit/youtube-module.test.ts`, `tests/e2e/runner.ts` (lokale YouTube-Attrappe), `tests/security/scriptlet-injection.test.ts` |

## 3. Wie ein Patch wirkt, ausfällt und zurückgenommen wird

1. Aktive Patches (Einstellungen, Abhängigkeiten, nicht ausgesetzt) werden zu einer eingebauten, vertrauenswürdigen Liste `_youtube-module` zusammengesetzt und mit den übrigen Listen kompiliert. Der Text der Liste geht in den Schlüssel der kompilierten Engine ein: Jede Änderung erzwingt eine neue Engine, eine unveränderte wird nie neu gebaut.
2. Jede YouTube-Seite meldet nach dem Laden des Players eine Prüfung (sind Werbe-Einträge übrig?) und nach 10 Sekunden oder beim Weiternavigieren einen Wiedergabebericht. Beide werden im Hauptprozess Feld für Feld geprüft, auf feste Grössen begrenzt und von Adressen bereinigt; nur das oberste Dokument einer YouTube-Seite in einem echten Tab wird angehört, höchstens 40 Meldungen pro Minute.
3. Schlägt eine Zustandsprüfung eines Regel-Patches dreimal hintereinander fehl, wird er für den Rest der Sitzung **ausgesetzt** und die Engine ohne ihn neu gebaut – die allgemeinen Filterlisten wirken weiter («kontrollierter Rückfall»). Die Oberfläche zeigt den Zustand und die fehlgeschlagenen Prüfungen; «Erneut versuchen» setzt ihn zurück. Beim nächsten Start wird es ohnehin wieder versucht.
4. Ausserhalb des geprüften Versionsbereichs läuft ein Patch weiter und wird als «mit dieser YouTube-Version nicht geprüft» angezeigt. Ein Patch mit Obergrenze (`max`) wird jenseits davon nicht angewendet.
5. Beobachtende Patches (`playback-watch`) werden nie ausgesetzt; ein Adblocker-Hinweis wird gemeldet, nicht versteckt.

Integrität und Rückfall der Regeln selbst: Die Patches sind Teil des signierbaren Programmpakets (keine Laufzeit-Downloads). Die Schnellkorrekturen von uBlock Origin kommen über die normale Listenaktualisierung mit Prüfung, Versionierung und automatischem Rücksprung auf die vorherige Fassung, wenn eine neue Fassung nicht kompiliert.

## 4. Sicherheit

- Kein Patch braucht neue Rechte: Regel-Patches verwenden nur Scriptlets der geprüften Bibliothek, die keine besondere Vertrauensstufe benötigen (Test erzwingt das). Das Seitenskript läuft in der isolierten Welt ohne Node.js und ohne Bridge; es liest nur und schreibt höchstens `currentTime`/`muted` des Videos.
- Scriptlet-Argumente können nicht mehr zu Code werden (SEC-001, siehe SECURITY_REVIEW.md): Jedes erzeugte Skript wird vor dem Einspritzen geprüft.
- Sandbox, Kontextisolation, Web-Sicherheit, Site Isolation und Zertifikatsprüfung bleiben unverändert. Es gibt keinen TLS-Proxy, keine Antwortumschreibung im Netzwerk und keinen Zugriff auf das DevTools-Protokoll für Webseiten.
- Diagnosedaten bleiben im Arbeitsspeicher, sind standardmässig aus, werden in privaten Fenstern nicht erfasst und enthalten weder Cookies noch Header noch Adressen.

## 5. Bewusst nicht umgesetzt

| Ansatz | Grund |
| --- | --- |
| Player-Code (`base.js`) beim Laden umschreiben (ReVanced-Stil) | Electron erlaubt kein Umschreiben von Antworten über `webRequest`; nötig wäre ein eigener HTTPS-Protokoll-Handler für alle Anfragen oder die Debugger-Schnittstelle je Tab. Hoher Eingriff, der Player-Build wechselt mehrmals pro Woche; die Datenebene erreicht dieselbe Wirkung. |
| Zeit (`Date.now`, Timer) oder Wiedergabegeschwindigkeit manipulieren | Verfälscht die Seite und kann Abrechnungsereignisse auslösen; ausdrücklich ausgeschlossen. Die Bibliothek enthält `nano-stb` (beschleunigt einen Timer der Seite); diese Regel stammt aus den uBlock-Listen und wird nicht von OpenNull selbst gesetzt. |
| Werbung abspielen lassen und «gesehen» melden | Täuschung; ausgeschlossen. |
| Hinweisdialog ausblenden | Verdeckt nur das Symptom; ausgeschlossen. |
| Client-Spoofing selbst pflegen | Ändert sich zu oft; kommt aus den uBlock-Schnellkorrekturen. |
| Eigener Chromium-Fork, tiefere Chromium-Integration | Nicht nötig: Die Electron-Schnittstellen reichten für alle gemessenen Szenarien (siehe Abschnitt 6). |

## 6. Electron: was reicht, was fehlt

| Schnittstelle | Ergebnis |
| --- | --- |
| `webRequest.onBeforeRequest` | Reicht für Blockieren und Umleiten vor dem Download; kennt Methode und Typ (nötig für Methodenregeln). Kann Antwortinhalte nicht verändern. |
| Dokumentstart-Injektion | Preload mit `sendSync` + `webFrame.executeJavaScript` läuft vor dem ersten Seitenskript (Regressionstest «scriptlet runs before the first page script»). |
| Haupt- und isolierte Welt | Scriptlets laufen in der Hauptwelt (müssen Seitenobjekte verändern), Modul-Logik in der isolierten Welt. |
| Service Worker | Anfragen von Service Workern laufen durch dieselbe `webRequest`-Pipeline der Sitzung (Electron-Verhalten). Scriptlets wirken dagegen nicht im Worker. Ob YouTube Player-Daten aus einem Worker-Cache bedient, wurde nicht gesondert untersucht; in den Messungen kamen sie aus Netzwerkanfragen der Seite. |
| Reihenfolge / Race Conditions | Scriptlets werden in Listenreihenfolge eingespritzt, jeder in eigenem Block (sonst kollidierende Deklarationen, Fehler aus 0.1.0). Das Modul selbst setzt keine Timer im Player. |
| Fehlend in Electron | Antwortumschreibung (`$replace=`, HTML-Filter `##^`) und Anfrage-Header-Regeln (`$header=`). Die betroffenen YouTube-Regeln der Listen sind durch Scriptlet-Varianten abgedeckt (`trusted-replace-xhr-response`, `json-prune-fetch-response`). |
