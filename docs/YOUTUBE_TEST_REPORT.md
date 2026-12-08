# YouTube-Testbericht (Zwischenstand 0.2.0-dev)

Stand: 8. Dezember 2026. Dieser Bericht ist ein **Zwischenstand**: die nicht angemeldeten Messungen sind abgeschlossen, mehrere Punkte sind ausdrücklich offen (siehe «Nicht geprüft und offen»). Es wird nirgends behauptet, OpenNull sei auf YouTube dauerhaft werbefrei oder nicht erkennbar – gemessen wurde ein Tag, ein Standort, ein nicht angemeldeter Zustand.

Rohdaten: [reports/youtube-compare.json](reports/youtube-compare.json), [reports/youtube-compare-v010.json](reports/youtube-compare-v010.json), [reports/youtube-compare-nomodule.json](reports/youtube-compare-nomodule.json). Messwerkzeug: `scripts/compare/youtube.mjs`.

## Umgebung und Methode

- Rechner: AMD Ryzen 7 7800X3D, NVIDIA GeForce RTX 5090, 47 GB RAM, Windows 11 Pro, 240 Hz.
- Browser: OpenNull 0.2.0-dev (Chromium 156), OpenNull 0.1.0 (veröffentlichtes Paket, Chromium 156), Brave 1.100.62 (Chromium 158, Standardschutz), Firefox 161.0.1 mit uBlock Origin (Standardlisten), Microsoft Edge 151 ohne Blocker als Referenz für «ungeschützt».
- Je Browser ein neues, leeres Profil; nicht angemeldet; Fenster sichtbar und im Vordergrund; Bildschirm wach gehalten; Ton stumm; der Cookie-Dialog wird mit «Alle ablehnen» beantwortet. `document.visibilityState` wird in jeder Probe geprüft (alle Proben: sichtbar).
- YouTube-Webclient `2.20261206.00.00`, Player-Build `4478f82b`.
- Vier öffentliche Videos, je drei Durchgänge = 12 Aufrufe je Browser.
- **Wirksamer Start**: Zeitpunkt, an dem drei Sekunden des gewünschten Videos gelaufen sind, minus diese drei Sekunden, gemessen ab Navigationsbeginn der Videoseite. Ein erstes Bild, auf das Puffern folgt, zählt damit nicht als Start.
- Streuung = Standardabweichung der 12 Werte.

### Einschränkungen der Vergleichbarkeit

1. **Auflösung.** YouTube wählte in OpenNull (beide Versionen) meist 480–720 Zeilen, in Brave, Firefox und Edge 1080. In der Hauptmessung war das OpenNull-Fenster zudem kleiner (MEAS-003). Das Messwerkzeug setzt inzwischen alle Fenster auf dieselbe Grösse – in der Kaltstart-Reihe blieb OpenNull trotzdem bei 480–720 Zeilen. Die Fenstergrösse erklärt den Unterschied also **nicht**; die Ursache ist offen. Solange das so ist, sind die Startzeiten von OpenNull nicht streng mit Brave und Firefox vergleichbar (eine niedrigere Auflösung startet tendenziell schneller).
2. **Reihenfolge.** Die Browser wurden nacheinander gemessen, nicht abwechselnd; Schwankungen der Leitung oder von YouTube über die rund 40 Minuten sind nicht herausgerechnet.
3. **Unterschiedliche Chromium-Versionen** (156 gegen 158) und eine andere Engine bei Firefox.
4. Die Messungen von 0.1.0 und «ohne Modul» liefen etwa 30 Minuten nach der Hauptmessung.

## Pre-Roll: Start und Werbung (12 Aufrufe je Browser)

| Browser | gestartet | Median | Minimum | Maximum | Streuung | Aufrufe mit Werbung | Werbezeit | Werbe-Videodaten geladen |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OpenNull 0.2.0-dev | 12/12 | 2277 ms | 1977 ms | 3120 ms | 391 ms | 0 | 0 s | 0 kB |
| Brave | 12/12 | 2321 ms | 1765 ms | 13 709 ms | 3313 ms | 0 | 0 s | 0 kB |
| Firefox + uBlock Origin | 12/12 | 1525 ms | 1335 ms | 1831 ms | 148 ms | 0 | 0 s | 0 kB |
| Edge ohne Blocker | 6/12 im Messfenster | 16 338 ms (nur die 6 gestarteten) | 16 287 ms | 16 711 ms | 160 ms | 12 | 519,4 s | 110 649 kB |
| OpenNull 0.1.0 | 12/12 | 2386 ms | 1758 ms | 13 536 ms | 3262 ms | 0 | 0 s | 0 kB |
| OpenNull 0.2.0-dev, YouTube-Modul aus | 12/12 | 2547 ms | 1820 ms | 4036 ms | 538 ms | 0 | 0 s | 0 kB |

In keinem der blockierenden Browser gab es einen Player-Fehler, eine Adblocker-Meldung von YouTube oder ein sichtbares Werbeelement.

### Was die Zahlen zeigen – und was nicht

- **Die in 0.1.0 berichtete Startverzögerung von 4,6–12,8 s war überwiegend ein Messfehler** (eigene Autoplay-Sperre, unbeantworteter Cookie-Dialog; BUG-016, MEAS-002). Unter korrekten Bedingungen liegt der Median von 0.1.0 bei 2,4 s.
- **Es bleibt ein echter Effekt beim allerersten Aufruf in einem neuen Profil:** 0.1.0 brauchte dort 13,5 s, Brave 13,7 s, 0.2.0-dev 3,1 s, 0.2.0-dev ohne Modul 4,0 s, Firefox 1,7 s. Das ist in der Hauptmessung **je Browser ein einziger Wert**. Ab dem zweiten Aufruf liegen alle Chromium-Browser bei 1,8–3,1 s. Die Kaltstart-Reihe unten bestätigt den Effekt für 0.1.0 und sein Fehlen in 0.2.0-dev.
- **Ob das YouTube-Modul den Start verkürzt, ist nicht belegt.** Median mit Modul 2277 ms, ohne 2547 ms – der Unterschied (270 ms) ist kleiner als die Streuung beider Reihen und die Fenstergrösse war verschieden.
- **Firefox startet rund 0,75 s schneller als alle Chromium-Browser.** Die Ursache ist nicht untersucht. Da Brave (anderer Blocker, gleiche Engine-Familie) auf dem Niveau von OpenNull liegt, ist ein Engine- oder Player-Pfad-Unterschied wahrscheinlicher als ein Unterschied der Werbeblocker; das ist eine Hypothese, kein Messergebnis.
- Edge ohne Blocker zeigt, was «ungeschützt» an diesem Tag bedeutete: in jedem Aufruf Werbung, im Mittel 43 s je Aufruf, die Hälfte der Videos begann innerhalb des Messfensters gar nicht.

### Kaltstart-Reihe (erster Aufruf in neuem Profil)

Drei Programmstarts je Version mit neuem Profil, abwechselnd gemessen, gleiche Fenstergrösse (Seite 1586 × 911, Skalierung 150 %). Rohdaten: [reports/youtube-coldstart.json](reports/youtube-coldstart.json).

| Version | erster Aufruf, 3 Starts | Median | Minimum | Maximum | Aufrufe 2–4 (9 Werte) |
| --- | --- | --- | --- | --- | --- |
| OpenNull 0.1.0 | 13 944 / 14 202 / 11 249 ms | 13 944 ms | 11 249 ms | 14 202 ms | 2001–3153 ms |
| OpenNull 0.2.0-dev | 3334 / 3249 / 2983 ms | 3249 ms | 2983 ms | 3334 ms | 1995–2740 ms |

- Der lange erste Start von 0.1.0 ist damit **reproduzierbar** (mit der Hauptmessung 4 von 4 Starts zwischen 11,2 und 14,2 s) und in 0.2.0-dev **nicht mehr vorhanden** (4 von 4 Starts zwischen 3,0 und 3,3 s). Das ist rund 10 s Unterschied beim ersten Video nach dem Programmstart.
- **Welche Änderung** von 0.2.0 das bewirkt, ist nicht isoliert. Das YouTube-Modul allein ist es nicht: auch ohne Modul lag der erste Start bei 4,0 s (ein Wert). In Frage kommen die neue Scriptlet-Bibliothek, die `$method`-Regeln und die Autoplay-Ausnahme.
- Brave wurde in dieser Reihe nicht wiederholt; sein langer erster Start (13,7 s) ist weiterhin ein Einzelwert.
- Drei Starts sind eine kleine Stichprobe; in keinem der sechs Starts gab es Werbung, eine Adblocker-Meldung oder einen Player-Fehler.

## Nachweis der Blockierung im Netzwerk

Jede Anfrage eines Aufrufs wird einer von sechs Stufen zugeordnet: 1 keine Werbeanfrage erzeugt · 2 erzeugt, vor dem Herunterladen gestoppt · 3 teilweise geladen · 4 vollständig geladen, nicht gezeigt · 5 abgespielt · 6 nicht unterscheidbar.

| Browser | Stufe (12 Aufrufe) | Werbe-Videoanfragen erzeugt / gestoppt | Werbeaufrufe erzeugt / beim Server angekommen |
| --- | --- | --- | --- |
| OpenNull 0.2.0-dev | 12 × Stufe 2 | 69 / 69 | 12 / 0 |
| Brave | 12 × Stufe 2 | 72 / 72 | 12 / 0 |
| Firefox + uBlock Origin | 12 × Stufe 2 | 60 / 60 | 12 / 0 |
| OpenNull 0.1.0 | 12 × Stufe 2 | 0 / 0 | 12 / 0 |
| OpenNull 0.2.0-dev, Modul aus | 12 × Stufe 2 | 0 / 0 | 12 / 0 |
| Edge ohne Blocker | 12 × Stufe 5 | 107 / 0 | 158 / 24 |

- **Kein Browser erreicht Stufe 1.** Der Player erzeugt in allen drei Blockern weiterhin Werbeanfragen; sie werden vor dem Herunterladen gestoppt. Das Ziel «Werbung wird gar nicht erst angefragt» ist damit **nicht** erreicht und wird nicht behauptet.
- Es wurden in keinem blockierenden Browser Werbe-Videodaten heruntergeladen (0 Byte), und kein Werbeaufruf kam beim Server an.
- **Ungeklärt:** Mit eingeschaltetem Modul (und in Brave und Firefox) erzeugt der Player zusätzliche `GET …/videoplayback`-Anfragen, die gestoppt werden; in 0.1.0 und ohne Modul treten sie gar nicht auf. Welche Regel dieses Verhalten auslöst und ob es den Start beeinflusst, ist nicht untersucht.

## Weitere Szenarien (ein Durchgang je Browser)

| Szenario | OpenNull 0.2.0-dev | OpenNull 0.1.0 | Brave | Firefox + uBO | Edge ohne Blocker |
| --- | --- | --- | --- | --- | --- |
| Sprung in die Mitte eines 10-Minuten-Videos | läuft weiter, 0 s Werbung | läuft weiter, 0 s | läuft weiter, 0 s | Position blieb 20 s lang stehen, 0 s Werbung | läuft weiter, 0 s |
| Wiedergabeliste, Wechsel zum zweiten Video | 0 s Werbung, Wechsel in Ordnung | 0 s, in Ordnung | 0 s, in Ordnung | 0 s, in Ordnung | 21,7 s + 17,7 s Werbung |
| Livestream (NASA) | läuft nach 1,26 s | 1,29 s | 1,28 s | 1,33 s | 1,17 s |
| 12 Shorts durchblättern | 12 verschiedene, 0 Werbe-Shorts | 12, 0 | 12, 0 | 11 verschiedene, 0 | 12, davon 4 Werbung |
| Qualitätswechsel 1080/720/480/360 | erreicht | nicht gemessen | erreicht | erreicht | erreicht |
| Vollbild ein/aus | betreten und verlassen | nicht gemessen | betreten und verlassen | betreten und verlassen | betreten und verlassen |

Anmerkungen:
- Im Vollbild meldete der Player in **allen vier** Browsern (auch Edge) «spielt nicht». Da es überall gleich ist, liegt es sehr wahrscheinlich am Ablauf des Messwerkzeugs; ob die Wiedergabe im Vollbild weiterläuft, ist damit nicht belegt.
- Das Testvideo für die Mitte hat laut Player-Daten **keine angekündigten Werbeunterbrechungen** – auch Edge zeigte dort keine. Der Test belegt also nur, dass das Springen funktioniert, **nicht**, dass Mid-Roll-Werbung blockiert wird. Ein geeignetes Video muss erst gefunden werden (`scripts/compare/find-test-videos.mjs` ist dafür geschrieben, aber noch nicht gelaufen).
- Der Stillstand in Firefox nach dem Sprung ist nicht untersucht; er kann am Messwerkzeug (anderes Protokoll) liegen.
- Die Zahlen dieser Tabelle sind Einzelwerte ohne Wiederholung.

## Erkennung des Werbeblockers

| Aussage | Stand |
| --- | --- |
| In 12 + 12 + 12 nicht angemeldeten Aufrufen zeigte YouTube OpenNull keine Adblocker-Meldung, keine Wiedergabesperre, keinen Player-Fehler | **gemessen** (an einem Tag) |
| Ein unbeantworteter Cookie-Dialog hält jedes Video an (alle 100 ms `pauseVideo`) – sieht aus wie eine Sperre, ist keine | **nachgewiesen** |
| Die eigene Autoplay-Sperre verhinderte in 0.1.0 den Start | **nachgewiesen**, behoben |
| Der lange erste Start (≈13,5 s in 0.1.0 und Brave) ist eine absichtliche Verzögerung durch YouTube bei erkanntem Blocker | **Hypothese**, nicht belegt. Dafür spricht die fast gleiche Dauer in zwei verschiedenen Browsern; dagegen, dass er nur beim ersten Aufruf auftritt |
| Der lange erste Start von 0.1.0 (11–14 s) tritt in 0.2.0-dev nicht mehr auf (3,0–3,3 s) | **gemessen**, je 4 Starts |
| Die ältere Scriptlet-Bibliothek von 0.1.0 ist die Ursache des langen ersten Starts | **Hypothese**, der dafür geplante Versuch (0.2.0 mit alter Bibliothek) ist nicht durchgeführt |
| Serverseitige Erkennung (Konto, Verlauf, wiederholte Aufrufe) | **nicht untersucht** – erfordert angemeldete Tests |

## Nicht geprüft und offen

- Angemeldete Sitzungen (nur gemeinsam mit dem Projekteigentümer, mit ausdrücklich freigegebenem Testkonto).
- Mid-Roll und Post-Roll an einem Video, das tatsächlich solche Unterbrechungen hat; die bisherige Post-Roll-Prüfung erreichte das Videoende nicht und ist ohne Aussage.
- Untertitel (das Testvideo hat keine Untertitelspuren), eingebettete Videos, mehrfache Navigation innerhalb der Seite, viele Wiederholungen desselben Videos.
- Wiederholung der Hauptmessung mit identischer Fenstergrösse und abwechselnder Reihenfolge der Browser.
- Auflösungen 1440p und 2160p sowie verworfene Bilder über längere Zeit (eigene Videoleistungsmessung, siehe ROADMAP).
- Ursache des schnelleren Starts in Firefox; Ursache der zusätzlichen gestoppten `videoplayback`-Anfragen.
- Warum YouTube in OpenNull eine niedrigere Anfangsauflösung wählt als in den anderen Browsern.
- Welche Änderung den langen ersten Start von 0.1.0 beseitigt hat (Versuch mit alter Scriptlet-Bibliothek steht aus).
