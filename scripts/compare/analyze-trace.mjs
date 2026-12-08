// Condenses one or more request traces (scripts/compare/yt-trace.mjs) into the network analysis:
// which advertising requests each configuration produced, who started them, what stopped them,
// and how the first video-data requests were spaced in time.
//   node scripts/compare/analyze-trace.mjs trace1.json [trace2.json ...] --out docs/reports/youtube-network-analysis.json
import { readFileSync, writeFileSync } from 'node:fs';
import { statistics } from './stats.mjs';

const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--out');
const outIndex = process.argv.indexOf('--out');
const out = outIndex === -1 ? null : process.argv[outIndex + 1];

/** First frames of a stack that belong to the page's own scripts (scriptlet wrappers are "(inline/injected)"). */
const pageFrames = (initiator, n = 2) => (initiator?.frames ?? []).filter((f) => !f.includes('(inline/injected)') && !f.startsWith('--')).slice(0, n).map((f) => f.replace(/:\d+:\d+$/, '')).join(' < ') || initiator?.type || 'unknown';
const wrapperDepth = (initiator) => initiator?.injectedFrames ?? (initiator?.frames ?? []).filter((f) => f.includes('(inline/injected)')).length;
const count = (map, key, by = 1) => {
  map[key] = (map[key] ?? 0) + by;
};

const result = { sources: [], variants: {} };
for (const file of files) {
  const trace = JSON.parse(readFileSync(file, 'utf8'));
  result.sources.push({ file: file.replace(/^.*[\\/]/, ''), date: trace.date, videos: trace.videos, runs: trace.runs });
  for (const [id, variant] of Object.entries(trace.variants)) {
    const key = result.variants[id] ? `${id} (${trace.date.slice(11, 16)})` : id;
    const views = variant.views ?? [];
    const a = {
      browser: variant.version ?? variant.browser, traceStarted: trace.date, views: views.length, error: variant.error ?? null,
      effectiveStartMs: statistics(views.map((v) => v.effectiveStartMs)),
      // Same split as classifyNetwork (yt-common.mjs): marked stream data = advertising media; GETs with an expiry
      // centuries ahead (or the marker) that delivered nothing = probe requests of the web app.
      adMedia: { requests: 0, blocked: 0, withData: 0, bytes: 0, byInitiator: {}, byOutcome: {} },
      probes: { requests: 0, farExpiry: 0, marked: 0, blocked: 0, byInitiator: {}, byOutcome: {}, durParam: {}, itags: {} },
      adCalls: { total: 0, byPathAndOutcome: {}, byInitiator: {} },
      playerAdData: {}, blockedByRule: {}, contentRequests: { total: 0, blocked: 0 }, scriptletWrapperDepth: {},
      firstVideoRequests: { rn1Start: [], rn1Bytes: [], rn2Start: [], gapRn1ToRn2: [] }, ump: { firstResponseParts: {}, controlFields: {} },
    };
    for (const v of views) {
      count(a.playerAdData, JSON.stringify(v.player?.player ? { adPlacements: v.player.player.adPlacements, playerAds: v.player.player.playerAds, adSlots: v.player.player.adSlots } : null));
      for (const [rule, n] of Object.entries(v.rules ?? {})) count(a.blockedByRule, rule, n);
      for (const r of v.video ?? []) {
        if (r.initiator) count(a.scriptletWrapperDepth, String(wrapperDepth(r.initiator)));
        const marked = r.params?.ctier !== undefined;
        const far = String(r.expire).startsWith('far') || String(r.expire).startsWith('past');
        const blocked = String(r.outcome).startsWith('blocked');
        if (r.method === 'GET' && (far || marked) && !(r.bytes > 0)) {
          a.probes.requests++;
          if (far) a.probes.farExpiry++;
          if (marked) a.probes.marked++;
          if (blocked) a.probes.blocked++;
          count(a.probes.byInitiator, pageFrames(r.initiator));
          count(a.probes.byOutcome, String(r.outcome));
          if (r.params?.dur) count(a.probes.durParam, r.params.dur);
          if (r.params?.itag) count(a.probes.itags, r.params.itag);
          continue;
        }
        if (!marked) {
          a.contentRequests.total++;
          if (blocked) a.contentRequests.blocked++;
          continue;
        }
        a.adMedia.requests++;
        if (blocked) a.adMedia.blocked++;
        if (r.bytes > 0) a.adMedia.withData++;
        a.adMedia.bytes += r.bytes || 0;
        count(a.adMedia.byInitiator, pageFrames(r.initiator));
        count(a.adMedia.byOutcome, String(r.outcome));
      }
      const posts = (v.video ?? []).filter((r) => r.method === 'POST');
      const rn1 = posts.find((r) => r.params?.rn === '1');
      const rn2 = posts.find((r) => r.params?.rn === '2');
      if (rn1) {
        a.firstVideoRequests.rn1Start.push(rn1.atMs);
        a.firstVideoRequests.rn1Bytes.push(rn1.bytes);
        if (rn1.ump?.parts) count(a.ump.firstResponseParts, rn1.ump.parts.map((p) => p.name).join(','));
        for (const c of rn1.ump?.control ?? []) count(a.ump.controlFields, `${c.name} ${JSON.stringify(c.fields)}`);
      }
      if (rn2) a.firstVideoRequests.rn2Start.push(rn2.atMs);
      if (rn1 && rn2) a.firstVideoRequests.gapRn1ToRn2.push(rn2.atMs - rn1.atMs);
      for (const c of v.adCalls ?? []) {
        a.adCalls.total++;
        count(a.adCalls.byPathAndOutcome, `${c.path} -> ${c.outcome}`);
        count(a.adCalls.byInitiator, pageFrames(c.initiator));
      }
    }
    a.adMedia.kB = Math.round(a.adMedia.bytes / 1024);
    delete a.adMedia.bytes;
    for (const k of Object.keys(a.firstVideoRequests)) a.firstVideoRequests[k] = statistics(a.firstVideoRequests[k]);
    result.variants[key] = a;
  }
}
const text = JSON.stringify(result, null, 1);
if (out) writeFileSync(out, text);
for (const [id, a] of Object.entries(result.variants)) {
  console.log(`\n## ${id}  (${a.browser}, ${a.views} views${a.error ? ', ERROR ' + a.error : ''})`);
  console.log(`  start median ${a.effectiveStartMs.median} ms (n=${a.effectiveStartMs.n}, failures ${a.effectiveStartMs.failures})`);
  console.log(`  ad media (marked stream data): ${a.adMedia.requests} requests, ${a.adMedia.blocked} blocked, ${a.adMedia.withData} with data, ${a.adMedia.kB} kB; initiators ${JSON.stringify(a.adMedia.byInitiator)}`);
  console.log(`  probe GETs: ${a.probes.requests} (far expiry ${a.probes.farExpiry}, marked ${a.probes.marked}), blocked ${a.probes.blocked}; outcomes ${JSON.stringify(a.probes.byOutcome)}; initiators ${JSON.stringify(a.probes.byInitiator)}`);
  console.log(`  ad calls: ${JSON.stringify(a.adCalls.byPathAndOutcome)}`);
  console.log(`  player ad data: ${JSON.stringify(a.playerAdData)}`);
  console.log(`  content requests ${a.contentRequests.total}, blocked ${a.contentRequests.blocked}; scriptlet wrappers around requests: ${JSON.stringify(a.scriptletWrapperDepth)}`);
  console.log(`  first video request rn=1 at ${a.firstVideoRequests.rn1Start.median} ms (${a.firstVideoRequests.rn1Bytes.median} bytes), rn=2 at ${a.firstVideoRequests.rn2Start.median} ms, gap ${a.firstVideoRequests.gapRn1ToRn2.median} ms (min ${a.firstVideoRequests.gapRn1ToRn2.min}, max ${a.firstVideoRequests.gapRn1ToRn2.max})`);
  if (Object.keys(a.ump.firstResponseParts).length) console.log(`  first response parts: ${JSON.stringify(a.ump.firstResponseParts)}\n  control: ${JSON.stringify(a.ump.controlFields).slice(0, 600)}`);
  if (Object.keys(a.blockedByRule).length) console.log(`  rules: ${JSON.stringify(a.blockedByRule, null, 1).slice(0, 1500)}`);
}
