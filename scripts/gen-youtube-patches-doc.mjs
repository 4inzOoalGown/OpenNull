// Writes docs/YOUTUBE_PATCHES.md from the patch registry (packages/youtube-module/src/patches.ts),
// so the documentation cannot drift from the code.   node scripts/gen-youtube-patches-doc.mjs [--check]
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'ytdoc-'));
try {
  const outfile = join(work, 'patches.mjs');
  await build({ entryPoints: [join(root, 'packages', 'youtube-module', 'src', 'patches.ts')], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'warning' });
  const { YOUTUBE_PATCHES, YOUTUBE_MODULE_VERSION } = await import(pathToFileURL(outfile).href);
  const kind = { rules: 'Filterregeln (Engine)', 'content-script': 'Seitenskript (isolierte Welt)', diagnostic: 'Beobachtung' };
  const test = { 'regression-tested': 'automatischer Regressionstest', 'live-tested': 'auf YouTube gemessen und Regressionstest', untested: 'ungetestet' };
  const lines = [
    '# YouTube-Modul: Patches',
    '',
    `Erzeugt aus \`packages/youtube-module/src/patches.ts\` (Patch-Satz ${YOUTUBE_MODULE_VERSION}) mit \`node scripts/gen-youtube-patches-doc.mjs\` – nicht von Hand bearbeiten.`,
    '',
    'Jeder Patch ist im Kontrollzentrum (Abschnitt «YouTube-Modul») einzeln schaltbar. «Vorbeugend» heisst: verhindert, dass Werbung angefordert wird. «Notfall» heisst: greift erst, wenn Werbung schon im Player ist – das ist ausdrücklich keine vorbeugende Blockierung.',
    '',
    '| ID | Patch | Art | Vorbeugend | Standard | Abhängig von | Teststatus |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...YOUTUBE_PATCHES.map((p) => `| \`${p.id}\` | ${p.title.de} | ${kind[p.kind]} | ${p.preventive ? 'ja' : 'nein'} | ${p.defaultEnabled ? 'an' : 'aus'} | ${p.dependsOn.map((d) => `\`${d}\``).join(', ') || '–'} | ${test[p.testStatus]} |`),
    '',
  ];
  for (const p of YOUTUBE_PATCHES) {
    lines.push(`## \`${p.id}\` – ${p.title.de}`, '', p.description.de, '', `- **Betrifft:** ${p.affects}`, `- **Wann:** ${p.conditions}`, `- **Geprüft mit YouTube-Webversionen:** ${p.clientVersions.verifiedFrom} bis ${p.clientVersions.verifiedTo}${p.clientVersions.max ? ` (nicht über ${p.clientVersions.max} hinaus)` : ''}`, `- **Sicherheit:** ${p.security}`, `- **Bekannte Nebenwirkungen:** ${p.sideEffects}`, `- **Zustandsprüfungen:** ${p.healthChecks.map((c) => `\`${c}\``).join(', ') || 'keine'}`);
    if (p.rules.length) lines.push('', 'Regeln:', '', '```', ...p.rules, '```');
    lines.push('');
  }
  const text = lines.join('\n');
  const target = join(root, 'docs', 'YOUTUBE_PATCHES.md');
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== text) {
      console.error('docs/YOUTUBE_PATCHES.md is out of date – run node scripts/gen-youtube-patches-doc.mjs');
      process.exitCode = 1;
    } else console.log('docs/YOUTUBE_PATCHES.md is up to date');
  } else {
    writeFileSync(target, text);
    console.log(`written ${target}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
