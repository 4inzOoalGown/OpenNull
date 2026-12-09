# Testbericht

Version 0.1.0 · gemessen am 8. Dezember 2026 · Electron 45.6.1, Chromium 156.0.8078.129
Rechner: AMD Ryzen 7 7800X3D (8 logische Prozessoren laut System), 47 GB RAM, Windows 11 Pro 26200 · Standort der Messung: Schweiz

Alle Zahlen in diesem Bericht sind gemessen. Rohdaten liegen in [docs/reports/](reports/).
Wo etwas nicht gemessen oder nicht bestanden wurde, steht es ausdrücklich da.

## 1. Zusammenfassung

| Prüfung | Ergebnis |
| --- | --- |
| Typprüfung (TypeScript strict) | fehlerfrei |
| Unit-, Integrations-, Sicherheitstests | **98 von 98** bestanden |
| End-to-End-Tests im echten Browser | **35 von 35** bestanden |
| Öffentliche Webseiten (12) | alle geladen, keine Abstürze |
| YouTube, Werbung mit Schutz | in 4 von 4 Videos **keine Werbung angezeigt** |
| YouTube, Nebenwirkung | **Videostart um 4,6 bis 12,8 s verzögert** (nicht behoben) |
| Installer und portable Version | gebaut, Installation/Start/Deinstallation geprüft |
| Bekannte kritische Sicherheitsprobleme im eigenen Code | keine bekannt; kein externes Audit |

## 2. Automatisierte Tests

### 2.1 Unit, Integration, Sicherheit (`npm test`, 98 Tests, ~0,5 s)

| Datei | Tests | Inhalt |
| --- | --- | --- |
| `tests/unit/url.test.ts` | 10 | Adressleisten-Eingabe (URL oder Suche), lokale Hosts, gefährliche Schemata |
| `tests/unit/settings.test.ts` | 12 | sichere Standardwerte, Bereinigung ungültiger Werte, Schutzstufen, Validatoren |
| `tests/unit/privacy.test.ts` | 9 | Tracking-Parameter inkl. Schutz von Anmelde-/Zahlungs-/signierten Adressen, SponsorBlock-Client |
| `tests/unit/misc.test.ts` | 11 | Tastenkürzel, Lesezeichen-Import/-Export, Vollständigkeit der Übersetzungen |
| `tests/integration/database.test.ts` | 11 | Migrationen, Persistenz, beschädigte Datenbank, alle Datenspeicher |
| `tests/integration/filters.test.ts` | 25 | Engine-Adapter, Listenprüfung, Download-Grenzen, Rollback, Kompilierung und Cache |
| `tests/security/policies.test.ts` | 20 | Navigationsregeln, HTTPS-Bevorzugung, Dateinamen und Pfade, Pop-ups, Berechtigungen, ähnliche Adressen |

Diese Tests fanden zwei echte Fehler, die vor diesem Stand behoben wurden: Die Berechtigungszuordnung behandelte
den Namen `__proto__` als bekannte Berechtigung (Prototyp-Falle, an fünf Stellen korrigiert), und `.bin` galt
fälschlich als ausführbare Endung.

### 2.2 End-to-End (`npm run test:e2e`, 35 Tests, ~25 s)

Der Testlauf startet den echten Browser mit temporärem Profil und steuert ihn gegen lokale Testseiten
(`*.localhost`). Die Filterlisten des Tests enthalten Regeln für diese Seiten; nur die Scriptlet-Bibliothek wird aus
dem Netz geladen.

Auch diese Tests deckten Fehler auf, die behoben sind: Ausführbare Downloads liessen sich über «Pause» nicht
zuverlässig zurückhalten (jetzt neutraler Dateiname bis zur Bestätigung); bei der Sitzungswiederherstellung wurde
der erste Tab immer mitgeladen; Warnseiten wurden durch Chromiums eigene Fehlerseite verdrängt.

| Bereich | Geprüft |
| --- | --- |
| Start | Fenster, Toolbar, Neuer-Tab-Seite |
| Filter | Download, Kompilierung im Hilfsprozess, Laden aus dem Cache ohne Neuparsen, Aktualisierung, manipulierte Liste, Rollback, eigene Regeln |
| Seiten und Tabs | Darstellung, Anlegen, Wechseln, Anheften, Duplizieren, Verschieben, Schliessen, Wiederherstellen, Vor/Zurück, Neuladen |
| Werbeblockierung | Skript, Iframe, Zählpixel, `fetch`, XHR blockiert (Anfrage erreicht den Server nie); Ausnahmeregel; statische und nachgeladene Werbeflächen ausgeblendet; `:has-text`, `:upward`, `:remove`; Scriptlet vor dem ersten Seitenskript; mehrere gleichartige Scriptlets; Redirect-Ressource; Ausnahme pro Webseite; globaler Schalter |
| Pop-ups | automatisches Pop-up blockiert, Pop-up nach Klick erlaubt, zweites Pop-up desselben Klicks blockiert, Werbeziel blockiert, nachträgliche Freigabe |
| Schutz | Warnseite bei Dokument-Regel, gefährliche Seite vor dem Laden blockiert (auch mit Ausnahme), ähnliche Adresse, Tracking-Parameter, ungültiges Zertifikat ohne Umgehung |
| Sicherheit | keine privilegierten Objekte in Webseiten; interne Adressen und Dateien nicht erreichbar; 4 IPC-Aufrufe aus Web-Ursprung abgelehnt; nicht registrierte interne Ansicht abgelehnt; falscher Geltungsbereich, unbekannte Methode, falsche Typen, unbekannte Schlüssel, `javascript:`-Adressen abgelehnt; feindlicher Einstellungs-Patch bleibt wirkungslos; XSS-Versuche über Verlauf und Lesezeichen; CSP blockiert `eval`, Inline-Skript und Netzwerkzugriff |
| Private Fenster | keine Cookies/Speicher aus der normalen Sitzung, kein Verlauf, nichts sickert zurück, nach Schliessen leer |
| Daten | Verlauf, Lesezeichen, Einstellungen in der Datenbank, Schutzstufen-Logik |
| Downloads | Datei gespeichert, Mark of the Web, kein Überschreiben, ausführbare Datei zurückgehalten / verworfen / bestätigt, Pfadangriff im Dateinamen entschärft |
| Berechtigungen | Abfrage erscheint, Ablehnung wirkt, «einmalig» wird nicht gespeichert, «immer» wird gespeichert, USB abgelehnt |
| Stabilität | Ruhezustand und Aufwecken, Sitzung speichern und wiederherstellen, Absturz eines Tabs beeinträchtigt andere nicht |
| Werkzeuge | Seitensuche, Zoom, PDF-Export |
| Oberfläche | 8 interne Seiten und alle 18 Einstellungsbereiche rendern ohne Konsolenfehler; Schild-Zähler stimmt |

### 2.3 Nicht automatisiert geprüft

Drucken (Systemdialog), Vollbild, Bild-in-Bild, Ziehen von Tabs mit der Maus, Tab-Gruppen in der Oberfläche,
native Kontextmenüs, Import aus Chrome/Edge/Brave, Daten-Export und -Import über den Dateidialog,
«Browser vollständig zurücksetzen», HTTPS-Rückfall auf HTTP mit einer echten Gegenstelle,
Kamera- und Mikrofonfreigabe mit echten Geräten, Verhalten mit mehreren Bildschirmen und hoher DPI-Skalierung.
Die zugrunde liegende Logik ist jeweils durch Unit-Tests oder verwandte End-to-End-Tests abgedeckt, die Bedienung selbst nicht.

## 3. Öffentliche Webseiten (`npm run test:live`)

Jede Seite einmal geladen, Schutzstufe «Standard», frisches Profil ohne Cookies.

| Seite | geladen | blockierte Werbeanfragen | blockierte Tracker | Bemerkung |
| --- | --- | --- | --- | --- |
| de.wikipedia.org | ja | 0 | 1 | |
| duckduckgo.com (Suche) | ja | 0 | 24 | |
| google.com (Suche) | ja | 0 | 11 | |
| bing.com (Suche) | ja | 0 | 4 | |
| reddit.com | ja | 1 | 8 | |
| github.com/login | ja | 0 | 2 | Anmeldeformular dargestellt; Anmeldung selbst nicht durchgeführt |
| spiegel.de | ja | 5 | 0 | Einwilligungsdialog der Seite wird angezeigt |
| theguardian.com | ja | 0 | 12 | |
| 20min.ch | ja | 3 | 4 | Einwilligungsdialog wird angezeigt (Stufe «Standard» blendet ihn nicht aus) |
| chip.de | ja | 1 | 2 | Werbung entfernt; beim ersten Lauf blieb oben eine leere «Anzeige»-Fläche (siehe unten) |
| amazon.de | ja | 1 | 12 | |
| x.com | ja | 0 | 0 | Seite verlangt Anmeldung; kein Inhalt ohne Konto |

Die niedrigen Zahlen bei Nachrichtenseiten entstehen, weil ohne Einwilligung kaum Werbung nachgeladen wird.
Nicht geprüft: Anmeldungen mit echten Konten (OAuth, Banking, Zahlungsabläufe), Online-Shops über die Startseite hinaus.

**Leere Werbefläche bei chip.de.** Ursache war fehlende Unterstützung prozeduraler Filter. Sie wurde danach eingebaut
und ist durch einen End-to-End-Test abgedeckt; die Seite selbst wurde danach **nicht erneut** aufgerufen.

**Adblock-Testseite.** Die vorgesehene Seite (d3ward.github.io/toolz) ist eingestellt. Eine unabhängige Prozentzahl
«X % der Testadressen blockiert» liegt deshalb nicht vor.

### Web-Standards

| Funktion | Ergebnis |
| --- | --- |
| WebAssembly, WebGL, WebGL 2, WebGPU | verfügbar |
| IndexedDB, localStorage, Cookies | funktionieren |
| Service Worker (Registrierung), WebSocket (Echo), WebRTC (`RTCPeerConnection`), Web Audio | funktionieren |
| Bild-in-Bild-API, Vollbild-API | verfügbar |
| Codecs laut `canPlayType` | H.264, AAC, HEVC, VP9, AV1, Opus: «probably» |
| Widevine-DRM | **nicht verfügbar** (`NotSupportedError`) |
| `navigator.webdriver` | `false` |
| User-Agent | wie unverändertes Chrome 156, ohne Electron- oder Produktkennung |

Progressive Web Apps (Installation) und OAuth-Abläufe wurden nicht geprüft.

## 4. YouTube

Vier stark monetarisierte Videos, je 30 Sekunden beobachtet, ohne Anmeldung, ohne Eingriff in die Wiedergabe.
Als Gegenprobe zwei der Videos mit abgeschalteter Werbeblockierung.

| Video | Schutz | Sekunden mit Werbung im Player | Video startet nach | Position nach 30 s | sichtbare Seitenleisten-Anzeigen |
| --- | --- | --- | --- | --- | --- |
| kJQP7kiw5Fk | an | 0 | 12,4 s | 18,5 s | 0 |
| 9bZkp7q19f0 | an | 0 | 4,6 s | 26,3 s | 0 |
| JGwWNGJdvx8 | an | 0 | 4,7 s | 26,2 s | 0 |
| OPf0YbXqDm0 | an | 0 | 12,8 s | 18,2 s | 0 |
| kJQP7kiw5Fk | **aus** | 9 | 12,3 s | 18,4 s | 1 |
| 9bZkp7q19f0 | **aus** | 29,5 (läuft bei Messende noch) | – | – | 2 |

In einem früheren Lauf desselben Tages lief ohne Schutz ein 15-Sekunden-Werbeclip vor kJQP7kiw5Fk.

**Was nachgewiesen ist**

- Pre-Roll-Werbung wurde mit Schutz in 4 von 4 Fällen nicht angezeigt und nicht abgespielt.
- Anzeigen in der Seitenleiste neben dem Video: mit Schutz 0, ohne Schutz 1 bis 2.
- Player, Kommentarbereich und Empfehlungen sind vorhanden; keine Fehlermeldung, kein Hinweis auf Adblocker.
- Suchergebnisse: 20 Ergebnisse, 0 sichtbare Anzeigenplätze (Gegenprobe ohne Schutz fehlt).
- Shorts: Player lädt nach Ablehnen des Einwilligungsdialogs, im ersten Clip keine Anzeige (kein Durchblättern getestet).

**Was nicht funktioniert oder nicht belegt ist**

- **Verzögerter Start.** Mit Schutz puffert der Player 4,6 bis 12,8 Sekunden, bevor das Video beginnt. Die Wartezeit
  trat in drei Varianten gleich auf (Scriptlets an; Scriptlets aus mit Überspringen; nur Netzwerkfilter) und ist damit
  eine serverseitige Massnahme von YouTube, die an die Dauer des Werbeplatzes gekoppelt ist. Die uBlock-Liste
  «Quick fixes» vom 5. Dezember 2026 hebt sie in dieser Messung nicht auf.
- Eine Vergleichsmessung mit uBlock Origin in Chrome am selben Anschluss wurde nicht gemacht. Ob die Verzögerung dort
  ebenfalls auftritt, ist offen.
- **Nicht gemessen:** Mid-Roll- und Post-Roll-Werbung, Werbung zwischen Shorts, Werbung auf der Startseite (ein neues
  Profil zeigt dort keinen Feed), angemeldete Konten, Livestreams, Playlists, Untertitel, Auflösungswechsel, Vollbild.
- Von 35 für YouTube erzeugten Scriptlets schlug eines fehl (Dekodierfehler der Engine bei einem `%` im Argument);
  das ist im Adapter behoben und per Unit-Test abgesichert.
- Drei YouTube-Regeln der Listen unterstützt die Engine nicht (ein HTML-Filter, eine `method=`-Regel, eine `badfilter`-Regel).

**Behobener Fehler aus diesen Tests.** Beim ersten Lauf blieb YouTube mit Schutz im Lade-Skelett hängen: Mehrere
Scriptlets deklarierten dieselbe Hilfsklasse und kollidierten. Jedes Scriptlet läuft jetzt in einem eigenen Block;
ein End-to-End-Test mit fünf gleichartigen Scriptlets verhindert die Wiederkehr.

**SponsorBlock** ist umgesetzt (Abfrage, Prüfung der Antwort, Überspringen), aber nur durch Unit-Tests des Clients
geprüft, nicht an einem echten Video.

## 5. Leistung

<!-- BENCH -->
### 5.1 Filterengine (`npm run bench`)

Echte Listen der Stufe «Standard», gemessen in Node.js v26.14.0 ausserhalb des Browsers.

| Messgrösse | Wert |
| --- | --- |
| Netzwerkregeln / kosmetische Regeln | 323'802 / 46'591 |
| Alle Listen parsen und drei Engines serialisieren (im Hilfsprozess) | 1'125 ms |
| Serialisierte Engines laden (Werbung / Tracker-Klassifizierung / Sicherheit) | 9.7 / 2.7 / 23.3 ms (Median aus 5) |
| Grösse auf der Festplatte | 7.8 / 2.2 / 20.2 MB |
| Prüfung einer Anfrage (Werbe-Engine) | 10.01 µs, entspricht 99'873 Anfragen pro Sekunde |
| Prüfung einer Anfrage (Sicherheits-Engine) | 2.92 µs |
| Kosmetische Regeln für eine Seite nachschlagen | 14.4 µs |

Die Stichprobe umfasst 30 typische Adressen (300'000 Durchläufe); 53 % davon werden blockiert.
Im laufenden Browser zeigt der Taskmanager den tatsächlichen Mittelwert pro Anfrage an.

### 5.2 Vergleich mit Microsoft Edge (`scripts/bench-compare.ps1`)

OpenNull 0.1.0.0 (gepackte Version) gegen Microsoft Edge 151.0.4129.78. Beide mit frischem, temporärem Profil, ohne Erweiterungen,
auf demselben Rechner nacheinander gemessen.

| Messgrösse | OpenNull | Edge |
| --- | --- | --- |
| Start bis Hauptfenster, Median aus 5 Warmstarts | 478 ms | 281 ms |
| Einzelwerte | 483, 496, 478, 446, 439 | 299, 281, 274, 292, 251 |
| Privater Speicher mit 1 Tab (Prozesse) | 353 MB (5) | 341 MB (8) |
| Privater Speicher mit 5 Tabs (Prozesse) | 598 MB (9) | 556 MB (12) |
| Privater Speicher mit 10 Tabs (Prozesse) | 1'083 MB (14) | 955 MB (17) |
| Privater Speicher mit 20 Tabs (Prozesse) | 1'952 MB (24) | 1'538 MB (27) |

Methode: Startzeit = Zeit vom Erzeugen des Prozesses bis das Hauptfenster existiert. Speicher = Summe der privaten Bytes aller
Prozesse der Instanz, 30 Sekunden nach dem Start mit N identischen Wikipedia-Artikeln.

**Einordnung.** Edge startet schneller (281 gegen 478 ms). OpenNull lädt beim Start drei Filter-Engines in den Hauptprozess (zusammen rund 30 MB auf der Festplatte).
Zuwachs pro zusätzlichem Tab zwischen 1 und 20 Tabs: OpenNull 84 MB, Edge 63 MB.
Wikipedia enthält keine Werbung; der Vergleich misst also die Browser selbst, nicht die Ersparnis durch Werbeblockierung.
Edge lief dabei mit seinen Standardfunktionen (Seitenleiste, Dienste), OpenNull mit Schutzstufe «Standard».
Jede Konfiguration wurde einmal gemessen; Streuung zwischen Läufen ist nicht erfasst.

### 5.3 Ladezeiten mit und ohne Schutz (`npm run bench:browser`)

Navigation-Timing `loadEventEnd`, Cache vor jedem Laden geleert, je 3 Ladevorgänge pro Modus in wechselnder Reihenfolge, Median.
Profil ohne Cookies, die Seiten zeigen also ihren Einwilligungsdialog.

| Seite | mit Schutz | ohne Schutz | übertragen mit / ohne | blockierte Anfragen |
| --- | --- | --- | --- | --- |
| de.wikipedia.org | 246 ms | 225 ms | 349 / 349 KB | 1 |
| spiegel.de | 380 ms | 336 ms | 386 / 386 KB | 4 |
| chip.de | 353 ms | 353 ms | 464 / 464 KB | 4 |
| theguardian.com | 591 ms | 403 ms | 497 / 497 KB | 12 |
| 20min.ch | 749 ms | 821 ms | 2'335 / 2'406 KB | 7 |

Die Werte schwanken mit dem Netz; bei drei Ladevorgängen sind Unterschiede von wenigen hundert Millisekunden nicht belastbar.
**In dieser Messung ist kein Geschwindigkeitsgewinn durch die Werbeblockierung nachweisbar.** Ohne erteilte Einwilligung laden die Seiten kaum Werbung nach, die blockiert werden könnte.
Ein Ladezeit-Vergleich mit Edge wurde nicht durchgeführt.

### 5.4 CPU-Auslastung bei Videowiedergabe

YouTube-Video in 1280x720, 30 Sekunden Wiedergabe, Summe aller Browser-Prozesse (100 % = ein logischer Prozessor, 8 vorhanden):
Mittel **15.3 %**, Maximum 20.5 %, verworfene Bilder 588 von 1934, Speicher 1'520 MB.

Der hohe Anteil verworfener Bilder ist nicht untersucht (möglicherweise war das Fenster während der Messung verdeckt); siehe Roadmap.
Ein Vergleich mit Edge unter identischen Bedingungen wurde hier nicht durchgeführt (dort läuft vor dem Video Werbung).

### 5.5 Stabilität bei wiederholter Nutzung

300 Zyklen «Tab öffnen, lokale Seite laden, Tab schliessen» in 40 Sekunden; Speicher jeweils nach 3 Sekunden Pause gelesen.

| Zyklus | Hauptprozess (RSS) | alle Prozesse (Working Set) | Prozesse |
| --- | --- | --- | --- |
| 0 | 231 MB | 1'344 MB | 8 |
| 100 | 183 MB | 1'357 MB | 8 |
| 200 | 177 MB | 1'226 MB | 8 |
| 300 | 183 MB | 1'251 MB | 8 |

Ladefehler: 0. Offene Tabs vorher/nachher: 2/2. Zuwachs im Hauptprozess: -48 MB,
insgesamt: -93 MB. Das ist ein Kurztest über rund eine Minute; ein Dauertest über Stunden mit echten Webseiten steht aus.

### 5.6 Kosten des automatischen Ablehnens von Cookie-Bannern (`BENCH_PARTS=consent npm run bench:browser`)

Lokale Seite mit sechs Frames fremder Herkunft (eigene Prozesse), ohne Cookie-Dialog – der häufigste Fall, in dem
nur gesucht und nichts gefunden wird. Einstellung abwechselnd aus und an, je 24 Ladevorgänge nach einem Aufwärmlauf;
9. Dezember 2026, Windows 11 x64.

| | aus | an |
| --- | --- | --- |
| Ladezeit bis `load`, Median (p10–p90) | 70,2 ms (66,5–81,6) | 81,4 ms (74,1–137,2) |
| CPU-Zeit aller Seitenprozesse in den 3 s nach dem Laden, Median (p10–p90) | 116 ms (89–234) | 159 ms (128–296) |
| lange Aufgaben (> 50 ms) auf der Seite | 0 | 0 |

Ursachen: Das Content-Skript ist mit der Bibliothek 243 statt 42 KB gross; Kompilieren kostet in V8 2,4 statt 0,4 ms pro
Frame (Median über 60 Läufe in Node). Dazu kommt pro Hauptseite die Übergabe der allgemeinen Regeln (908 Regeln,
364 KB; eine Kopie mit `structuredClone` kostet in Node 3,3 ms im Median). Die Einstellung «aus» spart nur die Regeln, nicht das grössere Skript.

### 5.7 Nicht gemessen

- Ladezeiten und CPU-Auslastung im Vergleich mit einem anderen Browser.
- Stabilität bei mehrstündiger Nutzung.
- Verhalten auf langsamer Hardware (der Messrechner ist überdurchschnittlich schnell).
<!-- /BENCH -->

## 6. Paketierung

| Schritt | Ergebnis |
| --- | --- |
| Frischer `git clone` in kurzem Pfad, `npm ci` | 6 s, 348 Pakete |
| Typprüfung und 98 Tests im Klon | bestanden |
| Produktions-Build | 0,4 s |
| `OpenNull-0.1.0-x64-setup.exe` | 116,2 MB, SHA-256 `e9a4af1f8fb1ad1c6eda500c45ec274d956117a11434e7b24d8d0fbb12199df0` |
| `OpenNull-0.1.0-x64-portable.exe` | 105,7 MB, SHA-256 `dd51104096fe11772a85c62d9d8a59f5011dc24e0c127ff5627468420f2b449c` |
| Electron Fuses | angewendet |
| Signierung | **keine** |
| Gepacktes Programm starten | Fenster «Neuer Tab – OpenNull», Datenbank angelegt, 12 Listen geladen, 3 Engines kompiliert, sauberes Beenden |
| Stille Installation in Testordner | Exit-Code 0, Programm, Deinstallationsprogramm, Verknüpfungen und Registry-Eintrag vorhanden |
| Installiertes Programm starten | läuft |
| Stille Deinstallation | Exit-Code 0, Programm, Verknüpfungen und Registry-Eintrag entfernt |

| Portable Version starten | läuft; Profil `OpenNull-Data` entsteht neben der Datei |
| Echtes Fenster (`tests/e2e/window-check.ps1`) | native Fensterknöpfe vorhanden; Verschieben per Maus an der Tab-Leiste funktioniert (88 × 66 Pixel bewegt) |

Der Installer-Assistent mit Oberfläche wurde nicht durchgeklickt (nur die stille Installation). Die Pakete stammen aus
Commit `fb1ee3f`; die Start- und Speichermessung in Abschnitt 5.2 lief mit dem Paket aus dem vorherigen Commit, das
sich nur in einer Anzeige der Neuer-Tab-Seite unterscheidet.

## 7. Abgleich mit den Abschlusskriterien

| Kriterium | Stand |
| --- | --- |
| Browser startet | erfüllt (Entwicklungsmodus, gepackt, installiert) |
| Externe Webseiten werden dargestellt | erfüllt (12 Seiten) |
| Mehrere Tabs funktionieren | erfüllt |
| Werbung wird nachweislich blockiert | erfüllt (lokal exakt, öffentlich gezählt) |
| Pop-ups werden nachweislich blockiert | erfüllt (lokale Testseite; an öffentlichen Seiten nicht gezielt geprüft) |
| Filterlisten können aktualisiert werden | erfüllt |
| YouTube getestet, Erfolg dokumentiert | erfüllt, mit der genannten Einschränkung |
| Normale Videowiedergabe zuverlässig | **teilweise**: Wiedergabe läuft, Start ist auf YouTube verzögert |
| Webseiten erreichen keine privilegierten Funktionen | erfüllt nach den durchgeführten Tests |
| Einstellungen werden dauerhaft gespeichert | erfüllt |
| Private Sitzungen sind isoliert | erfüllt |
| Keine bekannten unbehandelten kritischen Sicherheitsprobleme | im eigenen Code keine bekannt; **offen: unsignierte Pakete, kein Update-Kanal** |
| Automatisierte Tests laufen erfolgreich | erfüllt (133) |
| Reproduzierbarer Windows-Build | erfüllt für die Bündel; Pakete nicht bitgenau |
| Einschränkungen dokumentiert | erfüllt |
