// Micro-benchmark of the filter engine with the real, currently cached filter lists.
//   node scripts/bench-engine.mjs [path-to-filters-dir]
// Without an argument the lists of the live-test profile are used.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FiltersEngine, Request } from '@ghostery/adblocker';

const dir = process.argv[2] ?? join(tmpdir(), 'browser-live-profile', 'filters');
if (!existsSync(join(dir, 'engine-content.bin'))) {
  console.error(`no compiled engine in ${dir} – run "npm run test:live" once or pass a profile's filters directory`);
  process.exit(1);
}
const time = (fn) => { const t = performance.now(); const r = fn(); return [r, performance.now() - t]; };

const results = {};
const bytes = {};
const engines = {};
for (const kind of ['content', 'tracker', 'security']) {
  const data = readFileSync(join(dir, `engine-${kind}.bin`));
  bytes[kind] = data.length;
  const runs = [];
  for (let i = 0; i < 5; i++) { const [engine, ms] = time(() => FiltersEngine.deserialize(data)); engines[kind] = engine; runs.push(ms); }
  runs.sort((a, b) => a - b);
  results[`deserialize_${kind}_ms_median`] = +runs[2].toFixed(1);
}
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
results.compile_all_engines_ms = meta.engine.compileMs;
results.network_filters = meta.engine.networkFilters;
results.cosmetic_filters = meta.engine.cosmeticFilters;
results.serialized_bytes = bytes;

// Representative request mix: first-party content, CDNs, well-known ad and tracking endpoints.
const page = 'https://www.example-news.com/politics/article-123.html';
const urls = [
  ['https://www.example-news.com/assets/app.3f9a.js', 'script'], ['https://www.example-news.com/assets/main.css', 'stylesheet'],
  ['https://www.example-news.com/images/hero-1200.jpg', 'image'], ['https://cdn.jsdelivr.net/npm/react@18/umd/react.production.min.js', 'script'],
  ['https://fonts.gstatic.com/s/roboto/v30/KFOmCnqEu92Fr1Mu4mxK.woff2', 'font'], ['https://www.example-news.com/api/comments?article=123', 'xhr'],
  ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script'], ['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'script'],
  ['https://www.google-analytics.com/analytics.js', 'script'], ['https://www.googletagmanager.com/gtm.js?id=GTM-ABC123', 'script'],
  ['https://connect.facebook.net/en_US/fbevents.js', 'script'], ['https://static.criteo.net/js/ld/publishertag.js', 'script'],
  ['https://c.amazon-adsystem.com/aax2/apstag.js', 'script'], ['https://cdn.taboola.com/libtrc/example/loader.js', 'script'],
  ['https://widgets.outbrain.com/outbrain.js', 'script'], ['https://sb.scorecardresearch.com/beacon.js', 'script'],
  ['https://images.example-cdn.net/photos/2026/12/photo-9981.webp', 'image'], ['https://video.example-cdn.net/hls/segment-00042.ts', 'media'],
  ['https://api.example-news.com/v2/recommendations?limit=10', 'xhr'], ['https://ib.adnxs.com/ut/v3/prebid', 'xhr'],
  ['https://bat.bing.com/bat.js', 'script'], ['https://static.hotjar.com/c/hotjar-123456.js', 'script'],
  ['https://www.example-news.com/fonts/inter-var.woff2', 'font'], ['https://platform.twitter.com/widgets.js', 'script'],
  ['https://tpc.googlesyndication.com/simgad/1234567890', 'image'], ['https://www.example-news.com/static/chunks/framework-8a7b.js', 'script'],
  ['https://secure.adnxs.com/px?id=123&t=2', 'image'], ['https://example-shop.org/product/blue-widget?ref=news', 'sub_frame'],
  ['https://player.vimeo.com/video/123456', 'sub_frame'], ['https://stats.wp.com/e-202649.js', 'script'],
];
const requests = urls.map(([url, type]) => ({ url, type }));
const run = (engine, n) => {
  let blocked = 0;
  for (let i = 0; i < n; i++) {
    const r = requests[i % requests.length];
    if (engine.match(Request.fromRawDetails({ url: r.url, type: r.type, sourceUrl: page })).match) blocked++;
  }
  return blocked;
};
run(engines.content, 20_000); // warm-up (JIT + engine-internal caches)
const N = 300_000;
const [blocked, ms] = time(() => run(engines.content, N));
results.match_requests = N;
results.match_microseconds_per_request = +((ms * 1000) / N).toFixed(2);
results.match_requests_per_second = Math.round(N / (ms / 1000));
results.blocked_share_of_sample = +(blocked / N).toFixed(3);
const [, secMs] = time(() => run(engines.security, N));
results.security_match_microseconds_per_request = +((secMs * 1000) / N).toFixed(2);
const [cos, cosMs] = time(() => { let c = 0; for (let i = 0; i < 2000; i++) c += engines.content.getCosmeticsFilters({ url: `https://site${i}.example-news.com/`, hostname: `site${i}.example-news.com`, domain: 'example-news.com', getBaseRules: true, getInjectionRules: true, getRulesFromHostname: true, getRulesFromDOM: false }).styles.length; return c; });
results.cosmetic_lookup_microseconds_per_page = +((cosMs * 1000) / 2000).toFixed(1);
results.generic_stylesheet_chars = Math.round(cos / 2000);
results.node = process.version;
console.log(JSON.stringify(results, null, 2));
