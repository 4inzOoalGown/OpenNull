# Datenschutz

## Grundsätze

- Keine Telemetrie, keine Nutzungsstatistik, keine Absturzberichte an den Hersteller. Es gibt dafür auch keinen Schalter,
  weil es die Funktion nicht gibt.
- Kein Benutzerkonto, keine Synchronisierung.
- Alle Daten liegen lokal im Profilordner.
- Suchanfragen werden unverändert und ohne Zusatzparameter an die gewählte Suchmaschine gegeben.

## Verbindungen, die der Browser selbst aufbaut

Zusätzlich zu den Webseiten, die Sie öffnen, stellt der Browser nur diese Verbindungen her. Alle laufen über eine
eigene Sitzung ohne Cookies.

| Zweck | Ziel | Wann | Übertragen | Abschaltbar |
| --- | --- | --- | --- | --- |
| Filterlisten | easylist.to, ublockorigin.github.io, filters.adtidy.org, pgl.yoyo.org, malware-filter.gitlab.io, secure.fanboy.co.nz (je nach aktivierter Liste) | beim ersten Start, danach stündliche Prüfung, Download nur wenn die Liste älter als das Intervall ist (Standard 24 h) | IP-Adresse, Standard-User-Agent, ggf. ETag | Einstellungen › Filterlisten › automatisch aktualisieren |
| Scriptlet-Bibliothek | raw.githubusercontent.com | zusammen mit den Filterlisten | wie oben | wie oben |
| Eigene Filterlisten | vom Benutzer eingetragene Adresse | wie oben | wie oben | Liste entfernen |
| Suchvorschläge | gewählte Suchmaschine | bei jeder Eingabe in der Adressleiste | der eingegebene Text | **standardmässig aus** |
| SponsorBlock | sponsor.ajay.app | beim Öffnen eines YouTube-Videos | die ersten 4 Zeichen des SHA-256-Hashes der Video-ID und die gewählten Kategorien | **standardmässig aus** |
| Update-Prüfung | api.github.com | nur auf Knopfdruck | IP-Adresse | wird nie automatisch ausgeführt |
| Favicons | die besuchte Webseite | beim Laden einer Seite | normale Anfrage in der Sitzung des Tabs | – |
| Tor-Netzwerk (OpenNull Onion) | Tor-Verzeichnisserver und -Knoten | nur wenn ein Onion-Fenster geöffnet oder im Onion-Panel *Verbinden* gedrückt wird | was Tor für den Verbindungsaufbau braucht; der Provider sieht, dass Tor benutzt wird | Trennen im Onion-Panel; ohne Onion-Fenster startet Tor nie |
| Verbindungsprüfung (OpenNull Onion) | check.torproject.org, **über Tor** | nur auf Knopfdruck im Onion-Panel | Anfrage vom Tor-Ausgang aus | wird nie automatisch ausgeführt |

**Nicht geprüft:** Ob Chromium innerhalb von Electron darüber hinaus eigene Hintergrundverbindungen aufbaut, wurde
nicht mit einem Netzwerkmitschnitt gemessen. Electron enthält keine Google-Dienste wie Safe Browsing, Sync oder
Komponenten-Updates, und die Rechtschreibprüfung (die Wörterbücher nachladen würde) ist abgeschaltet. Ein Mitschnitt
auf Netzwerkebene steht auf der Roadmap.

## Lokal gespeicherte Daten

| Daten | Ort | Löschen |
| --- | --- | --- |
| Einstellungen, Lesezeichen, Verlauf, Download-Liste, Berechtigungen, Ausnahmen, Statistik, letzte Sitzung | `browser.db` im Profilordner | Einstellungen › Erweitert, Verlauf-Seite |
| Cookies, Cache, Webseitenspeicher | `Partitions/web` | Einstellungen › Cookies und Webseitendaten (gesamt oder pro Webseite) |
| Filterlisten und kompilierte Filter | `filters/` | Browser zurücksetzen |

Der Profilordner steht unter Einstellungen › Browserinformationen. Die Datenbank ist nicht verschlüsselt.
«Browser vollständig zurücksetzen» löscht alles und startet neu.

## Schutzfunktionen

| Funktion | Standard | Strikt | Anmerkung |
| --- | --- | --- | --- |
| Werbe- und Trackerblockierung | an | an | EasyList, EasyPrivacy, uBlock- und regionale Listen; in «Strikt» zusätzlich AdGuard- und Störelement-Listen |
| Tracking-Parameter entfernen | an | an | eigene Liste (utm_*, fbclid, gclid, …) plus `$removeparam`-Regeln; Anmelde-, Zahlungs- und signierte Adressen bleiben unangetastet |
| Global Privacy Control | an | an | sendet die Kopfzeile `Sec-GPC: 1`; die JavaScript-Eigenschaft `navigator.globalPrivacyControl` wird nicht gesetzt |
| Drittanbieter-Cookies blockieren | aus | an | über das Entfernen der Cookie-Kopfzeilen bei Drittanbieter-Anfragen; kann eingebettete Anmeldungen stören |
| WebRTC | nur öffentliche Adresse | nur über Proxy | verhindert das Preisgeben lokaler IP-Adressen; solange der eigene Proxy aktiv ist, immer «nur über Proxy» |
| Proxy (Einstellungen › Proxy) | aus | aus | SOCKS5, HTTP oder HTTPS für alle Webseiten in normalen und privaten Fenstern. Bei SOCKS5 löst der Proxy die Namen auf, nicht der eigene Rechner. Kein Rückfall auf direkte Verbindungen; nach jeder Änderung werden alle offenen Verbindungen geschlossen und Anfragen warten, bis die neue Einstellung gilt. Nicht über den Proxy: Onion-Fenster (Tor), Anfragen des Browsers selbst (Filterlisten, Update-Prüfung, Suchvorschläge, SponsorBlock). Ausgeschaltet gelten die Proxy-Einstellungen von Windows |
| Verlauf | an | an | abschaltbar; private Fenster speichern nie |
| Cookie-Banner | abgelehnt, wo eine Regel passt | abgelehnt, wo eine Regel passt; sonst oft ausgeblendet | Regeln von DuckDuckGo «autoconsent» (im Programm enthalten, keine Anfrage an DuckDuckGo) wählen in Dialogen bekannter Anbieter «Ablehnen». Es wird **nie** «Akzeptieren» gewählt; Dialoge, deren einzige Schaltfläche zustimmt, bleiben stehen. Ausblenden über Filterlisten («Strikt») bedeutet: keine Einwilligung erteilt. Auch ausgeblendete Dialoge werden abgelehnt. Abschaltbar in den Einstellungen und pro Webseite im Schild-Menü |

## Privater Modus

Private Fenster nutzen eine eigene Speicherpartition im Arbeitsspeicher. Verlauf, Statistik und dauerhafte
Berechtigungen werden nicht geschrieben; nach dem Schliessen des letzten privaten Fensters werden Cookies, Speicher
und Cache verworfen und nicht bestätigte Downloads entfernt. Bestätigte Downloads und Lesezeichen bleiben.

Der private Modus macht **nicht anonym**. Webseiten, Internetanbieter und Netzwerkbetreiber sehen die Aktivität weiterhin.

## Fingerprinting

Untersucht wurden Canvas, WebGL, Audio, Bildschirmgrösse, Schriften, Hardwareangaben, WebRTC und Browserkennung.

- Umgesetzt: bekannte Fingerprinting-Skripte werden über die Filterlisten blockiert; der User-Agent entspricht einem
  unveränderten Chrome derselben Version (ohne Electron- oder Produktkennung); WebRTC gibt keine lokalen Adressen preis.
- Bewusst **nicht** umgesetzt: Verfälschen von Canvas-, WebGL- oder Audio-Werten. Zufällige oder inkonsistente Werte
  machen einen Browser mit kleiner Nutzerzahl leichter erkennbar, und eine selbst gebaute Lösung ohne Messung wäre
  Scheinsicherheit. Ein wirksamer Schutz verlangt Änderungen in Chromium selbst (wie bei Brave oder Tor Browser).
- Erkennbar bleibt: Die Client-Hint-Marken enthalten «Chromium», nicht «Google Chrome». Zusammen mit dem
  User-Agent ist der Browser damit von Chrome unterscheidbar.

## SponsorBlock

Abgefragt wird nach dem k-Anonymitäts-Verfahren des Dienstes: Der Server erhält nur einen 4-stelligen Hash-Präfix
und liefert die Abschnitte aller passenden Videos; die Auswahl geschieht lokal. Der Dienst sieht die IP-Adresse.
Es werden keine Abschnitte eingereicht und keine Benutzerkennung erzeugt.
