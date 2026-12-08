// What do the shipped filter lists contain for YouTube, and how much of it does the engine understand?
//
//   node scripts/analyze-youtube-rules.mjs [--out docs/reports/youtube-rules.json]
//
// Input: the filter baseline (apps/desktop/baseline, built by `npm run baseline`) and the pinned
// scriptlet library. Nothing is downloaded and no browser is started – the result is reproducible.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FiltersEngine, Request, parseFilters } from '@ghostery/adblocker';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = join(root, 'apps', 'desktop', 'baseline');
const outIndex = process.argv.indexOf('--out');
const out = outIndex === -1 ? join(root, 'docs', 'reports', 'youtube-rules.json') : process.argv[outIndex + 1];
const manifest = JSON.parse(readFileSync(join(baseline, 'manifest.json'), 'utf8'));
const library = readFileSync(join(root, 'apps', 'desktop', 'assets', 'scriptlets', 'resources.json'), 'utf8');
const libraryNames = new Set();
const trusted = new Set();
for (const s of JSON.parse(library).scriptlets) {
  for (const n of [s.name, ...s.aliases]) {
    libraryNames.add(n.replace(/\.js$/, ''));
    if (s.requiresTrust) trusted.add(n.replace(/\.js$/, ''));
  }
}

// Same configuration as packages/adblock-engine/src/ghostery.ts.
const config = { enableHtmlFiltering: false, loadPreprocessors: true, loadExtendedSelectors: true, enableMutationObserver: true, guessRequestTypeFromUrl: false };
const ENV = new Map([['ext_ghostery', true], ['ext_ublock', false], ['ext_abp', false], ['ext_ubol', false], ['adguard', false], ['env_chromium', true], ['env_firefox', false], ['env_edge', false], ['env_safari', false], ['env_mobile', false], ['env_mv3', false], ['cap_html_filtering', false], ['cap_user_stylesheet', true], ['false', false]]);
const YT = /(^|[^a-z0-9-])(youtube\.com|youtube-nocookie\.com|youtubekids\.com|ytimg\.com|googlevideo\.com|youtubei)/i;

const report = { baselineDate: new Date(manifest.createdAt).toISOString(), scriptletLibrary: JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'assets', 'scriptlets', 'SOURCE.json'), 'utf8')).scriptlets, lists: {}, unsupportedYouTubeRules: [], conditionalBlocks: [] };
const all = { networkFilters: [], cosmeticFilters: [], preprocessors: [] };
const enabled = new Set(manifest.enabledLists);

for (const list of manifest.lists) {
  if (!enabled.has(list.id)) continue;
  const text = gunzipSync(readFileSync(join(baseline, 'lists', `${list.id}.txt.gz`))).toString('utf8');
  const lines = text.split(/\r?\n/);
  const youtubeLines = lines.filter((l) => l && !l.startsWith('!') && YT.test(l));
  const parsed = parseFilters(text, config);
  for (const f of parsed.networkFilters) all.networkFilters.push(f);
  for (const f of parsed.cosmeticFilters) all.cosmeticFilters.push(f);
  for (const p of parsed.preprocessors) all.preprocessors.push(p);
  const unsupported = parsed.notSupportedFilters.filter((f) => YT.test(f.filter));
  for (const f of unsupported) report.unsupportedYouTubeRules.push({ list: list.id, rule: f.filter.slice(0, 400), kind: f.filterType === 1 ? 'network' : f.filterType === 2 ? 'cosmetic' : 'other' });
  // Rules inside "!#if" blocks: which environment they are written for.
  let condition = null;
  for (const line of lines) {
    if (line.startsWith('!#if ')) condition = line.slice(5).trim();
    else if (line.startsWith('!#endif')) condition = null;
    else if (condition && line && !line.startsWith('!') && YT.test(line)) report.conditionalBlocks.push({ list: list.id, condition, rule: line.slice(0, 200) });
  }
  if (youtubeLines.length || unsupported.length) report.lists[list.id] = { version: list.version, rulesMentioningYouTube: youtubeLines.length, unsupported: unsupported.length };
}

const engine = new FiltersEngine({ ...all, config });
engine.updateEnv(ENV);
engine.updateResources(library, String(library.length));

// What a watch page gets at document start.
const cosmetics = (host) => engine.getCosmeticsFilters({ url: `https://${host}/watch?v=x`, hostname: host, domain: host.split('.').slice(-2).join('.'), getBaseRules: false, getInjectionRules: true, getExtendedRules: true, getRulesFromDOM: false, getRulesFromHostname: true });
const scriptletRules = all.cosmeticFilters.filter((f) => f.isScriptInject()).map((f) => ({ text: f.toString(), parsed: f.parseScript() }));
report.pages = {};
for (const host of ['www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com']) {
  const c = cosmetics(host);
  report.pages[host] = { scriptletsInjected: c.scripts.length, scriptBytes: c.scripts.reduce((a, s) => a + s.length, 0), hidingRulesBytes: c.styles.length, proceduralRules: c.extended.length };
}
const ytScriptlets = scriptletRules.filter((r) => /(^|,|\.)(www\.)?youtube\.com/.test(r.text.split('##')[0]) || /^youtube\.com|^www\.youtube\.com|,www\.youtube\.com|,youtube\.com/.test(r.text));
report.youtubeScriptletRules = ytScriptlets.map((r) => {
  const name = (r.parsed?.name ?? '').replace(/\.js$/, '');
  return { rule: r.text.slice(0, 300), scriptlet: name, inLibrary: libraryNames.has(name), requiresTrust: trusted.has(name) };
});
report.youtubeScriptletSummary = {
  rules: report.youtubeScriptletRules.length,
  distinctScriptlets: [...new Set(report.youtubeScriptletRules.map((r) => r.scriptlet))].sort(),
  missingInLibrary: [...new Set(report.youtubeScriptletRules.filter((r) => !r.inLibrary).map((r) => r.scriptlet))],
};

// Network decisions for the request kinds that carry or announce advertising on a watch page.
const PAGE = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const probes = [
  ['ad statistics ping', 'https://www.youtube.com/api/stats/ads?ver=2&ns=1', 'xhr'],
  ['ad playback ping', 'https://www.youtube.com/pagead/adview?ai=x', 'image'],
  ['ad interaction ping', 'https://www.youtube.com/pagead/interaction/?ai=x', 'xhr'],
  ['paid content ping', 'https://www.youtube.com/pagead/paralleladview?ai=x', 'image'],
  ['viewthrough conversion', 'https://www.youtube.com/pagead/viewthroughconversion/123/', 'image'],
  ['ptracking', 'https://www.youtube.com/ptracking?ei=x', 'xhr'],
  ['DoubleClick id', 'https://googleads.g.doubleclick.net/pagead/id', 'xhr'],
  ['DoubleClick ad request', 'https://ad.doubleclick.net/ddm/trackimp/x', 'image'],
  ['Google ad services', 'https://www.googleadservices.com/pagead/conversion/1/', 'image'],
  ['IMA SDK', 'https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'script'],
  ['ad break request', 'https://www.youtube.com/youtubei/v1/player/ad_break?prettyPrint=false', 'xhr'],
  ['mid-roll info (legacy)', 'https://www.youtube.com/get_midroll_info?ei=x', 'xhr'],
  ['ad video stream (marked by parameters)', 'https://rr3---sn-4g5e6nzz.googlevideo.com/videoplayback?expire=1&ctier=L&oad=1&source=youtube', 'media'],
  ['content video stream', 'https://rr3---sn-4g5e6nzz.googlevideo.com/videoplayback?expire=1&source=youtube&itag=248', 'media'],
  ['player data (must load)', 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false', 'xhr'],
  ['next data (must load)', 'https://www.youtube.com/youtubei/v1/next?prettyPrint=false', 'xhr'],
  ['player script (must load)', 'https://www.youtube.com/s/player/abcdef12/player_ias.vflset/de_DE/base.js', 'script'],
  ['thumbnail (must load)', 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', 'image'],
  ['watch-time statistics (must load for history)', 'https://www.youtube.com/api/stats/watchtime?ns=yt', 'xhr'],
  ['QoE statistics', 'https://www.youtube.com/api/stats/qoe?fmt=248', 'xhr'],
  ['generate_204 connectivity check', 'https://www.youtube.com/generate_204', 'image'],
];
report.networkProbes = probes.map(([what, url, type]) => {
  const r = engine.match(Request.fromRawDetails({ url, type, sourceUrl: PAGE }));
  return { what, url, type, decision: r.redirect ? 'redirect to neutral resource' : r.match ? 'block' : r.exception ? 'allowed by exception' : 'allow', rule: (r.filter ?? r.exception)?.toString() ?? null };
});

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`lists with YouTube rules: ${Object.entries(report.lists).map(([id, l]) => `${id} ${l.rulesMentioningYouTube} (${l.unsupported} unsupported)`).join(', ')}`);
console.log(`scriptlet rules for youtube.com: ${report.youtubeScriptletSummary.rules}; scriptlets: ${report.youtubeScriptletSummary.distinctScriptlets.join(', ')}`);
console.log(`missing in library: ${report.youtubeScriptletSummary.missingInLibrary.join(', ') || 'none'}`);
console.log(`www.youtube.com at document start: ${JSON.stringify(report.pages['www.youtube.com'])}`);
console.log(`unsupported rules mentioning YouTube: ${report.unsupportedYouTubeRules.length}`);
for (const u of report.unsupportedYouTubeRules) console.log(`  [${u.list}] ${u.rule.slice(0, 160)}`);
console.log('network probes:');
for (const p of report.networkProbes) console.log(`  ${p.decision.padEnd(28)} ${p.what}${p.rule ? `   <= ${p.rule.slice(0, 80)}` : ''}`);
console.log(`written: ${out}`);
