# Roadmap und offene Aufgaben

Stand nach Version 0.1.0. Reihenfolge innerhalb der Abschnitte nach Priorität.

## Abgleich mit dem Entwicklungsauftrag

| Phase | Stand | Offen |
| --- | --- | --- |
| 1 Architektur und Grundlage | erledigt | – |
| 2 Werbeblockierung | erledigt | HTML-Filter (`##^`), `$popup`- und `method=`-Regeln werden von der Engine nicht unterstützt |
| 3 YouTube | teilweise | Startverzögerung; Mid-/Post-Roll und Shorts-Werbung nicht gemessen; Regressionstest nur mit lokalen Scriptlet-Szenarien |
| 4 Sicherheit und Datenschutz | erledigt für den Umfang von 0.1 | Signierung, Updates, Audit, Fingerprinting-Schutz |
| 5 Browserfunktionen | grösstenteils | Browserprofile, Tabs per Ziehen in ein anderes Fenster, HTTP-Auth-Dialog, Druckvorschau |
| 6 Performance | teilweise | CPU-Vergleich bei Videowiedergabe, Langzeittest über Stunden |
| 7 Benutzeroberfläche | funktional | endgültiges Design, Logo, Symbolsatz, Anpassung der Tastenkürzel |
| 8 Veröffentlichung | Installer und portable Version gebaut und getestet | Signierung, CI, Linux, macOS |

## Als Nächstes (vor einer öffentlichen Version)

1. **Signierung und Update-Kanal.** Zertifikat beschaffen, signierte Update-Metadaten, Schutz vor Downgrades,
   automatische Installation erst danach. Bis dahin: sichtbarer Hinweis im Browser, wenn die Version älter als 30 Tage ist.
2. **YouTube-Startverzögerung.** Ursache weiter eingrenzen (Vergleichsmessung mit uBlock Origin in Chrome auf demselben
   Anschluss), nicht unterstützte Regeln der Quick-fixes-Liste (`method=`, HTML-Filter) prüfen, tägliche Live-Messung
   automatisieren und Ergebnisse versionieren.
3. **Scriptlet-Bibliothek absichern.** Prüfsumme anheften oder eine geprüfte Kopie mitliefern (Lizenzfrage klären);
   `trusted-*`-Scriptlets nur für Standardlisten zulassen.
4. **Schutz ab der ersten Sekunde.** Beim allerersten Start ist der Schutz erst nach dem Listendownload aktiv
   (gemessen rund 5 Sekunden). Lösung: vorkompilierte Engine mitliefern, sobald die Lizenzfrage geklärt ist.
5. **Netzwerkmitschnitt** der Verbindungen im Leerlauf, um die Angaben in PRIVACY.md zu belegen.
6. **CI** (GitHub Actions): Typprüfung, Tests, End-to-End-Tests, Build bei jedem Push; wöchentlicher Live-Lauf.
7. **HTTP-Authentifizierung** (Basic/Digest) mit eigenem Dialog.
8. **Projektlizenz** festlegen (siehe THIRD_PARTY_NOTICES.md).

## Plattformen

- **Linux:** AppImage und deb bauen, Fensterleiste mit Client-Side-Decorations prüfen, Sandbox-Voraussetzungen
  (User Namespaces) dokumentieren, Geheimnisspeicher über libsecret.
- **macOS:** Fensterleiste mit Ampel-Schaltflächen, Menüleiste nach Plattformkonvention, Developer-ID-Signierung
  und Notarisierung, universelles Binary (x64 + arm64).
- **Windows arm64.**

## Funktionen

- **Erweiterungen.** Laden entpackter Erweiterungen mit Berechtigungsabfrage; Unterstützung der wichtigsten
  `chrome.*`-APIs prüfen (`electron-chrome-extensions` evaluieren); Erweiterungen laufen in der Websitzung, nie in der internen.
- **Passwortmanager.** Eigenes Paket; Verschlüsselung ausschliesslich über `safeStorage` (DPAPI, Schlüsselbund, libsecret);
  Formularerkennung im Content-Skript ohne Preisgabe an die Seite; Import aus CSV.
- **Browserprofile** mit getrennten Datenbanken und Sitzungen.
- **Tabs zwischen Fenstern ziehen**, Tab-Suche, senkrechte Tabs.
- **Leseansicht**, PDF-Anzeige mit eigener Werkzeugleiste, Druckvorschau.
- **Synchronisierung** nur Ende-zu-Ende-verschlüsselt und nur auf ausdrücklichen Wunsch.
- **Bildschirmfreigabe und Geräte-APIs** mit sicherem Auswahldialog.
- **Cookie-Banner:** automatisches Ablehnen (nicht nur Ausblenden), wo es zuverlässig geht.
- **Widevine:** nur über eine lizenzierte Electron-Variante (castLabs) möglich; rechtlich und technisch prüfen.

## Technik

- Datenbankzugriffe in einen Worker verlegen, falls Messungen Verzögerungen im Hauptprozess zeigen.
- Sicherheits-Engine verkleinern (URLhaus allein belegt 20 MB serialisiert); Hostnamen-Listen als kompaktes Set.
- adblock-rust als zweite Implementierung von `EngineFactory` und Vergleichsmessung.
- Bitgenau reproduzierbare Pakete.
- Fingerprinting: Messreihe mit CreepJS und ähnlichen Werkzeugen, danach Entscheidung über Chromium-Patches.
- Barrierefreiheit: Prüfung mit Screenreader (NVDA), sichtbare Fokusreihenfolge in der Tab-Leiste.

## Bekannte Fehler und Schwächen

- **Mehr Speicher als Edge.** Pro zusätzlichem Tab 84 MB gegen 63 MB (20 Wikipedia-Tabs: 1952 MB gegen 1538 MB).
  Zu prüfen: Anteil des Content-Skripts und des generischen Stylesheets pro Tab, gemeinsame Prozesse für Tabs derselben Webseite.
- **Langsamerer Start als Edge** (478 ms gegen 281 ms bis zum Fenster). Zu prüfen: Sicherheits-Engine verzögert laden.

- **Verworfene Videobilder.** In der CPU-Messung meldete der Player 588 von 1934 Bildern als verworfen (720p).
  Ursache nicht untersucht (verdecktes Fenster während der Messung, Bildwiederholrate, Hardware-Dekodierung?).
  Vor einer Veröffentlichung mit sichtbarem Fenster und im Vergleich zu Edge nachmessen.

- Zurück-Schaltfläche führt nach dem Wechsel von einer internen Seite auf eine Webseite nicht zur internen Seite zurück
  (jede Art hat ihre eigene Ansicht).
- Nicht bestätigte ausführbare Downloads werden beim Beenden gelöscht, der Listeneintrag bleibt als «unterbrochen» stehen.
- Die Autoplay-Einstellung wirkt erst für neu geöffnete Tabs.
- Favicons werden pro Seite einmal zusätzlich angefordert.
- Der Tab-Titel einer Warnseite zeigt nur den Hostnamen.
