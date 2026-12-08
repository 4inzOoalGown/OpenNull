# Analyse: Was sich von ReVanced auf einen Webbrowser übertragen lässt

Stand: 8. Dezember 2026. Grundlage ist der tatsächlich gelesene Quellcode, nicht die Projektbeschreibung.
Aus ReVanced wurde **kein Code übernommen** (Lizenz GPL-3.0, Android-Bytecode-Patches – weder rechtlich nötig noch technisch verwendbar). Übernommen wurde ein Prinzip.

## 1. Wo der Quellcode liegt

| Projekt | Fundort | Zustand am 8.12.2026 |
| --- | --- | --- |
| ReVanced Patches | `github.com/ReVanced/revanced-patches` | **gesperrt** (HTTP 451, DMCA-Meldung vom 12.3.2026, gesamtes Fork-Netz mit 702 Repositories). Anlass ist ein Streit mit dem Fork «Morphe» über GPL-Bedingungen in einem einzelnen Entwicklungszweig, nicht der Inhalt der Patches selbst. |
| ReVanced Patches (offiziell umgezogen) | `gitlab.com/ReVanced/revanced-patches`, Zweig `main`, Stand `015fe10a` (31.5.2026) | erreichbar; hier gelesen. Der Verweis steht im offiziellen Repository `ReVanced/where-is-revanced-patches`. |
| ReVanced Patcher | `github.com/ReVanced/revanced-patcher` | erreichbar, GPL-3.0, letzte Änderung 9.6.2026 |
| ReVanced Integrations | `github.com/ReVanced/revanced-integrations` | archiviert (Oktober 2024); der Code lebt als `extensions/` im Patches-Repository weiter |
| uBlock Origin | `github.com/gorhill/uBlock`, Version 1.77.4 (`107ff911`) | erreichbar; daraus stammt die Scriptlet-Bibliothek von OpenNull |
| uAssets (Filterlisten) | `github.com/uBlockOrigin/uAssets` | erreichbar; Listen werden laufend aktualisiert |
| Ghostery Adblocker | `github.com/ghostery/adblocker`, 2.20.3 | erreichbar; Filterengine von OpenNull |

## 2. Wie ReVanced Videowerbung entfernt

Gelesene Dateien (GitLab, Zweig `main`):

- `patches/src/main/kotlin/app/revanced/patches/youtube/ad/video/VideoAdsPatch.kt` (54 Zeilen)
- `patches/src/main/kotlin/app/revanced/patches/youtube/ad/video/Fingerprints.kt` (9 Zeilen)
- `extensions/youtube/src/main/java/app/revanced/extension/youtube/patches/VideoAdsPatch.java` (26 Zeilen)
- `patches/src/main/kotlin/app/revanced/patches/youtube/ad/general/HideAdsPatch.kt` (222 Zeilen) samt `Fingerprints.kt`

### Der Patch «Video ads»

Der gesamte Eingriff besteht aus vier Bytecode-Anweisungen am **Anfang einer einzigen Methode** der YouTube-App:

1. Die Methode wird nicht über ihren (verschleierten, sich ändernden) Namen gefunden, sondern über zwei Zeichenketten, die in ihr vorkommen: `"TriggerBundle doesn't have the required metadata specified by the trigger "` und `"Ping migration no associated ping bindings for activated trigger: "`. Das ist die Stelle, an der die App **Werbeauslöser** («Trigger») verarbeitet, also aus der Player-Antwort heraus Werbeplätze aktiviert.
2. Am Methodenanfang wird `VideoAdsPatch.shouldShowAds()` aufgerufen; liefert das `false`, kehrt die Methode sofort zurück (`return-void`).

Folge: Die Werbeplätze stehen zwar in den Daten, aber die Logik, die daraus Werbeanfragen und Werbewiedergabe macht, läuft nie an. Es wird nichts übersprungen, stummgeschaltet oder versteckt – die Werbung wird gar nicht erst angefordert.

### Client-Spoofing

Dieselbe Klasse enthält `hideShortsAds(String osName)`: Statt des echten Betriebssystemnamens wird `"Android Automotive"` in den Client-Kontext geschrieben. Der Server liefert für diesen Client-Typ keine Werbe-Shorts aus. Das ist kein Eingriff in die Wiedergabe, sondern eine veränderte Selbstauskunft des Clients, auf die der **Server** anders antwortet.

### Der Patch «Hide ads»

Dieser Patch entfernt **sichtbare** Werbeelemente, keine Videowerbung: Er hängt einen Filter in das UI-Framework der App (Litho) und blendet Bausteine nach ihrer Kennung aus, schliesst Vollbild-Werbedialoge direkt nach dem Öffnen, setzt die Abmessungen der «Premium holen»-Ansicht auf null und versteckt Ansichten, die das Werbe-Kennzeichen `ad_attribution` tragen. Er ist das Gegenstück zu kosmetischen Filtern in einem Browser.

### Umgang mit Änderungen an YouTube

- Jeder Patch nennt die App-Versionen, mit denen er geprüft ist (`compatibleWith(… "20.14.43", "20.21.37", …)`); auf anderen Versionen wird er nicht angewendet.
- Gesucht wird über stabile Merkmale (Zeichenketten, Befehlsmuster), nicht über Namen.
- Patches sind einzeln schaltbar und haben Abhängigkeiten (`dependsOn`).

## 3. Was übertragbar ist – und was nicht

| ReVanced | Webbrowser | Bewertung |
| --- | --- | --- |
| Werbeauslöser-Methode kehrt sofort zurück | Werbeplätze (`adPlacements`, `playerAds`, `adSlots`) aus den Player-Daten entfernen, **bevor** der Player sie liest | **übertragbar und umgesetzt.** Gleiche Wirkung, andere Stelle: Statt den Code zu ändern, der die Auslöser verarbeitet, erhält er keine. |
| Bytecode der App vor der Installation umschreiben | Den ausgelieferten Player-Code (`base.js`) beim Laden umschreiben | **nicht umgesetzt.** Electron kann Antworten nicht über `webRequest` verändern; nötig wäre ein eigener Protokoll-Handler für sämtliche HTTPS-Anfragen der Sitzung oder die Debugger-Schnittstelle pro Tab. Beides ist ein grosser Eingriff mit eigenen Risiken, und der Player-Code wechselt mehrmals pro Woche (am 8.12.2026: Build `4478f82b`). Die Datenebene ist stabiler als die Codeebene. |
| Fingerprints statt Namen | Regeln auf Datenstrukturen und Endpunkte statt auf verschleierte Funktionsnamen | **übertragbar und umgesetzt** (JSON-Pfade, URL-Muster). |
| `compatibleWith` | Geprüfter Versionsbereich je Patch (`INNERTUBE_CLIENT_VERSION`) | **übertragbar und umgesetzt.** Anders als eine installierte App lässt sich die Webversion nicht festhalten; ausserhalb des Bereichs läuft ein Patch deshalb weiter, wird aber als «mit dieser Version nicht geprüft» ausgewiesen und durch Zustandsprüfungen überwacht. |
| Einzeln schaltbare Patches mit Abhängigkeiten | Patch-Verzeichnis mit Metadaten, Schaltern, Abhängigkeiten | **übertragbar und umgesetzt.** |
| Client-Spoofing (`osName`) | Ausgehende Player-Anfragen so verändern, dass der Server keine Werbung einplant | **als Prinzip vorhanden, aber nicht selbst gepflegt.** Die Schnellkorrektur-Liste von uBlock Origin enthält genau solche Regeln (`trusted-edit-inbound-object` auf `JSON.stringify`: Kontextfelder `clientScreen`, `params`). Sie ändern sich häufig; OpenNull bezieht sie über die Listenaktualisierung statt sie fest einzubauen. |
| UI-Bausteine per Litho-Filter ausblenden | Kosmetische Filter | bereits vorhanden (Filterlisten). |
| Signaturprüfung/GmsCore-Ersatz | – | nicht anwendbar (Android-spezifisch). |

### Unterschiede zwischen App und Webplayer

- Die App ist ein festes, installiertes Programm; der Patch wird einmal angewendet. Der Webplayer wird bei jedem Seitenaufruf frisch vom Server geladen – jede Massnahme muss bei jedem Laden zum richtigen Zeitpunkt greifen (Dokumentstart).
- In der App bestimmt allein der Client, ob ein Auslöser verarbeitet wird. Im Web streamt der Server die Videodaten (SABR, per POST) und kann darauf reagieren, was der Client anfragt. Beobachtet wurde das in der veröffentlichten Version 0.1.0: Der Server lieferte rund 13 Sekunden lang keine Videodaten (siehe YOUTUBE_TEST_REPORT.md).
- Im Web kann die Seite prüfen, ob ihre eigenen Funktionen (`fetch`, `JSON.parse`) verändert wurden. In der App gibt es diese Angriffsfläche so nicht.

## 4. Was daraus in OpenNull geworden ist

Das YouTube-Modul (`packages/youtube-module`, Beschreibung in YOUTUBE_ARCHITECTURE.md und YOUTUBE_PATCHES.md) setzt das Prinzip in drei Schichten um:

1. **Vorbeugend, Datenebene:** Werbeplätze werden aus den Startdaten und aus nachgeladenen Player-Antworten entfernt (eigene Patches) – das Gegenstück zum sofortigen Rücksprung.
2. **Vorbeugend, Netzwerkebene:** Werbe-Endpunkte und die nur von Werbung verwendeten Videodaten-Anfragen werden blockiert, bevor Daten fliessen.
3. **Nur als Notfall:** Erreicht ein Werbeclip trotzdem den Player, wird er übersprungen. Das zählt ausdrücklich nicht als vorbeugende Blockierung und wird in der Diagnose als Fehlschlag der Schichten 1 und 2 gezählt.

Die täglich wechselnden Gegenmassnahmen gegen YouTubes Erkennung kommen aus den uBlock-Origin-Listen; die dafür nötige Scriptlet-Bibliothek ist fest eingebunden und per Prüfsumme gesichert.

## 5. Lizenzhinweise

- ReVanced Patches/Patcher: GPL-3.0. Nichts übernommen; die Analyse zitiert zwei Zeichenketten und beschreibt das Verfahren.
- uBlock Origin (Scriptlets): GPL-3.0-or-later. Die Scriptlet-Bibliothek wird unverändert (nur verkleinert) als eigene Datei mitgeliefert, siehe THIRD_PARTY_NOTICES.md und LICENSES.md.
- Die Regeln der eigenen Patches sind Filterregeln in der üblichen Syntax; sie verwenden Scriptlet-Namen und JSON-Pfade, die auch in den uBlock-Listen vorkommen.
