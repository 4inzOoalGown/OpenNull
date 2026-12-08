# Architektur

Stand: Version 0.1.0 · Electron 45.6.1 · Chromium 156 · Node.js 24 (in Electron)

## 1. Überblick

```
┌──────────────────────────── Hauptprozess (vertrauenswürdig) ────────────────────────────┐
│ bootstrap · WindowManager · Tab · RequestPipeline · AdblockService · PermissionService   │
│ DownloadService · WebSessions · IPC-Dispatcher · SQLite-Datenbank                        │
└───────┬───────────────────────┬──────────────────────────┬───────────────────────┬──────┘
        │ geprüfte IPC          │ geprüfte IPC             │ 3 enge Kanäle         │ Nachricht
┌───────▼────────┐   ┌──────────▼─────────┐   ┌────────────▼───────────┐   ┌───────▼────────┐
│ Toolbar-UI     │   │ Interne Seiten     │   │ Webseiten (Tabs)       │   │ Filter-Compiler│
│ (React)        │   │ (React)            │   │ Sandbox, kein Node     │   │ Utility-Prozess│
│ Sitzung intern │   │ Sitzung intern     │   │ Sitzung web / privat   │   │ kurzlebig      │
└────────────────┘   └────────────────────┘   └────────────────────────┘   └────────────────┘
```

Ein Fenster ist ein `BaseWindow` mit mehreren `WebContentsView`: eine Ansicht für die Toolbar (immer zuoberst) und
je eine pro Tab. Nur die Ansicht des aktiven Tabs hängt im Fenster.

## 2. Technologie-Entscheidungen

### 2.1 Electron statt eigenem Chromium-Fork

| | Electron | Chromium-Fork (wie Brave) | CEF |
| --- | --- | --- | --- |
| Aufwand bis zum lauffähigen Browser | Tage | Monate; Build braucht >100 GB und Stunden | Wochen |
| Sicherheitsupdates | neue Electron-Version einspielen (alle ~8 Wochen ein Chromium-Sprung, dazwischen Patches) | eigenes Rebase jeder Chromium-Version | CEF-Release abwarten |
| Werbeblockierung im Netzwerkstapel | `webRequest` im Hauptprozess (ein Listener pro Sitzung) | direkt im Netzwerkdienst | Request-Handler |
| Scriptlets vor Seitenskripten | über Preload möglich (nachgewiesen, siehe 4.3) | nativ | über Render-Prozess-Handler |
| Chrome-Erweiterungen | nur ein Teil der APIs | vollständig | nicht vorhanden |
| Widevine-DRM | nicht enthalten | lizenzierbar | nicht enthalten |
| Browser-Härtung (Site Isolation, Sandbox) | vorhanden, wenn korrekt konfiguriert | vollständig | vorhanden |

**Entscheidung: Electron.** Die im Auftrag genannten Prüfpunkte wurden praktisch untersucht:

- *YouTube:* Die fertige Electron-Anbindung der Ghostery-Engine injiziert Scriptlets asynchron aus dem Hauptprozess und
  nur in den Hauptframe. Das ist für YouTube zu spät. Mit einer eigenen Anbindung (synchroner Abruf im Preload,
  Ausführung über `webFrame.executeJavaScript` in der Hauptwelt) laufen die Scriptlets nachweislich vor dem ersten
  Seitenskript (E2E-Test «scriptlet runs before the first page script»). Die verbleibende YouTube-Einschränkung
  (verzögerter Start) ist serverseitig und keine Electron-Grenze.
- *Prozessisolation:* Sandbox, Kontextisolation und getrennte Sitzungen funktionieren wie in Chromium.
- *Browser-Sicherheit:* Electron liefert keine Browser-Oberfläche mit; alle Schutzfunktionen eines Browsers
  (Navigationsregeln, Berechtigungen, Download-Schutz, Warnseiten) mussten selbst gebaut werden und sind getestet.

**Nachteile, die bleiben:** kein Widevine, eingeschränkte Erweiterungs-APIs, Abhängigkeit vom Electron-Releasezyklus,
grössere Angriffsfläche als bei einem reinen Chromium, weil ein Node.js-Hauptprozess existiert.
Ein späterer Wechsel auf einen Chromium-Fork bleibt möglich: Filterengine, Listenverwaltung, Regeln, Datenbank und
Oberfläche sind eigene Pakete ohne Electron-Abhängigkeit.

### 2.2 Filterengine: Ghostery Adblocker

Geprüft wurden Ghostery Adblocker (TypeScript, MPL-2.0) und Brave adblock-rust (Rust, MPL-2.0).

- Ghostery läuft ohne nativen Compiler, serialisiert kompilierte Engines (Laden in ~36 ms statt Neuparsen),
  liefert einen DOM-Beobachter für kosmetische Filter und unterstützt Scriptlets, Redirects, `$csp`, `$removeparam`.
- adblock-rust ist bei sehr grossen Listen sparsamer im Speicher, braucht aber eine Rust-Toolchain und native Module
  für jede Plattform. Auf dem Entwicklungsrechner ist kein Rust installiert.

**Entscheidung: Ghostery**, hinter der Schnittstelle `FilterEngine`/`EngineFactory`
([packages/adblock-engine/src/types.ts](../packages/adblock-engine/src/types.ts)). Der Rest des Browsers kennt nur diese
Schnittstelle. Engine-spezifisch sind genau zwei Dateien: der Adapter `ghostery.ts` und die Auswertung prozeduraler
Regeln im Content-Skript (`apps/desktop/src/preload/extended.ts`).

Gemessen (reale Listen, 323'802 Netzwerk- und 46'591 kosmetische Regeln): 10 µs pro Anfrage, Kompilierung aller
Engines 1,1 s im Hintergrundprozess, Laden beim Start rund 70 ms.

### 2.3 Datenbank: `node:sqlite`

SQLite ist in der Node-Laufzeit von Electron eingebaut. Dadurch entfällt ein natives Modul (kein Compiler, kein
Rebuild pro Electron-Version). Die API ist synchron; Zugriffe sind kurze, indexierte Abfragen im WAL-Modus.
Schreiblast aus dem Netzwerkpfad (Statistik) wird im Speicher gesammelt und alle 5 Sekunden in einer Transaktion
geschrieben. **Nachteil:** Abfragen laufen im Hauptprozess. Sollte das messbar stören, lässt sich das Paket
`@browser/database` in einen Worker verlegen, ohne die Aufrufer zu ändern (Roadmap).

### 2.4 Build: esbuild + Vite

Hauptprozess und Preload-Skripte werden mit esbuild zu je einer Datei gebündelt (Sandbox-Preloads müssen eine
einzelne Datei ohne `require` sein). Die Oberfläche baut Vite. Zur Laufzeit gibt es kein `node_modules`.

### 2.5 Abweichungen von der vorgeschlagenen Paketstruktur

`session-manager`, `tab-manager`, `download-manager` und `browser-core` sind keine eigenen Pakete, sondern Module
in `apps/desktop/src/main`. Grund: Sie bestehen fast nur aus Electron-Aufrufen und lassen sich ohne Electron nicht
sinnvoll testen. Alles, was ohne Electron prüfbar ist (Regeln, Parser, Speicher, Engine), liegt in Paketen und wird
dort mit Unit-Tests abgedeckt. `settings` ist Teil von `shared`, weil Hauptprozess und Oberfläche dasselbe Schema brauchen.

## 3. Prozess- und Vertrauensmodell

| Komponente | Vertrauen | Sitzung | Preload | Rechte |
| --- | --- | --- | --- | --- |
| Hauptprozess | voll | – | – | Dateisystem, Netzwerk, Datenbank |
| Toolbar | vertrauenswürdig | `internal` (im Speicher) | `internal.cjs` | API-Methoden mit Geltungsbereich `chrome` |
| Interne Seiten, Warnseiten | vertrauenswürdig | `internal` | `internal.cjs` | API-Methoden mit Geltungsbereich `page` |
| Webseiten | **nicht vertrauenswürdig** | `persist:web` oder `private-N` | `content.cjs` | keine API, drei eng begrenzte Kanäle |
| Filter-Compiler | eingeschränkt | – | – | liest und schreibt nur im Filterordner |
| Browser-eigene Anfragen | – | `system` (ohne Cookies) | – | Filterlisten, Vorschläge, SponsorBlock, Update-Prüfung |

Für alle Ansichten gilt: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`,
`webviewTag: false`. Die Standardsitzung von Electron bleibt ungenutzt.

**Internes Schema.** `opennull://` wird nur in der Sitzung `internal` registriert. Websitzungen können diese Adressen
nicht auflösen; zusätzlich blockieren Navigationsregeln jeden Versuch. Interne Seiten erhalten eine CSP ohne
Inline-Skripte, ohne `eval` und ohne Netzwerkzugriff (`connect-src 'none'`).

**IPC.** Es gibt einen einzigen Kanal für privilegierte Aufrufe. Jeder Aufruf durchläuft
([ipc.ts](../apps/desktop/src/main/ipc.ts)):

1. Absender ist eine registrierte vertrauenswürdige Ansicht **und** ihr Hauptframe zeigt eine interne Adresse.
2. Die Methode existiert und ist für diese Art Ansicht erlaubt.
3. Das Argument besteht die Prüfung der Methode (strikte Schemas, unbekannte Schlüssel werden abgelehnt).

Die Methodentabelle ([api.ts](../apps/desktop/src/main/api.ts)) ist typisiert; eine fehlende oder falsch typisierte
Methode ist ein Compilerfehler.

**Kanäle des Content-Skripts** ([content-ipc.ts](../apps/desktop/src/main/content-ipc.ts)): Abruf der Filter für den
eigenen Frame, Nachfrage zu DOM-Merkmalen, SponsorBlock-Abschnitte (nur YouTube-Hauptframe) und ein Zählereignis.
Sie liefern nur aus Filterlisten abgeleitete Daten und akzeptieren nur geprüfte, grössenbegrenzte Eingaben.
Das Content-Skript ruft `contextBridge` nie auf; die Seite sieht keine zusätzlichen Objekte.

## 4. Werbeblockierung

### 4.1 Anfrage-Pipeline

Electron erlaubt pro Sitzung genau einen `webRequest`-Listener. Alle Netzwerkentscheidungen fallen deshalb an einer
Stelle ([request-pipeline.ts](../apps/desktop/src/main/request-pipeline.ts)), in fester Reihenfolge:

1. **Gefährliche Ziele** (Sicherheits-Engine aus Schadsoftware- und Phishing-Listen, Heuristik für ähnliche Adressen).
   Gilt immer, auch bei Webseiten-Ausnahmen.
2. **HTTPS bevorzugen** für Navigationen im Hauptframe (lokale und private Adressen ausgenommen).
3. **Tracking-Parameter** entfernen (nur Hauptframe, nur GET, nie bei Anmelde-, Zahlungs- oder signierten Adressen).
4. **Filterengine**: blockieren, auf neutrale Ressource umleiten, `$removeparam` anwenden.

Dokumente werden nur durch ausdrückliche `$document`-Regeln blockiert; einfache Netzwerkregeln sperren nie eine
ganze Seite. Blockierte Anfragen werden über eine zweite, kleine Engine (nur Datenschutzlisten) als «Tracker» oder
«Werbung» eingeordnet.

### 4.2 Drei Engines, ein Cache

`content` (Werbung, Tracking, Störelemente, eigene Regeln), `tracker` (Klassifizierung), `security` (unabhängig von
Ausnahmen). Der Compiler läuft in einem Utility-Prozess und schreibt serialisierte Engines. Ein Schlüssel aus
Engine-Version, Prüfsummen aller aktiven Listen, eigenen Regeln und Scriptlet-Bibliothek entscheidet, ob beim Start
der Cache geladen oder neu kompiliert wird. Unveränderte Listen werden nie erneut geparst.

### 4.3 Kosmetische Filter und Scriptlets

Das Content-Skript holt beim Laden jedes Frames mit **einem synchronen** IPC-Aufruf Stylesheet, Scriptlets und
prozedurale Regeln. Synchron, weil Scriptlets vor dem ersten Seitenskript laufen müssen; die Antwort kommt aus dem
Speicher (im Mittel 14 µs Nachschlagezeit). Jedes Scriptlet läuft in einem eigenen Block, damit gleichnamige
Hilfsdeklarationen nicht kollidieren und ein Fehler nicht auf die Seite durchschlägt.

Generische kosmetische Regeln werden nur für Klassen, IDs und Links nachgeschlagen, die im Dokument vorkommen
(Beobachter der Ghostery-Engine, gebündelt alle 60 ms). Prozedurale Regeln werden gedrosselt neu ausgewertet;
dauert ein Durchlauf über 30 ms, verdoppelt sich das Intervall.

**Scriptlets und Vertrauen.** Filterlisten können nur Scriptlets aus der mitgeladenen Bibliothek (uBlock Origin, über
das Ghostery-Projekt verteilt) mit Argumenten aufrufen. Eigener Code aus Listen wird nicht ausgeführt. Die Bibliothek
selbst wird über HTTPS geladen und ist damit Teil der vertrauten Basis (siehe Bedrohungsmodell, Punkt T7).

### 4.4 YouTube-Modul

[youtube.ts](../apps/desktop/src/preload/youtube.ts) läuft nur im Hauptframe von youtube.com. Die eigentliche
Werbeblockierung leisten Listen und Scriptlets. Das Modul ergänzt eine Rückfallebene (Überspringen-Schaltfläche
klicken oder ans Ende des Werbeclips springen, höchstens drei Versuche pro Clip, nie Änderung der
Wiedergabegeschwindigkeit) und optional SponsorBlock. Es beobachtet nur das `class`-Attribut des Players.

### 4.5 Pop-up-Schutz

`window.open` erreicht immer den Hauptprozess. Erlaubt wird ein Pop-up nur, wenn in den letzten 1,5 Sekunden eine
echte Eingabe im Tab stattfand, es das erste seit dieser Eingabe ist und das Ziel keine Werberegel trifft
([popups.ts](../packages/security-engine/src/popups.ts)). Erlaubte Pop-ups öffnen als Tab und behalten die
Beziehung zum öffnenden Fenster (`window.opener`), damit Anmelde- und Zahlungsabläufe funktionieren.

## 5. Datenhaltung

Alles liegt lokal im Profilordner: `browser.db` (Einstellungen, Lesezeichen, Verlauf, Downloads, Berechtigungen,
Ausnahmen, Statistik, Sitzung), `filters/` (Listen, Vorversionen, kompilierte Engines), `Partitions/web`
(Chromium-Daten der normalen Sitzung). Schemaänderungen laufen über nummerierte Migrationen. Eine beschädigte
Datenbank wird beiseitegelegt und neu angelegt; ungültige Einstellungswerte fallen auf sichere Standardwerte zurück.

## 6. Oberfläche und Design

Die Oberfläche (`@browser/ui`) kennt den Browser nur über die typisierte API. Farben, Abstände und Typografie stehen
in [tokens.css](../packages/ui/src/tokens.css), Icons in `icons.tsx`, Texte in `strings-*.ts`, der Name in
`branding.ts`. Ein neues Design ersetzt diese Dateien, ohne Logik anzufassen.

## 7. Erweiterbarkeit

- **Linux und macOS:** Der Code verwendet keine Windows-APIs ausser der optionalen Kennzeichnung heruntergeladener
  Dateien. Tastenkürzel berücksichtigen die Befehlstaste, Importpfade für fremde Lesezeichen sind für alle drei
  Systeme hinterlegt, die Paketierung enthält AppImage-, deb- und dmg-Ziele. Offen: Fensterleiste unter macOS,
  Signierung und Notarisierung, Tests auf den Systemen.
- **Erweiterungen:** Electron kann entpackte Chrome-Erweiterungen pro Sitzung laden, unterstützt aber nur einen
  Teil der `chrome.*`-APIs. Geplant ist ein eigener Erweiterungsdienst mit Berechtigungsabfrage; solange er fehlt,
  ist das Laden bewusst nicht erreichbar.
- **Passwortmanager:** Vorgesehen ist ein eigenes Paket, das Geheimnisse ausschliesslich über `safeStorage`
  (Windows DPAPI, macOS-Schlüsselbund, libsecret) verschlüsselt. Keine eigene Kryptografie.
- **Andere Filterengine:** `EngineFactory` implementieren und in `packages/adblock-engine/src/index.ts` eintragen.
