"""Fills the performance section of docs/TEST_REPORT.md from the measured JSON files in docs/reports/.

Numbers are never typed by hand: run the benchmarks, then run this script.

    python scripts/update-test-report.py
"""
import io
import json
import os
import re

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
REPORTS = os.path.join(ROOT, 'docs', 'reports')
TARGET = os.path.join(ROOT, 'docs', 'TEST_REPORT.md')


def load(name):
    path = os.path.join(REPORTS, name)
    if not os.path.exists(path):
        return None
    with io.open(path, encoding='utf-8-sig') as handle:
        return json.load(handle)


def fmt(value):
    return f'{value:,}'.replace(',', "'") if isinstance(value, int) else str(value)


lines = []

engine = load('bench-engine.json')
if engine:
    lines += [
        '### 5.1 Filterengine (`npm run bench`)',
        '',
        'Echte Listen der Stufe «Standard», gemessen in Node.js ' + engine['node'] + ' ausserhalb des Browsers.',
        '',
        '| Messgrösse | Wert |',
        '| --- | --- |',
        f"| Netzwerkregeln / kosmetische Regeln | {fmt(engine['network_filters'])} / {fmt(engine['cosmetic_filters'])} |",
        f"| Alle Listen parsen und drei Engines serialisieren (im Hilfsprozess) | {fmt(engine['compile_all_engines_ms'])} ms |",
        f"| Serialisierte Engines laden (Werbung / Tracker-Klassifizierung / Sicherheit) | {engine['deserialize_content_ms_median']} / {engine['deserialize_tracker_ms_median']} / {engine['deserialize_security_ms_median']} ms (Median aus 5) |",
        f"| Grösse auf der Festplatte | {round(engine['serialized_bytes']['content'] / 1048576, 1)} / {round(engine['serialized_bytes']['tracker'] / 1048576, 1)} / {round(engine['serialized_bytes']['security'] / 1048576, 1)} MB |",
        f"| Prüfung einer Anfrage (Werbe-Engine) | {engine['match_microseconds_per_request']} µs, entspricht {fmt(engine['match_requests_per_second'])} Anfragen pro Sekunde |",
        f"| Prüfung einer Anfrage (Sicherheits-Engine) | {engine['security_match_microseconds_per_request']} µs |",
        f"| Kosmetische Regeln für eine Seite nachschlagen | {engine['cosmetic_lookup_microseconds_per_page']} µs |",
        '',
        f"Die Stichprobe umfasst 30 typische Adressen ({fmt(engine['match_requests'])} Durchläufe); {round(engine['blocked_share_of_sample'] * 100)} % davon werden blockiert.",
        'Im laufenden Browser zeigt der Taskmanager den tatsächlichen Mittelwert pro Anfrage an.',
        '',
    ]

ours = load('bench-compare-opennull-part.json')
edge = load('bench-compare-edge-part.json')
if ours and edge and ours.get('browser') and edge.get('edge'):
    o, e = ours['browser'], edge['edge']
    lines += [
        '### 5.2 Vergleich mit Microsoft Edge (`scripts/bench-compare.ps1`)',
        '',
        f"OpenNull {o['version']} (gepackte Version) gegen Microsoft Edge {e['version']}. Beide mit frischem, temporärem Profil, ohne Erweiterungen,",
        'auf demselben Rechner nacheinander gemessen.',
        '',
        '| Messgrösse | OpenNull | Edge |',
        '| --- | --- | --- |',
        f"| Start bis Hauptfenster, Median aus {len(o['startupMsRuns'])} Warmstarts | {o['startupMsMedian']} ms | {e['startupMsMedian']} ms |",
        f"| Einzelwerte | {', '.join(str(x) for x in o['startupMsRuns'])} | {', '.join(str(x) for x in e['startupMsRuns'])} |",
    ]
    for mo, me in zip(o['memory'], e['memory']):
        lines.append(f"| Privater Speicher mit {mo['tabs']} Tab{'s' if mo['tabs'] > 1 else ''} (Prozesse) | {fmt(mo['privateMB'])} MB ({mo['processes']}) | {fmt(me['privateMB'])} MB ({me['processes']}) |")
    lines += [
        '',
        'Methode: Startzeit = Zeit vom Erzeugen des Prozesses bis das Hauptfenster existiert. Speicher = Summe der privaten Bytes aller',
        'Prozesse der Instanz, 30 Sekunden nach dem Start mit N identischen Wikipedia-Artikeln.',
        '',
        '**Einordnung.** ' + (
            f"Edge startet schneller ({e['startupMsMedian']} gegen {o['startupMsMedian']} ms). " if e['startupMsMedian'] < o['startupMsMedian']
            else f"OpenNull startet schneller ({o['startupMsMedian']} gegen {e['startupMsMedian']} ms). ")
        + 'OpenNull lädt beim Start drei Filter-Engines in den Hauptprozess (zusammen rund 30 MB auf der Festplatte).',
        f"Zuwachs pro zusätzlichem Tab zwischen 1 und 20 Tabs: OpenNull {round((o['memory'][-1]['privateMB'] - o['memory'][0]['privateMB']) / 19)} MB, Edge {round((e['memory'][-1]['privateMB'] - e['memory'][0]['privateMB']) / 19)} MB.",
        'Wikipedia enthält keine Werbung; der Vergleich misst also die Browser selbst, nicht die Ersparnis durch Werbeblockierung.',
        'Edge lief dabei mit seinen Standardfunktionen (Seitenleiste, Dienste), OpenNull mit Schutzstufe «Standard».',
        'Jede Konfiguration wurde einmal gemessen; Streuung zwischen Läufen ist nicht erfasst.',
        '',
    ]

browser = {}
for name in os.listdir(REPORTS):
    if name.startswith('bench-browser') and name.endswith('.json'):
        data = load(name)
        if data:
            browser.update(data)

if browser.get('pageLoad'):
    lines += [
        '### 5.3 Ladezeiten mit und ohne Schutz (`npm run bench:browser`)',
        '',
        'Navigation-Timing `loadEventEnd`, Cache vor jedem Laden geleert, je 3 Ladevorgänge pro Modus in wechselnder Reihenfolge, Median.',
        'Profil ohne Cookies, die Seiten zeigen also ihren Einwilligungsdialog.',
        '',
        '| Seite | mit Schutz | ohne Schutz | übertragen mit / ohne | blockierte Anfragen |',
        '| --- | --- | --- | --- | --- |',
    ]
    for row in browser['pageLoad']['rows']:
        host = re.sub(r'^https?://(www\.)?', '', row['url']).split('/')[0]
        lines.append(f"| {host} | {fmt(row['loadMsProtectedMedian'])} ms | {fmt(row['loadMsUnprotectedMedian'])} ms | {fmt(row['transferKbProtectedMedian'])} / {fmt(row['transferKbUnprotectedMedian'])} KB | {row['requestsBlocked']} |")
    lines += [
        '',
        'Die Werte schwanken mit dem Netz; bei drei Ladevorgängen sind Unterschiede von wenigen hundert Millisekunden nicht belastbar.',
        '**In dieser Messung ist kein Geschwindigkeitsgewinn durch die Werbeblockierung nachweisbar.** Ohne erteilte Einwilligung laden die Seiten kaum Werbung nach, die blockiert werden könnte.',
        'Ein Ladezeit-Vergleich mit Edge wurde nicht durchgeführt.',
        '',
    ]

if browser.get('video'):
    video = browser['video']
    lines += ['### 5.4 CPU-Auslastung bei Videowiedergabe', '']
    if 'error' in video:
        lines += [f"Nicht gemessen: {video['error']}.", '']
    else:
        lines += [
            f"YouTube-Video in {video['resolution']}, 30 Sekunden Wiedergabe, Summe aller Browser-Prozesse (100 % = ein logischer Prozessor, {video['logicalCores']} vorhanden):",
            f"Mittel **{video['cpuPercentMean']} %**, Maximum {video['cpuPercentMax']} %, verworfene Bilder {video['droppedFrames']} von {video['totalFrames']}, Speicher {fmt(video['memoryMb'])} MB.",
            '',
            'Der hohe Anteil verworfener Bilder ist nicht untersucht (möglicherweise war das Fenster während der Messung verdeckt); siehe Roadmap.',
            'Ein Vergleich mit Edge unter identischen Bedingungen wurde hier nicht durchgeführt (dort läuft vor dem Video Werbung).',
            '',
        ]

if browser.get('soak'):
    soak = browser['soak']
    lines += [
        '### 5.5 Stabilität bei wiederholter Nutzung',
        '',
        f"{soak['cycles']} Zyklen «Tab öffnen, lokale Seite laden, Tab schliessen» in {soak['seconds']} Sekunden; Speicher jeweils nach 3 Sekunden Pause gelesen.",
        '',
        '| Zyklus | Hauptprozess (RSS) | alle Prozesse (Working Set) | Prozesse |',
        '| --- | --- | --- | --- |',
    ]
    for point in soak['checkpoints']:
        lines.append(f"| {point['cycle']} | {point['mainRssMb']} MB | {fmt(point['totalMb'])} MB | {point['processes']} |")
    lines += [
        '',
        f"Ladefehler: {soak['loadFailures']}. Offene Tabs vorher/nachher: {soak.get('tabsBefore', '?')}/{soak['tabsLeftOpen']}. Zuwachs im Hauptprozess: {soak['mainProcessGrowthMb']} MB,",
        f"insgesamt: {soak['totalGrowthMb']} MB. Das ist ein Kurztest über rund eine Minute; ein Dauertest über Stunden mit echten Webseiten steht aus.",
        '',
    ]

lines += [
    '### 5.6 Nicht gemessen',
    '',
    '- Ladezeiten und CPU-Auslastung im Vergleich mit einem anderen Browser.',
    '- Stabilität bei mehrstündiger Nutzung.',
    '- Verhalten auf langsamer Hardware (der Messrechner ist überdurchschnittlich schnell).',
]

with io.open(TARGET, encoding='utf-8') as handle:
    text = handle.read()
block = '<!-- BENCH -->\n' + '\n'.join(lines) + '\n<!-- /BENCH -->'
if '<!-- /BENCH -->' in text:
    text = re.sub(r'<!-- BENCH -->.*?<!-- /BENCH -->', lambda _: block, text, flags=re.S)
else:
    text = text.replace('<!-- BENCH -->', block)
with io.open(TARGET, 'w', encoding='utf-8', newline='\n') as handle:
    handle.write(text)
print('performance section updated:', len(lines), 'lines')
