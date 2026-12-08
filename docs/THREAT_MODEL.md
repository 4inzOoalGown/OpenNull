# Bedrohungsmodell

Stand: Version 0.1.0. Methode: Werte und Vertrauensgrenzen bestimmen, dann je Grenze Angreifer, Angriff, Gegenmassnahme
und Restrisiko festhalten.

## Schützenswerte Werte

1. Das Betriebssystem und die Dateien des Benutzers.
2. Zugangsdaten und Sitzungen des Benutzers auf Webseiten (Cookies, Speicher).
3. Verlauf, Lesezeichen und Einstellungen.
4. Die Integrität des Browsers selbst (Programmdateien, Filterregeln, Einstellungen).
5. Die Privatsphäre gegenüber Dritten (Tracker, Werbenetzwerke) und gegenüber dem Hersteller.

## Vertrauensgrenzen

```
Internet ──► Webinhalt im Render-Prozess (Sandbox) ──► Content-Skript (isolierte Welt) ──► Hauptprozess
Internet ──► Filterlisten / Scriptlet-Bibliothek ──► Filter-Compiler ──► Hauptprozess
Benutzer ──► Toolbar / interne Seiten ──► Hauptprozess ──► Betriebssystem
```

## Angreifer

| | Fähigkeit |
| --- | --- |
| A1 Bösartige Webseite | beliebiges HTML/JS im Tab, Pop-ups, Downloads, Weiterleitungen |
| A2 Kompromittierter Render-Prozess | wie A1, zusätzlich beliebige IPC-Nachrichten des Render-Prozesses |
| A3 Netzwerkangreifer | liest und verändert unverschlüsselten Verkehr, präsentiert falsche Zertifikate |
| A4 Kompromittierte Filterquelle | liefert beliebigen Inhalt unter der Adresse einer Filterliste |
| A5 Lokale Schadsoftware mit Benutzerrechten | liest und schreibt das Profil – **ausserhalb des Schutzziels** |

## Bedrohungen und Gegenmassnahmen

| Nr. | Bedrohung | Angreifer | Gegenmassnahme | Test | Restrisiko |
| --- | --- | --- | --- | --- | --- |
| T1 | Webseite ruft privilegierte Funktionen auf | A1 | Sandbox, Kontextisolation, kein `contextBridge` im Content-Skript | E2E Sicherheit 1 | Chromium-Sandbox-Ausbruch (nur durch Updates behebbar) |
| T2 | Gefälschte IPC-Nachrichten | A2 | Absenderprüfung (registrierte Ansicht **und** interne Frame-Adresse), Bereichsprüfung, strikte Schemas | E2E Sicherheit 2 | Fehler in einem einzelnen Handler |
| T3 | Webseite öffnet oder imitiert interne Seiten | A1 | internes Schema nur in eigener Sitzung; Navigationsregeln; Warnseiten als eigene Ansicht über dem Tab; `data:`-Navigation im Hauptframe gesperrt | Unit + E2E | Seiten können das Aussehen interner Seiten nachbauen; die Adressleiste zeigt aber die echte Adresse |
| T4 | XSS in interner Seite durch Seitentitel, Adressen, Listennamen | A1, A4 | React-Escaping, CSP ohne Inline-Skripte und ohne `eval`, kein Netzwerkzugriff aus internen Seiten | E2E Sicherheit 3 | – |
| T5 | Zugriff auf lokale Dateien oder Protokoll-Handler | A1 | nur `http`, `https`, `about:blank`, `blob:` aus Webinhalt; `file:` nur über die Adressleiste | Unit `checkContentNavigation` | Benutzer öffnet selbst eine bösartige lokale HTML-Datei |
| T6 | Manipulierte oder beschädigte Filterliste legt den Schutz lahm | A3, A4 | nur HTTPS, Grössenlimit 40 MB, Formatprüfung, Schrumpfungsprüfung, Vorversion bleibt aktiv, Rollback | Unit + E2E | Liste mit plausiblen, aber falschen Regeln (z. B. Ausnahmen für Werbung oder Sperren legitimer Seiten) |
| T7 | Codeausführung über Filterlisten | A4 | Listen können nur vorhandene Scriptlets mit Argumenten aufrufen; kein eigener Code; Parsen im separaten Prozess | Architektur | **Die Scriptlet-Bibliothek selbst ist Code aus dem Netz** (HTTPS, GitHub). Wer diese Quelle kompromittiert, führt Code in Webseiten aus. Abhilfe geplant: Prüfsumme anheften |
| T8 | Mächtige Scriptlets (`trusted-*`) aus Drittlisten | A4 | – | – | Die Engine unterscheidet nicht nach Vertrauenswürdigkeit der Liste. Eigene, vom Benutzer hinzugefügte Listen können solche Scriptlets nutzen. Hinweis in der Oberfläche; Einschränkung auf Standardlisten geplant |
| T9 | Abhören oder Verändern von Verbindungen | A3 | HTTPS bevorzugt, Warnung vor HTTP, Zertifikatsfehler ohne Umgehung | E2E TLS | Seiten ohne HTTPS nach bewusster Freigabe |
| T10 | Bekannte Schad- oder Phishing-Seite | A1 | Sperrlisten vor dem Laden, Warnseite mit bewusster Bestätigung | E2E | Unbekannte oder neue Seiten |
| T11 | Unerwünschte Programmausführung durch Download | A1 | nie automatisch öffnen; ausführbare Dateien liegen bis zur Bestätigung unter neutralem Namen; Mark of the Web | E2E Downloads | Benutzer bestätigt und startet die Datei |
| T12 | Pfadangriffe über Dateinamen | A1 | Bereinigung, Auflösung strikt im Zielordner, kein Überschreiben | Unit + E2E | – |
| T13 | Erschleichen von Berechtigungen | A1 | Standard Ablehnung, nur sichere Ursprünge, Geräte-APIs immer abgelehnt, unbekannte Berechtigungen abgelehnt | Unit + E2E | Benutzer erlaubt bewusst |
| T14 | Pop-ups, Pop-under, Klick-Fallen | A1 | Gestenfenster 1,5 s, ein Fenster pro Geste, Werbeziele gesperrt | Unit + E2E | Legitimes zweites Fenster wird blockiert (im Schild-Menü freigebbar) |
| T15 | Vermischung privater und normaler Sitzung | A1 | eigene Speicherpartition, kein Verlauf, keine dauerhaften Berechtigungen, Löschen beim Schliessen | E2E | Fingerprinting über Sitzungen hinweg |
| T16 | Manipuliertes Programmpaket oder Update | A3 | Prüfsummen; ASAR-Integrität | – | **Offen:** keine Signatur. Ein Angreifer mit Kontrolle über den Download kann ein verändertes Paket ausliefern |
| T17 | Manipulierte Einstellungen oder Importdateien | A5, Benutzer | jede Einstellung wird beim Laden bereinigt; Import validiert jeden Teil | Unit + E2E | A5 ist nicht im Schutzziel |
| T18 | Verwundbare Abhängigkeit | – | `npm audit` vor jedem Release; ausgelieferter Code hat wenige Abhängigkeiten | Bericht | zeitlicher Abstand zu Chromium-Korrekturen |
| T19 | Fingerprinting | A1 | bekannte Skripte über Listen, neutraler User-Agent, WebRTC-Richtlinie | – | Canvas, WebGL, Audio, Schriften, Bildschirmgrösse bleiben messbar |

## Bewusst nicht abgedeckt

- Angreifer mit lokalen Benutzerrechten (A5). Das Profil ist nicht verschlüsselt.
- Physischer Zugriff auf das Gerät.
- Seitenkanäle des Prozessors.
- Schutz der Vertraulichkeit gegenüber dem Betreiber des Netzwerks über das hinaus, was HTTPS leistet.

## Offene Punkte mit Sicherheitsbezug

Stand Branch `v0.2.0-dev`, 8. Dezember 2026:

1. Signierung und signierte Updates (T16) – **offen**, braucht ein Code-Signing-Zertifikat.
2. ~~Prüfsumme oder Signatur für die Scriptlet-Bibliothek (T7)~~ – im Branch erledigt: mitgelieferte Bibliothek, gegen eingebaute SHA-256 geprüft.
3. ~~`trusted-*`-Scriptlets nur aus Standardlisten zulassen (T8)~~ – im Branch erledigt: Vertrauensstufen je Liste (SEC-002).
4. ~~Dialog für HTTP-Authentifizierung~~ – im Branch erledigt (BUG-007).
5. Update-Hinweis: Prüfung nur auf Knopfdruck; funktioniert erst, wenn die Versionsliste öffentlich erreichbar ist – **offen**.
6. Befehlszeilenschalter, die Schutz abschalten (neu, T20) – im Branch erledigt (SEC-006).
7. Unabhängiges Audit – **offen**.

| Nr. | Bedrohung | Angreifer | Gegenmassnahme | Test | Restrisiko |
| --- | --- | --- | --- | --- | --- |
| T20 | Start des Browsers mit Schaltern, die Schutz abschalten (manipulierte Verknüpfung, Fern-Debugging zum Auslesen von Cookies) | A5 und alles, was eine Verknüpfung anlegen kann | installiertes Programm ignoriert solche Schalter oder startet nicht; Fern-Debugging nur mit eigenem Profil | Unit + Prüfung des gebauten Programms | Wer Code mit Benutzerrechten ausführt, kann das Profil direkt lesen (A5 bleibt ausserhalb des Schutzziels) |
