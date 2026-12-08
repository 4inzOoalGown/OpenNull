# Mitwirken

Danke für das Interesse. Das Projekt ist jung; die Regeln sind bewusst kurz.

## Einstieg

```powershell
npm ci
npm start
```

Vor jedem Commit:

```powershell
npm run typecheck
npm test
npm run test:e2e
```

## Regeln für Code

1. **Sicherheit zuerst.** Jede neue Funktion, die der Oberfläche etwas erlaubt, bekommt einen Eintrag in
   `apps/desktop/src/main/api.ts` mit Geltungsbereich und Argumentprüfung. Kein zweiter IPC-Kanal.
   Das Content-Skript ruft `contextBridge` nicht auf.
2. **Keine Attrappen.** Was in der Oberfläche sichtbar ist, funktioniert. Zahlen sind gemessen oder gezählt.
3. **Logik in Pakete.** Alles, was ohne Electron prüfbar ist, gehört nach `packages/*` und bekommt Unit-Tests.
4. **TypeScript strict**, kein `any` ohne Begründung im Kommentar.
5. **Kein hartcodierter Produktname.** Namen kommen aus `packages/shared/src/branding.ts`, Texte aus den
   Übersetzungsdateien (Deutsch und Englisch, der Test `translations` prüft Vollständigkeit).
6. **Farben, Abstände, Schriften** nur über `packages/ui/src/tokens.css`.
7. **Neue Abhängigkeiten** nur mit Begründung im Pull Request: Wartungsstand, Lizenz, Grösse.
8. **Tests werden nicht abgeschaltet**, um einen Build grün zu bekommen. Ein übersprungener Test braucht einen Grund im Code.

## Verhalten gegenüber dem Web

Live-Tests laden jede Seite genau einmal pro Lauf. Keine Schleifen, kein Crawlen, keine Lasttests gegen fremde Server.

## Commits

Aussagekräftige Betreffzeile im Imperativ, im Text das Warum. Ein Thema pro Commit.

## Sicherheitslücken

Nicht öffentlich melden – siehe [SECURITY.md](SECURITY.md).

## Lizenz der Beiträge

Die Projektlizenz steht noch nicht fest (siehe [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). Bis dahin werden
externe Beiträge nur nach Absprache angenommen, damit eine spätere Lizenzwahl nicht blockiert wird.
