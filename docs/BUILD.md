# Build und Release

## Voraussetzungen

- Windows 10/11 x64 (einzige bisher getestete Plattform)
- Node.js 26 mit npm (siehe `.nvmrc`; entwickelt mit Node 26.14, npm 11.21). Mit Node 22 stürzt das Herunterladen der Filterlisten in Nodes eigener fetch-Implementierung ab (GitHub-Lauf vom 8. Dezember 2026).
- Git
- **Kein** C++-Compiler, kein Python, kein Rust: Die Anwendung enthält keine nativen Module.

## Befehle

| Befehl | Wirkung |
| --- | --- |
| `npm ci` | Abhängigkeiten exakt nach `package-lock.json` installieren |
| `npm start` | alles bauen und den Browser starten |
| `npm run start:fast` | starten ohne neu zu bauen |
| `npm run build` | Bündel nach `apps/desktop/dist` (Hauptprozess, Preloads, Oberfläche) |
| `npm run typecheck` | TypeScript (Strict Mode) über alle Pakete und Tests |
| `npm test` | Unit-, Integrations- und Sicherheitstests (Vitest) |
| `npm run test:e2e` | End-to-End-Tests im echten Browser gegen lokale Testseiten |
| `npm run test:all` | Typprüfung + alle automatisierten Tests |
| `npm run test:live` | Lauf gegen öffentliche Webseiten und YouTube; Teile wählbar mit `LIVE_PARTS=compat,sites,youtube` |
| `npm run bench` | Mikro-Benchmark der Filterengine mit den echten Listen |
| `npm run dist` | Produktions-Build, Installer und portable Version nach `release/` |

Der erste Aufruf von `npx electron` lädt die Electron-Laufzeit (ca. 130 MB) herunter.

## Verzeichnis `dist`

```
apps/desktop/dist/main/main.cjs            Hauptprozess (eine Datei, enthält alle Bibliotheken)
apps/desktop/dist/main/filter-worker.cjs   Filter-Compiler für den Utility-Prozess
apps/desktop/dist/preload/content.cjs      Content-Skript für Webseiten
apps/desktop/dist/preload/internal.cjs     Brücke für Toolbar und interne Seiten
apps/desktop/dist/renderer/                Oberfläche (chrome.html, page.html, assets/)
```

## Pakete erstellen

```powershell
npm run dist
```

erzeugt `release/OpenNull-<version>-x64-setup.exe` (NSIS, pro Benutzer, Zielordner wählbar) und
`release/OpenNull-<version>-x64-portable.exe`. Konfiguration:
[apps/desktop/electron-builder.config.cjs](../apps/desktop/electron-builder.config.cjs).

### Zwei Stolpersteine unter Windows

1. **Pfadlänge.** NSIS und Chromium scheitern, wenn Pfade 260 Zeichen überschreiten. Das Repository sollte in einem
   kurzen Pfad liegen (z. B. `C:\src\opennull`).
2. **PowerShell im Pfad.** `electron-builder` ruft `powershell.exe` auf. Aus Git Bash heraus kann das fehlen;
   `npm run dist` dann in PowerShell ausführen.

Der veröffentlichte Stand 0.1.0 wurde aus einem frischen `git clone` in einem kurzen Pfad gebaut:
`npm ci` → `npm run typecheck` → `npm test` → `node scripts/build.mjs --production` → `electron-builder`.

### Reproduzierbarkeit

Gleicher Commit und `npm ci` ergeben dieselben Bündel in `dist/` (esbuild und Vite arbeiten deterministisch,
Dateinamen der Oberfläche enthalten Inhalts-Hashes). Die `.exe`-Pakete sind **nicht** bitgenau reproduzierbar:
NSIS und das 7z-Archiv enthalten Zeitstempel. Bitgenaue Pakete stehen auf der Roadmap.

### Signierung

Es ist kein Zertifikat hinterlegt; `electron-builder` überspringt die Signierung. Sobald ein Zertifikat vorhanden
ist, genügen die Umgebungsvariablen `CSC_LINK` und `CSC_KEY_PASSWORD`.

### Linux und macOS

Die Ziele (`AppImage`, `deb`, `dmg`) sind eingetragen, aber weder gebaut noch getestet. Erwartete Arbeiten stehen in
[ARCHITECTURE.md](ARCHITECTURE.md), Abschnitt 7.

## Release-Ablauf

1. Electron auf die neueste Patchversion der Hauptlinie setzen (`apps/desktop/package.json`).
2. `npm ci`, `npm run test:all`.
3. `npm run test:live`; Ergebnis mit `docs/reports/` vergleichen und den neuen Bericht ablegen.
4. `npm audit`; Meldungen zu ausgeliefertem Code beheben.
5. Version in `package.json` und `apps/desktop/package.json` anheben, `CHANGELOG.md` ergänzen.
6. Aus einem frischen Klon: `npm ci`, `npm run dist`.
7. Installer still installieren, starten, deinstallieren (siehe Testbericht, Abschnitt Paketierung).
8. Tag `vX.Y.Z` setzen, Pakete und `SHA256SUMS.txt` als GitHub-Release veröffentlichen.
