# YouTube-Modul: Patches

Erzeugt aus `packages/youtube-module/src/patches.ts` (Patch-Satz 1) mit `node scripts/gen-youtube-patches-doc.mjs` – nicht von Hand bearbeiten.

Jeder Patch ist im Kontrollzentrum (Abschnitt «YouTube-Modul») einzeln schaltbar. «Vorbeugend» heisst: verhindert, dass Werbung angefordert wird. «Notfall» heisst: greift erst, wenn Werbung schon im Player ist – das ist ausdrücklich keine vorbeugende Blockierung.

| ID | Patch | Art | Vorbeugend | Standard | Abhängig von | Teststatus |
| --- | --- | --- | --- | --- | --- | --- |
| `initial-player-response` | Werbeplätze aus den Startdaten entfernen | Filterregeln (Engine) | ja | an | – | auf YouTube gemessen und Regressionstest |
| `player-api-response` | Werbeplätze aus nachgeladenen Player-Daten entfernen | Filterregeln (Engine) | ja | an | `initial-player-response` | auf YouTube gemessen und Regressionstest |
| `shorts-feed` | Werbe-Shorts aus dem Shorts-Feed entfernen | Filterregeln (Engine) | ja | an | – | auf YouTube gemessen und Regressionstest |
| `ad-requests` | Werbeanfragen nicht absenden | Filterregeln (Engine) | ja | an | – | automatischer Regressionstest |
| `fallback-skip` | Notfall: durchgerutschte Werbung überspringen | Seitenskript (isolierte Welt) | nein | an | – | automatischer Regressionstest |
| `playback-watch` | Wiedergabe beobachten (Warnungen, Sperren, Hänger) | Beobachtung | nein | an | – | automatischer Regressionstest |

## `initial-player-response` – Werbeplätze aus den Startdaten entfernen

Die Seite liefert die Player-Konfiguration als «ytInitialPlayerResponse» mit. Die Einträge adPlacements, playerAds und adSlots werden entfernt, bevor der Player sie liest.

- **Betrifft:** Player configuration embedded in the watch page (ytInitialPlayerResponse)
- **Wann:** Top-level YouTube documents, at document start.
- **Geprüft mit YouTube-Webversionen:** 2.20261201.00.00 bis 2.20261208.00.00
- **Sicherheit:** Uses the "set-constant" scriptlet of the verified library; no access to browser internals.
- **Bekannte Nebenwirkungen:** None observed. Without ad placements the player shows no ad markers on the progress bar.
- **Zustandsprüfungen:** `initial-ad-keys-absent`

Regeln:

```
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(set-constant, ytInitialPlayerResponse.adPlacements, undefined)
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(set-constant, ytInitialPlayerResponse.playerAds, undefined)
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(set-constant, ytInitialPlayerResponse.adSlots, undefined)
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(set-constant, playerResponse.adPlacements, undefined)
```

## `player-api-response` – Werbeplätze aus nachgeladenen Player-Daten entfernen

Beim Wechsel zu einem anderen Video ohne Neuladen holt die Seite neue Player-Daten (/youtubei/v1/player, /get_watch, Playlists). Auch dort werden die Werbeeinträge entfernt.

- **Betrifft:** Player API responses (fetch / XMLHttpRequest)
- **Wann:** Top-level YouTube documents, at document start.
- **Geprüft mit YouTube-Webversionen:** 2.20261201.00.00 bis 2.20261208.00.00
- **Sicherheit:** Uses the "json-prune-…-response" scriptlets of the verified library; the page's own fetch and XMLHttpRequest are wrapped inside the page only.
- **Bekannte Nebenwirkungen:** A page can notice that fetch/XMLHttpRequest are wrapped. YouTube is known to look for this; the counter-measures against that detection come from the uBlock Origin quick-fix list.
- **Zustandsprüfungen:** `player-ad-keys-absent`

Regeln:

```
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(json-prune-fetch-response, adPlacements adSlots playerAds playerResponse.adPlacements playerResponse.adSlots playerResponse.playerAds [].playerResponse.adPlacements [].playerResponse.adSlots [].playerResponse.playerAds, , propsToMatch, /\/player(\?|$)|\/get_watch\?|playlist\?/)
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(json-prune-xhr-response, adPlacements adSlots playerAds playerResponse.adPlacements playerResponse.adSlots playerResponse.playerAds [].playerResponse.adPlacements [].playerResponse.adSlots [].playerResponse.playerAds, , propsToMatch, /\/player(?:\?.+)?$|\/get_watch\?|playlist\?/)
```

## `shorts-feed` – Werbe-Shorts aus dem Shorts-Feed entfernen

Im Shorts-Feed sind Werbeclips als normale Einträge mit einer Werbekennung enthalten. Diese Einträge werden aus der Antwort entfernt.

- **Betrifft:** Shorts sequence responses (reelWatchSequenceResponse)
- **Wann:** Top-level YouTube documents, at document start.
- **Geprüft mit YouTube-Webversionen:** 2.20261201.00.00 bis 2.20261208.00.00
- **Sicherheit:** Uses "json-prune" scriptlets of the verified library.
- **Bekannte Nebenwirkungen:** None observed.
- **Zustandsprüfungen:** keine

Regeln:

```
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(json-prune-fetch-response, reelWatchSequenceResponse.entries.[-].command.reelWatchEndpoint.adClientParams.isAd entries.[-].command.reelWatchEndpoint.adClientParams.isAd, , propsToMatch, url:/reel_watch_sequence\?/)
www.youtube.com,m.youtube.com,music.youtube.com,www.youtube-nocookie.com##+js(json-prune, entries.[-].command.reelWatchEndpoint.adClientParams.isAd)
```

## `ad-requests` – Werbeanfragen nicht absenden

Anfragen an die Werbe-Endpunkte von YouTube und Google sowie Videodaten-Anfragen, die nur Werbung verwendet (GET mit Ablaufdatum in ferner Zukunft), werden blockiert, bevor Daten fliessen.

- **Betrifft:** Network requests of the watch page
- **Wann:** All requests made by YouTube pages.
- **Geprüft mit YouTube-Webversionen:** 2.20261201.00.00 bis 2.20261208.00.00
- **Sicherheit:** Plain network rules evaluated in the browser process.
- **Bekannte Nebenwirkungen:** Ad statistics are not reported to YouTube. The watch history is unaffected (it uses other endpoints).
- **Zustandsprüfungen:** keine

Regeln:

```
||youtube.com/pagead/
||youtube.com/api/stats/ads?
||youtube.com/youtubei/v1/player/ad_break
||youtube.com/get_midroll_
||googleads.g.doubleclick.net^$domain=youtube.com|youtube-nocookie.com
/\.googlevideo\.com\/videoplayback\?expire=(?!1[789]\d{8}&)\d+&/$xhr,3p,method=get,domain=www.youtube.com|m.youtube.com|music.youtube.com
```

## `fallback-skip` – Notfall: durchgerutschte Werbung überspringen

Falls trotz allem ein Werbeclip im Player landet, wird er stummgeschaltet und übersprungen. Das ist keine vorbeugende Blockierung – die Werbung wurde dann bereits angefordert. Jeder solche Fall wird in der Diagnose gezählt.

- **Betrifft:** Player element (class "ad-showing"), skip button, video element position
- **Wann:** Only while the player marks an ad as showing; at most three attempts per ad clip.
- **Geprüft mit YouTube-Webversionen:** 2.20261201.00.00 bis 2.20261208.00.00
- **Sicherheit:** Runs in the isolated content script; clicks only the player's own skip button or moves the ad clip to its end. Playback rate and timers are never changed.
- **Bekannte Nebenwirkungen:** YouTube receives no "ad watched" signal for a skipped clip; nothing is reported that did not happen.
- **Zustandsprüfungen:** `no-ad-reached-player`

## `playback-watch` – Wiedergabe beobachten (Warnungen, Sperren, Hänger)

Erkennt Adblocker-Hinweise, Player-Fehler und Wiedergabe, die nicht in Gang kommt. Es wird nichts ausgeblendet – ein Hinweis, der erscheint, bleibt sichtbar und wird gemeldet, damit die Ursache behoben werden kann.

- **Betrifft:** Player state, enforcement dialog, error overlay
- **Wann:** Watch pages; costs one check per player state change.
- **Geprüft mit YouTube-Webversionen:** 2.20261201.00.00 bis 2.20261208.00.00
- **Sicherheit:** Read-only observation in the isolated content script.
- **Bekannte Nebenwirkungen:** None.
- **Zustandsprüfungen:** `no-enforcement-message`, `no-player-error`, `playback-started`
