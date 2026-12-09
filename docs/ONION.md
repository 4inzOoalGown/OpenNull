# OpenNull Onion – Tor-Fenster

Stand: 9. Dezember 2026, Branch `v0.2.0-dev`. Tor 0.4.9.18 (Tor Expert Bundle 16.0.4), Electron 45.6.1 / Chromium 156.

> **OpenNull Onion ist nicht gleichwertig mit dem Tor Browser.** Es leitet den Verkehr eigener Fenster über das
> Tor-Netzwerk und hält ihn von allen anderen Fenstern getrennt. Es gleicht aber den Browser-Fingerabdruck nicht an
> und trennt Tor-Ketten nicht pro Webseite. Wer auf Anonymität angewiesen ist (Journalismus, Aktivismus, Verfolgung),
> sollte den offiziellen [Tor Browser](https://www.torproject.org/download/) verwenden.

## Was es ist

- **Onion-Fenster** (Menü › *Neues Onion-Fenster (Tor)*, `Alt+Umschalt+N`): eigene Fenster mit türkisfarbenem Rahmen und
  Statusanzeige. Alles, was darin geladen wird, geht über Tor; normale Webseiten und `.onion`-Adressen.
- **Onion-Panel** (`opennull://onion/`, Menü › *OpenNull Onion…* oder Klick auf die Statusanzeige): Verbinden/Trennen,
  echter Status laut Tor, neue Verbindungskette, neue Identität, Verbindungsprüfung, Diagnose, Einstellungen, Grenzen.
- Tor ist das **offizielle Tor-Programm** des Tor Project (kein eigenes Anonymisierungsprotokoll). Es wird mit
  OpenNull ausgeliefert und nur gestartet, wenn ein Onion-Fenster geöffnet oder im Panel *Verbinden* gedrückt wird.

## Bedrohungsmodell

### Was geschützt werden soll

1. Die IP-Adresse des Nutzers gegenüber den Webseiten, die er in Onion-Fenstern besucht.
2. Gegenüber dem Netzwerk (Provider, WLAN), *welche* Webseiten in Onion-Fenstern besucht werden (inklusive DNS).
3. Die Trennung zwischen Onion-Fenstern und normalen/privaten Fenstern: keine gemeinsamen Cookies, Speicher, Caches,
   Berechtigungen, Ausnahmen oder Verläufe.
4. Keine Spuren der Onion-Fenster auf der Festplatte (Verlauf, Cookies, Cache, Sitzung).

### Angreifer, die berücksichtigt sind

| Angreifer | Fähigkeiten | Gegenmassnahme in OpenNull Onion |
| --- | --- | --- |
| Besuchte Webseite | sieht die Verbindung, führt JavaScript aus, setzt Cookies | Tor (Ausgangsknoten statt eigener IP), WebRTC ohne Adressen, eigene Sitzung, Ortung immer abgelehnt, einheitlicher `Accept-Language`, Fenstergrösse gerundet (Letterboxing), JavaScript optional aus |
| Lokales Netzwerk / Provider | sieht Verbindungen und DNS-Anfragen des Rechners | alle Anfragen über Tors SOCKS-Port, Hostnamen werden von Tor aufgelöst (kein lokales DNS), kein direkter Rückfall |
| Fehler im Browser selbst | Anfrage am Proxy vorbei, Daten zwischen Fenstern | drei Sperrschichten (siehe unten), Speicher pro Bereich getrennt, automatisierte Lecktests |
| Absturz von Tor oder Browser | Verbindung bricht weg, Prozess bleibt zurück | Sperre schliesst sofort; Tor endet mit dem Browser (Job-Objekt von Windows und `__OwningControllerProcess`) |

### Ausdrücklich *nicht* abgedeckt

- **Fingerabdruck-Erkennung** (Canvas, WebGL, Schriften, Bildschirm, Zeitzone, Audio, Hardware, Chromium-Version):
  Webseiten können OpenNull-Onion-Nutzer wiedererkennen, auch über verschiedene Webseiten und Sitzungen hinweg.
- **Korrelation mit normalen Fenstern** desselben Browsers über Fingerabdruck-Merkmale.
- **Globale Netzwerkbeobachter**, die Ein- und Ausgang des Tor-Netzes gleichzeitig sehen (gilt für Tor allgemein).
- **Bösartige Ausgangsknoten** bei unverschlüsseltem HTTP (gilt für Tor allgemein; HTTPS-first hilft).
- **Kompromittierter Rechner**, andere Programme, geöffnete Downloads.
- **Zensierte Netze**: Brücken (Bridges) und Pluggable Transports werden nicht unterstützt.

## Umsetzung

### Bauteile

| Datei | Aufgabe |
| --- | --- |
| `apps/desktop/src/main/onion/onion-service.ts` | startet und überwacht `tor.exe`, Sperre (Gate), Proxy der Onion-Sitzung, neue Kette/Identität, Prüfung |
| `apps/desktop/src/main/onion/tor-control.ts` | Client für Tors Steuerprotokoll (nur Loopback, nur feste Befehle) |
| `apps/desktop/src/main/web-sessions.ts` | getrennte Sitzungen: normal (auf Platte), privat und onion (nur Arbeitsspeicher, je Generation neu) |
| `apps/desktop/src/main/request-pipeline.ts` | Netzwerkfilter; pro Sitzung mit eigenem Bereich; `.onion` ausserhalb von Onion-Fenstern gesperrt |
| `packages/shared/src/onion.ts` | Typen, `.onion`-Erkennung |
| `packages/ui/src/pages/OnionPage.tsx`, `chrome/TabStrip.tsx`, `chrome/ChromeApp.tsx` | Panel, Statusanzeige, Statusleiste |
| `scripts/fetch-tor.mjs` | lädt das Tor Expert Bundle, prüft den festgelegten SHA-256, entpackt `tor.exe`, GeoIP, Lizenzen |

### Tor-Prozess

- Start mit eigener `torrc` und leerer `--defaults-torrc` (eine torrc einer anderen Tor-Installation wird nie gelesen):
  `SocksPort 127.0.0.1:auto`, `ControlPort 127.0.0.1:auto`, Cookie-Authentifizierung, `ClientOnly 1`,
  `AvoidDiskWrites 1`, `DataDirectory` im Profil (`onion/data`, enthält Tors Wächter-Knoten wie beim Tor Browser),
  `__OwningControllerProcess <Browser-PID>`.
- Steuerverbindung: `AUTHENTICATE` (Cookie), `TAKEOWNERSHIP` (Tor endet, wenn die Verbindung schliesst), `GETINFO`
  (Version, SOCKS-Port, Aufbaustatus, Ketten), `SETEVENTS STATUS_CLIENT CIRC WARN ERR`, `SIGNAL NEWNYM`, `SIGNAL HALT`.
- Status: **verbunden** erst, wenn Tor `PROGRESS=100` *und* `status/circuit-established=1` meldet. Verliert Tor die
  Ketten, geht der Status zurück auf «verbinde» und die Sperre schliesst.

### Drei Sperrschichten (fail-closed)

1. **Proxy:** Die Onion-Sitzung hat als einzigen Weg `socks5://127.0.0.1:<Tor-Port>`, ohne `DIRECT`-Rückfall und
   mit `<-loopback>` (auch lokale Adressen gehen an Tor, das sie ablehnt). Chromium übergibt bei SOCKS5 den Hostnamen
   an den Proxy, Tor löst ihn auf. Solange Tor nicht läuft, zeigt der Proxy auf Port 9 auf Loopback, wo nichts lauscht.
2. **Gate:** Jede Netzwerkanfrage der Onion-Sitzung (`http`, `https`, `ws`, `wss`) wird vor allem anderen geprüft und
   abgewiesen, solange Tor nicht «verbunden» meldet und der Proxy der Sitzung nicht nachweislich auf den aktuellen
   SOCKS-Port zeigt. Hauptdokumente bekommen eine Warnseite «Tor ist nicht verbunden» mit *Mit Tor verbinden*; sobald
   Tor bereit ist, laden wartende Tabs ihre Adresse selbst.
3. **Abbruch:** Endet Tor oder bricht die Steuerverbindung, wird der Status sofort «Fehler», das Gate schliesst und der
   Proxy wird auf den leeren Port umgestellt; offene Verbindungen der Sitzung werden geschlossen.

### Trennung der Bereiche

Jedes Fenster gehört zu genau einem Bereich: normal, privat oder onion. Getrennt pro Bereich sind: Sitzung (Cookies,
Speicher, Cache, HSTS, Verbindungen), Berechtigungsentscheidungen, Ausnahmen auf Warnseiten (HTTP, gefährliche Seiten),
Zertifikatsinformationen, Favicon-Cache, Downloads im Arbeitsspeicher, SponsorBlock-Cache. Onion-Fenster speichern
keinen Verlauf, keine Sitzung, keine Statistik. Links aus Onion-Fenstern öffnen nur Onion-Fenster; «in privatem Fenster
öffnen» fehlt dort. Eine `.onion`-Adresse in einem normalen Fenster wird nicht aufgerufen (auch nicht als DNS-Anfrage),
sondern zum Öffnen in einem Onion-Fenster angeboten.

### Weitere Schutzmassnahmen in Onion-Fenstern

- WebRTC: `disable_non_proxied_udp` (über SOCKS gibt es kein WebRTC; keine lokalen oder öffentlichen Adressen).
- Ortung (Geolocation) wird immer abgelehnt, ohne Nachfrage.
- `Accept-Language: en-US,en;q=0.9` für alle statt der Systemsprache.
- Letterboxing: Die Seite sieht eine auf 200 × 100 px gerundete Grösse (höchstens 1400 × 900).
- JavaScript lässt sich im Panel für Onion-Fenster abschalten.
- **«Strikt: nur anzeigen»** (Schalter im Panel, standardmässig aus): keine Cookies in beide Richtungen
  (`Cookie` wird aus jeder Anfrage, `Set-Cookie` aus jeder Antwort der Onion-Sitzung entfernt), kein JavaScript und
  damit kein Webspeicher (`localStorage`, IndexedDB, Service Worker usw. sind nur über Skripte erreichbar). Beim
  Einschalten werden alle offenen Onion-Seiten sofort ohne Skripte neu aufgebaut – auch Tabs im Hintergrund und
  solche, die Medien abspielen – und die bisherigen Daten der Onion-Sitzung gelöscht. Was es **nicht** tut: Bilder,
  Schriften und CSS laden weiter (CSS kann ohne Skripte einzelne Merkmale verraten), Formulare lassen sich weiter
  absenden (ohne Cookies). Es ist nicht dasselbe wie die Stufe «Am sichersten» des Tor Browsers.
- Cookie-Dialoge werden wie in allen Fenstern abgelehnt (DuckDuckGo autoconsent); die Antwort geht über Tor. Mit
  «Strikt: nur anzeigen» ist das aus – ohne Cookies und Skripte gibt es nichts zu beantworten und nichts zu speichern.
- SponsorBlock-Anfragen (die über die direkte Browser-Verbindung gingen) sind in Onion-Fenstern abgeschaltet;
  Suchvorschläge sind in privaten und Onion-Fenstern ohnehin aus.
- DNS-Prefetching ist im ganzen Browser aus (`--blink-settings=dnsPrefetchingEnabled=false`, siehe Befund unten).
- Der Werbeblocker arbeitet wie in normalen Fenstern; blockierte Ziele werden nie kontaktiert, auch nicht über Tor.
- HTTPS-first gilt auch über Tor (ausser für `.onion`, das Tor selbst Ende-zu-Ende verschlüsselt).

### Neue Verbindungskette und neue Identität

- *Neue Verbindungskette:* `SIGNAL NEWNYM` und Schliessen aller offenen Verbindungen der Onion-Sitzung. Cookies und
  offene Seiten bleiben. Tor setzt NEWNYM höchstens alle 10 Sekunden um.
- *Neue Identität:* Die Onion-Sitzung wird verworfen (Cookies, Speicher, Cache, Berechtigungen, Ausnahmen,
  Zertifikate, Favicons), `SIGNAL NEWNYM`, ein frisches Onion-Fenster öffnet sich, danach schliessen die alten.

### Verbindungsprüfung

Nur auf Knopfdruck: Abfrage von `https://check.torproject.org/api/ip` **über die Onion-Sitzung**. Angezeigt wird genau
die Antwort (`IsTor`, Ausgangsadresse) oder dass die Prüfung nicht möglich war. Sie prüft die Verbindung dieses
Augenblicks, nicht die Anonymität.

### Tor aktualisieren

`scripts/fetch-tor.mjs` enthält Version, Adresse und SHA-256 des Bundles. Zum Aktualisieren:

1. Neue Version auf <https://www.torproject.org/download/tor/> nachsehen.
2. Bundle und `.asc` laden und die Signatur mit dem Schlüssel der Tor Browser Developers prüfen:
   `gpg --auto-key-locate nodefault,wkd --locate-keys torbrowser@torproject.org`, Fingerabdruck muss
   `EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87 9329 8290` sein, dann `gpg --verify <datei>.asc <datei>`.
3. Erst danach Version, Adresse und SHA-256 in `fetch-tor.mjs` eintragen.

Für 16.0.4 am 9. Dezember 2026 so geprüft: «Good signature from Tor Browser Developers (signing key)», Unterschlüssel
`022D A248 432D 2A0E 0F54 E65E 316C 1FAC D62D 07D9`, SHA-256
`a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9`.

## Testergebnisse

### Kontrollierte Umgebung (automatisch, `npm run test:e2e`, Suiten `onion` und `onion-crash`)

Tor wird durch `tests/e2e/fake-tor.ts` ersetzt: Es spricht Tors Steuerprotokoll und SOCKS5 und stellt eine
abgeschlossene Test-«Welt» bereit (`*.tortest`, eine `.onion`-Adresse), die **nur** über seinen SOCKS-Port erreichbar
ist. Jede SOCKS-Anfrage wird mit Adresstyp (Hostname oder IP) protokolliert. Jede Seite, die lädt, beweist also den
Weg über den Proxy; jede Anfrage, die den normalen Testserver erreicht, wäre ein Leck.

22 von 22 Tests bestanden (21 in `onion`, 1 in `onion-crash`; 9. Dezember 2026, Windows 11 x64):

| Bereich | Geprüft |
| --- | --- |
| Verbindungsfehler | Tor startet nicht; Steuerport-Authentifizierung scheitert; Tor bleibt beim Aufbau hängen; Tor stirbt während der Verbindung – jeweils: Status «Fehler»/«verbinde», Warnseite, **keine** Anfrage am Proxy vorbei, Wiederverbinden lädt wartende Tabs |
| Leerlauf | ein offenes Onion-Fenster macht 2,5 s lang keine einzige Verbindung |
| Weg der Anfragen | Hostnamen kommen als Hostname bei Tor an (keine lokale Auflösung); Proben auf `127.0.0.1`, `*.localhost` und eine IP gehen an den Proxy (dort abgelehnt) und erreichen den Testserver nie; HTTPS-first-Versuch läuft ebenfalls über Tor |
| DNS | Chromiums Netzwerkprotokoll enthält **keinen Resolver-Job** für einen Tor-Namen – auch nicht für `<link rel="dns-prefetch">`, `preconnect` und Links auf der Testseite; Positivkontrolle: eine absichtliche Auflösung erscheint als Job (siehe Befund unten) |
| `.onion` | lädt im Onion-Fenster (Verbindungsart «onion»); im normalen Fenster gestoppt ohne jede Anfrage und im Onion-Fenster angeboten |
| Werbeblocker | Netzwerkregel, kosmetische Regel und Zähler funktionieren; blockierter Host wird nie kontaktiert; keine dauerhafte Statistik |
| WebRTC | keine ICE-Kandidaten mit Adresse, keine Adresse im SDP |
| Trennung | drei verschiedene Sitzungen; Onion-Sitzung ohne Speicherpfad auf Platte; Cookies und `localStorage` nicht übergreifend; Ortung abgelehnt ohne Nachfrage |
| Identität | neue Kette: NEWNYM, Cookies bleiben; neue Identität: alte Fenster zu, neue Sitzung, alle Cookies weg, HTTP-Ausnahme vergessen; mit nur Onion-Fenstern offen beendet sich der Browser nicht |
| Prüfung | zeigt genau die Antwort des Prüfdienstes, Anfrage lief über SOCKS |
| JavaScript aus | keine Skripte in Onion-Seiten; wieder an: Skripte laufen |
| Cookie-Dialoge | ein Complianz-Dialog wird über Tor abgelehnt; nichts erreicht den Testserver direkt |
| «Strikt: nur anzeigen» | Einschalten baut die offene Seite sofort ohne Skripte neu auf (das Skript der Seite meldet sich nicht mehr) und löscht Cookies und Webspeicher; ein Cookie in der Sitzung wird nicht gesendet (die Seite sieht keinen `Cookie`-Kopf), `Set-Cookie` wird nicht gespeichert; Werbeblocker wirkt weiter (Netzwerkregel und kosmetische Regel, ohne Seitenskripte geprüft); kein Ablehnen von Cookie-Dialogen; nach dem Ausschalten ist der Webspeicher leer und Cookies funktionieren wieder. Gegenprobe: ohne das Entfernen von `Cookie` bzw. `Set-Cookie` schlägt der Test fehl (`planted=1` gesendet bzw. `onion_sid` gespeichert) |
| Letterboxing | Seitenfläche in 200 × 100-px-Schritten |
| Absturz | Renderer-Absturz im Onion-Tab eingegrenzt; Browser-Absturz: Tor endet mit, beim Neustart kein Onion-Fenster, keine Onion-Seite in der Sitzung, kein Onion-Cookie auf Platte |
| unerwartete Anfragen | über den ganzen Lauf sah Tor nur die Testziele; vom Onion-Fenster erreichte nichts den Testserver |

### Echtes Tor-Netz (von Hand, `tests/e2e/onion-live.ts`)

Ausgeführt am 9. Dezember 2026 mit dem ausgelieferten `tor.exe` 0.4.9.18 auf dem Entwicklungsrechner, drei
vollständige Läufe (die letzten zwei mit dem endgültigen Code); wenige Läufe, keine Statistik:

| Prüfung | Ergebnis |
| --- | --- |
| Verbindungsaufbau bis «verbunden» | 7,9 s, 8,6 s, 5,4 s |
| check.torproject.org (API und Seite) | `IsTor: true`, Seite meldet «Congratulations» |
| Onion-Dienst des Tor Project (`2gzyxa5…wid.onion`) | geladen, Verbindungsart «onion» (5,9 s bis 18,9 s) |
| WebRTC auf echter Seite mit STUN-Server | 0 Kandidaten |
| neue Identität | weiter `IsTor: true`, Ausgangsadresse hat gewechselt |
| DNS-Resolver-Jobs für besuchte Namen | keine (einzige Jobs: `wpad` und Filterlisten-Server der Browser-eigenen, direkten Sitzung) |
| Trennen | `tor.exe` beendet |

### Befund während der Tests

- **Cache-Abfragen:** Chromium fragt nach jeder Antwort den lokalen Resolver-*Cache* nach dem Ursprung (im Protokoll
  als `HOST_RESOLVER_MANAGER_REQUEST` ohne Job). Dabei entsteht **keine** DNS-Anfrage; der Test zählt sie und prüft
  ausschliesslich echte Resolver-Jobs.
- **DNS-Leck durch `dns-prefetch` (gefunden und behoben):** Ein `<link rel="dns-prefetch">` auf einer Seite im
  Onion-Fenster liess Chromium den Namen über das normale System-DNS auflösen, am Tor-Proxy vorbei (Resolver-Job mit
  System-Task im Protokoll). Electron reicht DNS-Hinweise von Seiten direkt an den Resolver weiter und beachtet dabei
  den Proxy nicht; `preconnect` und Links gingen dagegen korrekt über Tor. Der Antwort-Header
  `X-DNS-Prefetch-Control: off` half nicht (geprüft). Behoben mit dem Chromium-Schalter
  `--blink-settings=dnsPrefetchingEnabled=false` für alle Seitenprozesse, also auch in normalen Fenstern (dort konnten
  Seiten so ebenfalls Auflösungen für nie geladene Hosts auslösen). Der Test prüft beides: keine Resolver-Jobs für den
  Hinweis der Onion-Seite und keine für den Hinweis einer normalen Seite.
- **Gefundene und behobene Fehler** während der Entwicklung: SponsorBlock-Abfragen wären in Onion-Fenstern über die
  direkte Verbindung gegangen; «neue Identität» konnte den Browser beenden, wenn nur Onion-Fenster offen waren; späte
  «geschlossen»-Ereignisse alter Fenster hätten die neue Sitzung freigeben können; die Systemsprache wurde im
  `Accept-Language` mitgeschickt.

## Offene Sicherheitsrisiken und Grenzen

| # | Risiko | Auswirkung | Stand |
| --- | --- | --- | --- |
| 1 | **Fingerabdruck** (Canvas, WebGL, Schriften, Bildschirm, Zeitzone, Hardware, `navigator.language`) wird nicht angeglichen | Webseiten können Onion-Nutzer wiedererkennen und ggf. mit normalen Fenstern verknüpfen | offen; grundsätzlicher Unterschied zum Tor Browser |
| 2 | **Keine Ketten-Trennung pro Webseite** (Chromium kann keine SOCKS-Anmeldedaten senden, die Tor dafür nutzt) | gleichzeitig offene Webseiten können denselben Ausgang teilen und so verknüpft werden | offen |
| 3 | **Updates** nur mit neuer OpenNull-Version; keine automatischen Updates, keine Signatur der Pakete | bekannte Lücken in Tor oder Chromium bleiben bis zum nächsten Release | offen |
| 4 | **Keine Brücken / Pluggable Transports** | in zensierten Netzen keine Verbindung; Provider sieht Tor-Nutzung | offen |
| 5 | **Downloads**: geöffnete Dateien können ohne Tor verbinden | Preisgabe der IP-Adresse | im Panel erklärt |
| 6 | **Lesezeichen** aus Onion-Fenstern landen im normalen Profil auf der Festplatte | Spur einer besuchten Adresse | Nutzeraktion; offen |
| 7 | **Tor-Datenverzeichnis** (`onion/data`) bleibt im Profil (Wächter-Knoten, Verzeichnisdaten) | zeigt, dass Tor benutzt wurde | gewollt wie beim Tor Browser |
| 8 | Kein Netzwerkmitschnitt auf Paketebene; geprüft wurde über Chromiums Netzwerkprotokoll, den SOCKS-Mitschnitt des Ersatz-Tors und den Testserver | eine Verbindung ausserhalb von Chromiums Netzwerkdienst würde nicht gesehen | offen; Mitschnitt geplant |
| 9 | Kein unabhängiges Sicherheitsaudit | Fehler in der Umsetzung möglich | offen |
| 10 | Getestet nur unter Windows 11 x64; Linux/macOS ungetestet | – | offen |
| 11 | **Lokale Ports erkennbar:** Seiten in normalen Fenstern könnten versuchen, Tors SOCKS- und Steuerport auf `127.0.0.1` anzusprechen und so erkennen, dass Tor läuft. Tor lehnt HTTP auf beiden Ports ab, der Steuerport verlangt das Cookie, und Chromium fragt bei Zugriffen öffentlicher Seiten auf lokale Adressen nach (vom Browser abgelehnt). | Erkennen der Tor-Nutzung | nicht getestet |
| 12 | **Profilpfad mit Sonderzeichen** (z. B. Umlaut im Windows-Benutzernamen) für Tors Datenverzeichnis ist nicht getestet | Tor startet womöglich nicht (dann Fehleranzeige, kein Leck) | nicht getestet |
| 13 | **Chromium-eigene Auflösungen**: geprüft sind Resolver-Jobs in Chromiums Netzwerkdienst. Eine künftige Electron-Version könnte neue Wege einführen (wie `dns-prefetch`) | DNS ausserhalb von Tor | durch die automatischen Tests bei jedem Lauf geprüft |
| 14 | **Cookie-Dialoge automatisch abgelehnt**: Autoconsent fügt der Seite ein `<style>`-Element hinzu und klickt in Sekundenbruchteilen | eine Seite kann erkennen, dass ein Werkzeug den Dialog beantwortet hat – ein weiteres Merkmal, das OpenNull-Onion-Nutzer von Tor-Browser-Nutzern unterscheidet | abschaltbar (Einstellungen oder pro Webseite); mit «Strikt: nur anzeigen» aus |
