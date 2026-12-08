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

## 6. Paketierung

| Schritt | Ergebnis |
| --- | --- |
| Frischer `git clone` in kurzem Pfad, `npm ci` | 6 s, 348 Pakete |
| Typprüfung und 98 Tests im Klon | bestanden |
| Produktions-Build | 0,4 s |
| `OpenNull-0.1.0-x64-setup.exe` | 116,2 MB, SHA-256 `0048b04a5ce170fc22239fc3d609e5333047d59267587f9d5613e2b9291d0db6` |
| `OpenNull-0.1.0-x64-portable.exe` | 105,7 MB, SHA-256 `0c0aede6d4fb3152c0e7c5cc0e5c7c974389b9d83fbc7173b79a72e3510f1b71` |
| Electron Fuses | angewendet |
| Signierung | **keine** |
| Gepacktes Programm starten | Fenster «Neuer Tab – OpenNull», Datenbank angelegt, 12 Listen geladen, 3 Engines kompiliert, sauberes Beenden |
| Stille Installation in Testordner | Exit-Code 0, Programm, Deinstallationsprogramm, Verknüpfungen und Registry-Eintrag vorhanden |
| Installiertes Programm starten | läuft |
| Stille Deinstallation | Exit-Code 0, Programm, Verknüpfungen und Registry-Eintrag entfernt |

Die portable `.exe` selbst wurde nicht gestartet; geprüft wurde der identische entpackte Programmordner.
Der Start über den Installer-Assistenten (mit Oberfläche) wurde nicht durchgeklickt.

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
