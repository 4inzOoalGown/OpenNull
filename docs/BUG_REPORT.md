# Fehlerbericht 0.2.0

Alle Fehler, die bei der Arbeit an 0.2.0 gefunden wurden: aus der Roadmap von 0.1.0, bei der eigenständigen Fehlersuche, bei Messungen und in den eigenen neuen Implementierungen. Die Sicherheitsbewertung (SECURITY_REVIEW.md) ist noch nicht geschrieben.

Schweregrade: **kritisch** (Sicherheitslücke mit Codeausführung, Datenverlust), **hoch** (Schutz wirkt nicht, Absturz, Hänger), **mittel** (Funktion fehlerhaft), **niedrig** (Darstellung, Komfort).

Spalte «in 0.1.0»: ob die veröffentlichte Version betroffen ist. «Prüfung» nennt den Regressionstest; alle aufgeführten Tests gehören zu `npm run test:all`. Eine CI ist noch nicht eingerichtet.

## Stand der Nachprüfung (8. Dezember 2026)

- Unit-, Integrations- und Sicherheitstests: 152 von 152 bestanden (letzter Lauf nach allen Änderungen).
- End-to-End-Tests: die im Text genannten Tests liefen einzeln bzw. als Suite während der Entwicklung erfolgreich; ein **vollständiger Lauf nach den letzten Änderungen steht aus**.
- Startmodi, Lauf vom 8. Dezember 13:46 Uhr: `firststart-corrupt-cache` **bestanden**, `firststart-corrupt-baseline` **bestanden**, `firststart-timeout` zunächst fehlgeschlagen, nach Korrektur des Tests **bestanden** (siehe TEST-002). `firststart-hung-compiler` **bestanden** (13:48 Uhr).
- Die zweite vollständige Fehlersuche über die neuen Implementierungen steht aus.

## Übersicht

| ID | Fehler | Schwere | in 0.1.0 | Status |
| --- | --- | --- | --- | --- |
| SEC-001 | Scriptlet-Argument kann als Code in jeder Webseite laufen | kritisch | ja | behoben |
| SEC-002 | Eigene Filterlisten können privilegierte Scriptlets verwenden | hoch | ja | behoben |
| SEC-003 | Scriptlet-Bibliothek ungeprüft zur Laufzeit aus einem Entwicklungszweig geladen | hoch | ja | behoben |
| SEC-004 | Einstellungs-Patch übernimmt Namen aus der Prototypkette | mittel | ja | behoben |
| SEC-005 | Spuren privater Fenster bleiben im Speicher (Symbole, Zertifikate, Warnungsfreigaben, SponsorBlock) | mittel | ja | behoben |
| BUG-001 | Beim ersten Start einige Sekunden ohne Werbeschutz | hoch | ja | behoben |
| BUG-002 | «Zurück» von einer Webseite führt nicht zur internen Seite | mittel | ja | behoben |
| BUG-003 | Autoplay-Einstellung wirkt nur in neuen Tabs | mittel | ja | behoben |
| BUG-004 | Seitensymbole mehrfach geladen | niedrig | ja | behoben |
| BUG-005 | Unvollständige Downloads falsch gemeldet, Teildateien bleiben liegen | mittel | ja | behoben |
| BUG-006 | Titel von Warnseiten nennen nur den Host | niedrig | ja | behoben |
| BUG-007 | HTTP-Authentifizierung fehlt (Seiten bleiben bei 401) | mittel | ja | behoben |
| BUG-008 | Leere Werbeflächen bleiben stehen | niedrig | ja | behoben |
| BUG-009 | Filterliste «AdGuard Base» wird immer abgelehnt | hoch | ja | behoben |
| BUG-010 | Beenden: Datenbank wird vor dem Schliessen der Fenster geschlossen | hoch | ja | behoben |
| BUG-011 | «Beim Beenden löschen» löscht Cookies und Speicher nicht zuverlässig | hoch | ja | behoben |
| BUG-012 | Schlafende Tabs verlieren ihren Vor-/Zurück-Verlauf | mittel | ja | behoben |
| BUG-013 | Seitensymbol verschwindet beim Weiternavigieren innerhalb einer Webseite | niedrig | ja | behoben |
| BUG-014 | Beschädigter Engine-Cache: Schutz bleibt dauerhaft aus | hoch | ja | behoben |
| BUG-015 | Hängender Filter-Compiler blockiert alle weiteren Aktualisierungen | hoch | ja | behoben |
| BUG-016 | YouTube-Video startet nicht von selbst (eigene Autoplay-Sperre) | hoch | ja | behoben |
| BUG-017 | Filterregeln mit `$method=` werden verworfen (u. a. YouTube) | mittel | ja | behoben |
| BUG-018 | Rückfall des YouTube-Notfallskripts verbraucht Versuche ohne Wirkung | niedrig | ja | behoben |
| MEAS-001 | Messungen von 0.1.0 bei schlafendem Bildschirm (Video, YouTube) | hoch (Aussagekraft) | ja | behoben |
| MEAS-002 | YouTube-Messungen ohne Antwort auf den Cookie-Dialog | hoch (Aussagekraft) | ja | behoben |
| MEAS-003 | YouTube-Messungen mit unterschiedlicher Fenstergrösse je Browser | mittel (Aussagekraft) | – | behoben |
| MEAS-004 | Messwerkzeug lässt nach fehlgeschlagenem Start Browserprozesse laufen | mittel | – | behoben |
| ENV-001 | GPU-Prozess stürzt beim Tonstart ab, wenn das Programm aus einem sehr langen Pfad läuft | hoch | ja (nur Entwicklungsumgebung) | Ursache eingegrenzt, offen |
| DL-001 | Beenden: eine gesperrte Download-Datei bricht das Aufräumen und das Speichern der Sitzung ab | hoch | ja | behoben |
| DL-002 | Absturz-Wiederherstellung sieht nur die 5.000 neuesten Downloads | mittel | – | behoben |
| PKG-001 | Installer und portable Version ohne Scriptlet-Bibliothek und ohne Filter-Basis | kritisch (Schutz) | – | behoben |
| SEC-006 | Installiertes Programm nimmt Schalter an, die Schutz abschalten (Fern-Debugging, Zertifikatsprüfung, Sandbox) | hoch | ja | behoben |
| SEC-007 | «Bild speichern» lädt jede Adresse, die eine Seite angibt | niedrig | ja | behoben |
| SEC-008 | Importe lesen Dateien vollständig, bevor die Grösse geprüft wird; Filterlisten-Import ohne Grenze | niedrig | ja | behoben |
| SEC-009 | Update-Prüfung findet keine Vorabversionen und meldet «aktuell», wenn die Liste nicht erreichbar ist | mittel | ja | behoben (wirkt erst mit öffentlicher Versionsliste) |
| TEST-001 | End-to-End-Tests hängen von verdeckten Fenstern auf dem Desktop ab | mittel | ja | behoben |
| TEST-002 | `firststart-timeout`: Hinweis auf der Startseite wird nicht gefunden | niedrig | – | behoben (Fehler im Test) |

## Einzelheiten

### SEC-001 – Scriptlet-Argument kann als Code laufen
- **Betroffen:** `@ghostery/adblocker` 2.20.3 (`resources.js`, `assembleScript`; `filters/cosmetic.js`, `getScript`), Einbindung in `packages/adblock-engine/src/ghostery.ts`.
- **Reproduktion:** Regel `victim.example##+js(set-constant, a\`\,Function\`globalThis.__pwned=1\`\`\`\,\`b, 1)` in eine Liste. Die Engine setzt jedes Argument zwischen Backticks und maskiert dabei `$`, `{`, `\` usw., aber nicht den Backtick. Das Argument beendet die Zeichenkette vorzeitig; der Rest wird beim Einspritzen als Code in der Seite ausgeführt.
- **Ursache:** fehlende Maskierung in der Engine; in 0.1.0 zusätzlich ungeprüfte Bibliothek und keine Vertrauensstufen, d. h. jede vom Benutzer hinzugefügte Liste konnte so beliebigen Code in jede genannte Webseite bringen.
- **Korrektur:** (1) Regeln nicht vertrauenswürdiger Listen mit Backtick im Scriptlet werden beim Kompilieren verworfen; (2) jedes erzeugte Skript wird unmittelbar vor der Verwendung geprüft: die Argumentliste muss ausschliesslich aus vollständigen Template-Literalen bestehen, sonst wird es verworfen – unabhängig von der Herkunftsliste, auch nach dem Cache.
- **Prüfung:** `tests/security/scriptlet-injection.test.ts` (6 Tests, davon einer weist die Lücke an der unveränderten Engine in einer isolierten VM nach). **Ergebnis:** bestanden. Meldung an das Ghostery-Projekt: noch nicht erfolgt (empfohlen, Entscheidung beim Projekteigentümer).

### SEC-002 – Eigene Listen mit privilegierten Scriptlets
- **Ursache:** Keine Unterscheidung zwischen mitgelieferten und vom Benutzer hinzugefügten Listen. Scriptlets wie `trusted-set-cookie` oder `trusted-replace-node-text` verändern Seiten beliebig.
- **Korrektur:** Vertrauensstufen; nur der eingebaute Katalog und das YouTube-Modul sind vertrauenswürdig. Die Bibliothek kennzeichnet 34 Scriptlets als vertrauenspflichtig; zusätzlich gilt jedes `trusted-*` als solches. Abgelehnte Regeln werden je Liste gezählt und bei eigenen Regeln mit «requires-trust» gemeldet.
- **Prüfung:** `tests/integration/baseline.test.ts` («trust levels for scriptlets», 5 Tests). **Ergebnis:** bestanden.

### SEC-003 – Ungeprüfte Scriptlet-Bibliothek
- **Ursache:** 0.1.0 lud `resources.json` zur Laufzeit von `raw.githubusercontent.com/ghostery/adblocker/master/…` – Code, der in jede Seite gelangt, aus einem beweglichen Zweig, ohne Prüfsumme. Der Stand war zudem von August 2026.
- **Korrektur:** Bibliothek wird mit `scripts/build-scriptlets.mjs` aus uBlock Origin 1.77.4 (Commit `107ff911`) **statisch** erzeugt (Quelltext wird nur geparst, nicht ausgeführt), mitgeliefert und beim Start gegen die eingebaute SHA-256 geprüft; bei Abweichung bleiben Scriptlets aus. Der Compiler-Prozess prüft selbst noch einmal.
- **Prüfung:** `baseline.test.ts` («scriptlet library», 3 Tests); `scripts/build-scriptlets.mjs --check`. **Ergebnis:** bestanden.

### SEC-004 – Prototypkette in Einstellungs-Patches
- **Ursache:** `applySettingsPatch` prüfte mit `in` statt `Object.hasOwn`; Schlüssel wie `constructor` wurden als Abschnitt akzeptiert und Werte in vererbte Objekte geschrieben (`Object.assign` hätte überschrieben werden können). Erreichbar nur aus vertrauenswürdiger Oberfläche, aber ohne Validierung.
- **Korrektur:** nur eigene Eigenschaften. **Prüfung:** `tests/unit/settings.test.ts` («SEC-004 …»). **Ergebnis:** bestanden.

### SEC-005 – Spuren privater Fenster
- **Ursache:** gemeinsame In-Memory-Speicher für normale und private Fenster: Favicon-Cache, Zertifikatsanzeige, «trotzdem öffnen»-Freigaben, SponsorBlock-Cache. Nach dem Schliessen des letzten privaten Fensters blieben sie erhalten; eine im privaten Fenster bestätigte Warnung galt auch im normalen Fenster.
- **Korrektur:** getrennte Speicher, geleert beim Freigeben der privaten Sitzung. **Prüfung:** E2E «SEC-005 private windows leave no traces …». **Ergebnis:** bestanden.

### BUG-001 – Schutz ab der ersten Sekunde
- **Ursache:** Engines entstanden erst nach dem Download der Listen; bis dahin liefen Anfragen ungefiltert (gemessen 0.1.0: rund 5 s).
- **Korrektur:** mitgelieferte Basis (Listen + kompilierte Engines, mit Manifest und SHA-256), synchron vor dem ersten Fenster geladen; ohne Basis werden Webanfragen angehalten, bis eine Engine existiert (höchstens 20 s, danach ehrliche Meldung «nicht geschützt»); Rückfall auf die vorherige Listenfassung, wenn eine Aktualisierung nicht kompiliert; Plausibilitätsprüfung gegen Schrumpfen.
- **Prüfung:** E2E `firststart-baseline`, `firststart-gate`, `firststart-timeout`, `firststart-corrupt-baseline`; `baseline.test.ts` (Basis, Rollback, Manipulation). **Ergebnis:** `firststart-baseline` und `firststart-gate` liefen während der Entwicklung erfolgreich, wurden nach den letzten Änderungen aber nicht wiederholt; `firststart-timeout` und `firststart-corrupt-baseline` siehe «Stand der Nachprüfung».

### BUG-002 bis BUG-008
| ID | Ursache | Korrektur | Prüfung |
| --- | --- | --- | --- |
| 002 | Interne und Webseiten liegen in getrennten Ansichten mit getrennter Historie | Übergangsstapel je Tab | E2E «BUG-002 …» |
| 003 | `autoplayPolicy` wird nur beim Erzeugen einer Ansicht gelesen | Generationszähler; sichtbarer Tab wird mit Historie, Scrollposition und Formularinhalt neu aufgebaut, Hintergrund-Tabs beim nächsten Zeigen; spielende Tabs werden nicht unterbrochen | E2E «BUG-003 …» |
| 004 | Je Tab eigener Abruf, keine Zusammenfassung gleichzeitiger Abrufe, kein Merken von Fehlschlägen | Cache je Sitzungsart mit Zusammenführung laufender Abrufe und Negativ-Cache | E2E «BUG-004 …» |
| 005 | Unbestätigte ausführbare Dateien wurden beim Beenden gelöscht, der Eintrag blieb «unterbrochen»; nach Absturz blieben Teildateien unter dem endgültigen Namen | Geordnetes Herunterfahren; Wiederherstellung beim Start (Teildatei löschen, Status richtigstellen); Pfad aus dem Speichern-Dialog sofort sichern | `restart-downloads`, `restart-downloads-crash` |
| 006 | Titel = Hostname | eigene Titel je Warnungsart | E2E «BUG-006 …» |
| 007 | Kein `login`-Handler | Anmeldeleiste in der vertrauenswürdigen Werkzeugleiste; nur Navigationen echter Tabs dürfen fragen (eingebettete fremde Inhalte nicht); Hinweis bei unverschlüsselter Verbindung; private Fenster getrennt | E2E «BUG-007 …» |
| 008 | Blockierte Bilder/Rahmen behielten ihren Platz | Inhaltsskript erhält die blockierten Adressen des Rahmens und nimmt genau diese Elemente aus dem Layout | E2E «BUG-008 …» |

### BUG-009 – AdGuard Base abgelehnt
- **Reproduktion:** Stufe «Strikt» aktivieren; Liste bleibt mit «line exceeds maximum length» fehlerhaft.
- **Ursache:** Zeilenlimit 20 000 Zeichen; die Liste enthält Regeln mit 23 069 Zeichen (Domainlisten).
- **Korrektur:** Limit 200 000 (schützt weiterhin vor Binärdaten). **Prüfung:** `filters.test.ts` («accepts the very long rules …»).

### BUG-010 – Reihenfolge beim Beenden
- **Ursache:** `before-quit` schloss die Datenbank; danach schlossen die Fenster und schrieben Fenstergrösse und Sitzung in die geschlossene Datenbank. Ergebnis: Ausnahme im Hauptprozess, Beenden hing in der Testumgebung, die zuletzt gespeicherte Sitzung konnte unvollständig sein.
- **Korrektur:** Sitzung wird in `before-quit` vollständig gespeichert und eingefroren; die Datenbank wird erst in `will-quit` geschlossen; spätes Schreiben wird erkannt.
- **Prüfung:** `restart-session`, `restart-crash`.

### BUG-011 – «Beim Beenden löschen»
- **Ursache:** Das Löschen ist asynchron, wurde aber nicht abgewartet – der Prozess war weg, bevor etwas gelöscht war. Die Liste der offenen Tabs (ebenfalls Verlauf) blieb gespeichert.
- **Korrektur:** Beenden wartet auf das Löschen (höchstens 8 s), Speicher wird geleert, Tab-Liste gelöscht. **Prüfung:** `restart-clear-on-exit`.

### BUG-012, BUG-013
- **012:** Beim Einschlafen eines Tabs wurde nur die Adresse gemerkt. Jetzt wird die Historie (mit Seitenzustand im Speicher, ohne Seitenzustand auf der Platte) gesichert und beim Aufwachen und nach einem Neustart wiederhergestellt. Prüfung: `restart-session`, `restart-crash`.
- **013:** Chromium meldet ein Seitensymbol nur, wenn es sich vom vorigen Dokument unterscheidet; das Symbol wurde bei jeder Navigation gelöscht. Jetzt nur beim Wechsel der Webseite. Prüfung: E2E «BUG-004 …».

### BUG-014 – Beschädigter Engine-Cache
- **Reproduktion:** `engine-content.bin` im Profil kürzen (Absturz oder volle Platte beim Schreiben), Browser starten.
- **Ursache:** Der Cache-Schlüssel stimmte weiter, also wurde nie neu kompiliert; das Laden scheiterte bei jedem Start erneut. Der Schutz blieb dauerhaft aus, nur in der Statuszeile stand ein Fehler.
- **Korrektur:** Lässt sich ein als aktuell geltender Cache nicht laden, wird er verworfen und aus den Listen auf der Platte neu gebaut. **Prüfung:** `firststart-corrupt-cache`. **Ergebnis:** bestanden (8. Dezember).

### BUG-015 – Hängender Filter-Compiler
- **Ursache:** Kein Zeitlimit für den Compiler-Prozess; der Zustand «aktualisiert gerade» blieb für immer, jede weitere Aktualisierung kehrte sofort zurück. Ohne Engine wurden zudem alle Seiten die volle Wartezeit angehalten, auch wenn klar war, dass keine Engine entstehen würde.
- **Korrektur:** Wächter (120 s) beendet den Prozess; endet ein Aktualisierungslauf ohne Engine, werden wartende Anfragen sofort freigegeben und der Zustand ehrlich gemeldet. **Prüfung:** `firststart-hung-compiler`, `firststart-timeout`. **Ergebnis:** beide bestanden (8. Dezember).

### BUG-016 – YouTube startet nicht von selbst
- **Reproduktion:** Neues Profil, YouTube-Video direkt öffnen: Player bleibt im Zustand «nicht gestartet».
- **Ursache:** Die Standardeinstellung «Medien mit Ton erst nach Interaktion» (Chromium-Richtlinie «user activation required») galt auch für YouTube. Andere Chromium-Browser erlauben dort über einen Engagement-Wert das Abspielen. Das war ein grosser Teil der in 0.1.0 gemessenen «Startverzögerung».
- **Korrektur:** Ausnahmeliste für Medienplattformen (YouTube, Vimeo, Twitch, …), je Webseite im Schutzmenü umstellbar. Die Ausnahme wirkt nur im obersten Dokument der erlaubten Webseite, nicht in Rahmen (ausser die Seite delegiert sie per `allow="autoplay"`) und nicht für andere Webseiten im selben Tab. Weil die Ausnahme technisch über eine Benutzeraktivierung erfolgt, verlangen Vollbild, Zeigersperre und Zwischenablage jetzt echte Eingaben im Tab.
- **Prüfung:** E2E «autoplay exception: only the allowed site itself …», `settings.test.ts` («autoplay exception»).

### BUG-017 – `$method=`-Regeln
- **Ursache:** Die Engine kennt die Option nicht und verwirft die Regel. Darunter die Regel der uBlock-Schnellkorrekturen gegen Werbe-Videodaten auf YouTube.
- **Korrektur:** Regeln mit Methode werden ohne die Option je Methode in kleine Zusatz-Engines kompiliert; Ausnahmen wirken über beide hinweg; Bedingungsblöcke (`!#if`) werden ausgewertet; Regeln mit weiteren unbekannten Optionen bleiben verworfen (nie breiter als gemeint).
- **Prüfung:** `tests/integration/method-rules.test.ts` (8 Tests).

### BUG-018 – Notfallskript
- **Ursache:** Ein Versuch wurde auch gezählt, wenn noch nichts zu tun war (Länge des Clips unbekannt); nach drei solchen Ereignissen gab das Skript auf.
- **Korrektur:** Nur echte Eingriffe zählen; zusätzlich Reaktion auf `durationchange`. **Prüfung:** E2E «YouTube module: with the preventive patch switched off …».

### MEAS-001 bis MEAS-004 – Messfehler
- **001:** Die Videomessung von 0.1.0 (588 von 1934 Bildern verworfen) und die YouTube-Messung liefen, während der Bildschirm im Energiesparmodus war; Windows meldet dann alle Fenster als verborgen, Chromium drosselt die Darstellung. Messwerkzeuge halten den Bildschirm jetzt wach und prüfen `document.visibilityState` in jeder Probe.
- **002:** YouTube zeigt in einem neuen Profil einen Cookie-Dialog **in der Seite**; solange er offen ist, hält der Player jedes Video an. Die Messung von 0.1.0 erkannte nur die separate Consent-Seite. Jetzt wird auch der Dialog mit «Alle ablehnen» beantwortet und die Messung bricht ab, falls er offen bleibt.
- **003:** OpenNull kennt keinen `--window-size`-Schalter; sein Fenster war kleiner als das der anderen Browser. Alle Fenster werden jetzt von aussen auf dieselbe Grösse gesetzt; die Seitengrösse wird je Browser protokolliert. Die zunächst vermutete Folge – deshalb die niedrigere Auflösung in OpenNull – hat sich **nicht bestätigt**: auch bei gleicher Fenstergrösse wählt YouTube in OpenNull 480–720 Zeilen. Ursache offen (siehe YOUTUBE_TEST_REPORT.md).
- **004:** Scheiterte der Start eines Browsers nach dem Prozessstart, liefen seine Prozesse weiter und verfälschten nachfolgende Messungen. Jetzt werden sie beendet.

### ENV-001 – GPU-Prozess-Absturz bei langen Programmpfaden
Exitcode `0xC0000409` (Stack-Buffer-Overrun, «fail fast») im GPU-Prozess, sobald Ton startet – beobachtet nur, wenn die ausführbare Datei in einem Pfad mit mehr als etwa 220 Zeichen liegt und die GPU-Sandbox aktiv ist. Im GPU-Prozess ist NVIDIAs Aufnahmemodul `nvspcap64.dll` geladen (auch bei kurzen Pfaden, dort ohne Absturz); ob es die Ursache ist, ist nicht bewiesen. Die installierten Pakete sind nicht betroffen (kurze Pfade). Die Tests und Messwerkzeuge verwenden in diesem Fall eine Kopie der Laufzeit in einem kurzen Pfad – das ist ausdrücklich ein Umgehungsweg für die Entwicklungsumgebung, keine Behebung. Offen.

### TEST-001 – Verdeckte Fenster
- **Ursache:** Windows meldet verdeckte Fenster als «nicht sichtbar» (Occlusion), die Seite bekommt dann keine Eingaben. Der Popup-Test scheiterte, wenn andere Fenster darüber lagen.
- **Korrektur:** Testprozesse schalten die Occlusion-Erkennung ab (nur Testumgebung). Zusätzlich prüft ein Test, dass Hintergrund-Tabs im Browser korrekt als verborgen gelten.

### TEST-002 – `firststart-timeout` schlug fehl
- **Beobachtung:** Start ohne Basis und ohne erreichbare Listenserver. Die funktionalen Prüfungen bestanden; die letzte scheiterte: im Text der Startseite fehlte der Hinweis «Es sind noch keine Filterlisten geladen …».
- **Ursache:** Fehler im Test, nicht im Browser. Seit BUG-015 werden Seiten in diesem Zustand sofort freigegeben; der ganze Test dauert nur noch rund 250 ms. Der Test las den Seitentext einmal – zu diesem Zeitpunkt hatte die Startseite («OpenNull / Kontrollzentrum öffnen») den Filterstatus noch nicht erhalten.
- **Korrektur:** Der Test wartet bis zu 10 s auf den Hinweis und meldet bei Fehlschlag Adresse und Text der Seite. **Ergebnis:** bestanden; der Hinweis erscheint.

### DL-001 – Gesperrte Datei beim Beenden
- **Ursache:** `DownloadService.shutdown()` löschte unbestätigte Dateien ohne Fehlerbehandlung (`rmSync` mit `force` übergeht nur fehlende Dateien, keine gesperrten). Der erste Fehler (z. B. `EBUSY`, wenn ein Virenscanner die Datei offen hält) beendete die Schleife; weil `downloads.shutdown()` und `windows.markCleanExit()` im selben `try` standen, wurde auch die Sitzung nicht gespeichert. Dasselbe Muster in `will-quit` konnte `db.close()` überspringen.
- **Korrektur:** Jeder Download wird einzeln aufgeräumt; ein Fehler wird mit Code und Pfad protokolliert (`cleanupFailures`). Der Eintrag bleibt in der Datenbank offen, damit der nächste Start die Datei löscht; bis dahin zeigt die Liste ihn als beendet. Die Schritte beim Beenden laufen unabhängig voneinander (`shutdown-steps.ts`). Zur Laufzeit werfen gesperrte Dateien keine unbehandelte Ausnahme mehr.
- **Prüfung:** `tests/integration/downloads.test.ts` (simulierter Löschfehler, danach Start mit weiterhin gesperrter und mit freigegebener Datei). Schlägt mit dem alten Code fehl.
- **Bekannte Grenze:** Private Downloads werden absichtlich nicht gespeichert; bleibt deren Datei gesperrt, wird sie nur protokolliert.

### DL-002 – Wiederherstellung nur der neuesten 5.000 Downloads
- **Ursache:** `recoverAfterRestart()` lud die 5.000 neuesten Einträge und filterte danach nach offenen Status.
- **Korrektur:** `DownloadStore.listOpen()` fragt `progressing`, `paused` und `awaiting-confirmation` direkt in SQLite ab. Gemessen (`scripts/bench-download-recovery.ts`, Median aus 30 Läufen): 5.000 Einträge 9,2 → 0,24 ms; 20.000 Einträge 24,6 → 3,7 ms, dabei fand die alte Abfrage nur 10 von 40 offenen Einträgen.
- **Prüfung:** `tests/integration/downloads.test.ts` (offene Einträge hinter 5.000 neueren; abgeschlossene behalten Datei und Status).

### PKG-001 – Pakete ohne Scriptlets und ohne Filter-Basis
- **Reproduktion:** `npm run dist` und die Archivliste ansehen: `dist/assets/` fehlte, `resources/baseline` ebenfalls.
- **Ursache:** Die Paketkonfiguration (`electron-builder.config.cjs`) wurde nicht an die mitgelieferte Scriptlet-Bibliothek und die Filter-Basis angepasst. Ein so gebautes Paket hätte ohne Scriptlets (Integritätsprüfung schlägt mangels Datei fehl) und beim ersten Start ohne Schutz gearbeitet, bis Listen heruntergeladen sind. Betraf nur Pakete aus diesem Branch; 0.1.0 hatte beides noch nicht.
- **Korrektur:** `dist/assets/**` im Archiv, Basis-Daten als `extraResources` nach `resources/baseline`.
- **Prüfung:** `tests/unit/packaging.test.ts` (schlägt mit der alten Konfiguration fehl); Rauchtest der gebauten Pakete (`scripts/compare/smoke-packaged.mjs`) am 8. Dezember: entpackt, portabel und installiert je 11 von 11 Prüfungen bestanden (153 Scriptlets, 351.763 Netzwerkregeln ab dem ersten Start, Quelle «baseline»).

### SEC-006 – Schalter, die Schutz abschalten
- **Reproduktion (vorher):** Installiertes Programm mit `--remote-debugging-port=9222` starten: Über den Port lassen sich alle Seiten, Cookies und Eingaben des echten Profils fernsteuern und auslesen. Ebenso wurden `--ignore-certificate-errors`, `--disable-web-security` usw. angenommen.
- **Korrektur:** `command-line.ts`, ganz am Anfang von `main.ts` und nur im installierten/portablen Programm. Schalter, die Chromium erst später liest, werden entfernt. Fern-Debugging bleibt nur mit eigenem Profil (`--user-data-dir`) möglich, wie in Chrome ab Version 136. `--no-sandbox`, `--disable-setuid-sandbox` und `--js-flags` wirken schon beim Prozessstart, bevor eigener Code läuft. Ein Entfernen kommt dort zu spät; bei `--no-sandbox` hing der Browser dann sogar (beobachtet). Das Programm zeigt deshalb eine Meldung und startet nicht.
- **Prüfung:** `tests/security/hardening.test.ts`. Gegen das gebaute Programm prüft `scripts/compare/verify-hardening.mjs`, 9 von 9 bestanden:
  - Port bleibt zu ohne eigenes Profil.
  - Abgelaufenes Zertifikat bleibt gesperrt.
  - Seiten- und GPU-Prozesse laufen in der Sandbox.
  - Same-Origin-Policy gilt.
  - Kein Start mit `--no-sandbox` oder `--js-flags`.

### SEC-007 – «Bild speichern»
- **Ursache:** Das Kontextmenü rief `downloadURL` mit der Bildadresse der Seite auf, ohne das Schema zu prüfen.
- **Korrektur:** Nur noch `http(s)`, `blob:` und `data:image/…` (`isSavableResourceUrl`). **Prüfung:** `hardening.test.ts`.

### SEC-008 – Importe ohne Grenze vor dem Lesen
- **Ursache:** Lesezeichen- und Datenimport lasen die ganze Datei und prüften danach die Länge; der Import einer Filterliste hatte keine Grenze.
- **Korrektur:** `readTextFileLimited` prüft die Grösse vor dem Lesen und liest höchstens die Grenze + 1 Byte. **Prüfung:** `hardening.test.ts`.

### SEC-009 – Update-Prüfung
- **Ursache:** Abfrage von `releases/latest`; GitHub liefert dort keine Vorabversionen, und dieses Projekt veröffentlicht nur Vorabversionen. Eine 404-Antwort wurde als «keine neuere Version» gemeldet. Der Versionsvergleich ignorierte Zusätze wie `-dev`.
- **Korrektur:** Versionsliste mit Vorabversionen, Vergleich nach Semantic Versioning, nicht erreichbare Liste wird als Fehler gemeldet. **Prüfung:** `hardening.test.ts`.
- **Offen:** Das Repository ist privat; ohne Anmeldung antwortet GitHub mit 404. Die Prüfung findet erst Versionen, wenn die Versionsliste öffentlich ist.
