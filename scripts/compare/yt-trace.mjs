// Request trace for YouTube watch pages: every video-data request and every advertising call with
// who started it (script stack, Chromium only), when (ms after the navigation started), what was
// requested (format, duration of the media, expiry) and – in OpenNull – which filter rule stopped it.
//
//   node scripts/compare/yt-trace.mjs --variants opennull,opennull-nomodule,brave,edge,firefox --runs 2 --out docs/reports/youtube-network-analysis.json
//
// Privacy: URLs are reduced to a fixed list of harmless parameters before anything is written.
// The client IP, signatures, tokens and session identifiers that video URLs carry are never stored.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCatalog, consentDialogOpen, keepDisplayAwake, launch, machineInfo, settleConsent, sleep } from './lib.mjs';
import { SAMPLER, classifyNetwork, openVideo, read, readPhases } from './yt-common.mjs';
import { describeUmp } from './ump.mjs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
};
const VARIANTS = {
  opennull: { browser: 'opennull', settings: { advanced: { filterLogging: true } } },
  'opennull-nomodule': { browser: 'opennull', settings: { advanced: { filterLogging: true }, youtube: { module: false } } },
  opennull010: { browser: 'opennull010', settings: { advanced: { filterLogging: true } } },
  // Diagnosis variants: YouTube without scriptlets (network rules only), and without any filtering.
  'opennull-noscriptlets': { browser: 'opennull', settings: { advanced: { filterLogging: true } }, site: { scriptlets: false } },
  'opennull-noadblock': { browser: 'opennull', settings: { advanced: { filterLogging: true } }, site: { adblock: false } },
  brave: { browser: 'brave' },
  firefox: { browser: 'firefox' },
  'firefox-plain': { browser: 'firefox', launch: { withExtension: false } },
  edge: { browser: 'edge' },
};
const variants = arg('--variants', 'opennull,opennull-nomodule').split(',');
const runs = Number(arg('--runs', '2'));
const videos = arg('--videos', 'kJQP7kiw5Fk,9bZkp7q19f0,JGwWNGJdvx8,OPf0YbXqDm0').split(',');
const out = arg('--out', join('docs', 'reports', 'youtube-network-analysis.json'));
const catalog = browserCatalog(arg('--portable', join(tmpdir(), 'on-browsers')));

const KEEP = ['itag', 'mime', 'dur', 'clen', 'source', 'ctier', 'sabr', 'rn', 'rbuf', 'range', 'c', 'oad', 'ad', 'gir', 'svpuc', 'aitags'];
const DROP_ALWAYS = /^(ip|sig|lsig|n|pot|ei|id|sparams|lsparams|signature|cpn|ptk|xpc|bui|spc|vprv|initcwndbps|met|mt|mn|ms|mm|mv|mvi|pl|rms|pcm2|pcm2cms|ns|gcr|requiressl|susc|siu|txp|vprv|redirect_counter|cm2rm|req_id|cms_redirect|smhost|hightc)$/;

/** A video-data request reduced to what tells content and advertising apart; nothing identifying. */
function describeVideoRequest(r, t0, contentIds) {
  const u = new URL(r.url);
  const params = {};
  for (const k of KEEP) if (u.searchParams.has(k)) params[k] = u.searchParams.get(k).slice(0, 40);
  const expire = Number(u.searchParams.get('expire') ?? 0);
  const now = Date.now() / 1000;
  const unknown = [...u.searchParams.keys()].filter((k) => !KEEP.includes(k) && k !== 'expire' && !DROP_ALWAYS.test(k));
  return {
    method: r.method, type: r.type, atMs: r.at !== undefined && t0 !== null ? r.at - t0 : null,
    outcome: r.blocked ? `blocked (${r.blocked})` : r.failed ? `failed (${r.failed})` : r.status, bytes: r.bytes || 0, postBytes: r.postBytes ?? null,
    expire: expire === 0 ? 'none' : expire > now + 365 * 86400 ? `far (+${Math.round((expire - now) / (365 * 86400))} years)` : expire < now ? `past (-${Math.round((now - expire) / 86400)} days)` : `near (+${((expire - now) / 3600).toFixed(1)} h)`,
    // Same stream identifier as the content stream of this view? (compared, never stored)
    sameStreamAsContent: contentIds.has(u.searchParams.get('id') ?? '-'),
    params, otherParamNames: unknown.slice(0, 30),
    initiator: r.initiator ?? null,
  };
}

function isAdCall(u) {
  return /(^|\.)doubleclick\.net$|(^|\.)googleadservices\.com$|(^|\.)googlesyndication\.com$|^imasdk\.googleapis\.com$/.test(u.hostname) || (/(^|\.)youtube\.com$/.test(u.hostname) && /^\/(pagead\/|api\/stats\/ads|ptracking|youtubei\/v1\/player\/ad_break|get_midroll_)/.test(u.pathname));
}

const PLAYER_STATE = `(() => {
  const describe = (v) => v === undefined ? 'absent' : Array.isArray(v) ? 'array(' + v.length + ')' : v === null ? 'null' : typeof v;
  const r = window.ytInitialPlayerResponse || {};
  const p = document.querySelector('#movie_player');
  let pr = null; try { pr = p && p.getPlayerResponse ? p.getPlayerResponse() : null; } catch (e) { pr = null; }
  const formats = pr && pr.streamingData ? { adaptive: (pr.streamingData.adaptiveFormats || []).length, muxed: (pr.streamingData.formats || []).length, sabr: !!pr.streamingData.serverAbrStreamingUrl } : null;
  return {
    initial: { adPlacements: describe(r.adPlacements), playerAds: describe(r.playerAds), adSlots: describe(r.adSlots) },
    player: pr ? { adPlacements: describe(pr.adPlacements), playerAds: describe(pr.playerAds), adSlots: describe(pr.adSlots), formats } : null,
    duration: p && p.getDuration ? p.getDuration() : null,
    // Which build of YouTube's web app and player this browser was given (they differ between browsers and over time).
    webApp: [...document.scripts].map((s) => s.src).filter((s) => s.includes('ytmainappweb') || s.includes('/player/')).map((s) => s.replace('https://www.youtube.com', '').slice(0, 110)),
    clientVersion: window.ytcfg && window.ytcfg.get ? window.ytcfg.get('INNERTUBE_CLIENT_VERSION') : null,
    quality: p && p.getPlaybackQuality ? p.getPlaybackQuality() : null,
  };
})()`;

const report = { date: new Date().toISOString(), machine: machineInfo(), videos, runs, method: 'One fresh profile per variant, visible window, not signed in, consent rejected. Each watch page is opened by navigation; requests are recorded through the browser debugging protocol (Chromium: with the script stack that started them) for 25 s or until 12 s of the video played. Times are ms after the request of the watch document.', variants: {} };
mkdirSync(dirname(out), { recursive: true });
const releaseDisplay = keepDisplayAwake();

for (const id of variants) {
  const variant = VARIANTS[id];
  if (!variant) throw new Error(`unknown variant ${id}`);
  const spec = catalog[variant.browser];
  console.log(`\n=== ${id} (${spec.label})`);
  const entry = { browser: variant.browser, settings: variant.settings ?? null, views: [] };
  report.variants[id] = entry;
  let browser;
  try {
    browser = await launch(spec, { url: 'https://www.youtube.com/', settingsPatch: variant.settings, ...(variant.launch ?? {}) });
    entry.version = browser.version;
    const { page } = browser;
    for (const [key, value] of Object.entries(variant.site ?? {})) await browser.invoke('site.setSetting', { host: 'www.youtube.com', key, value });
    entry.site = variant.site ?? null;
    await page.addStartupScript(SAMPLER);
    await sleep(3000);
    entry.consent = await settleConsent(page);
    await sleep(variant.browser === 'brave' ? 75_000 : variant.browser === 'firefox' ? 40_000 : 8000);
    if (await consentDialogOpen(page)) throw new Error('consent dialog still open');
    browser.onTop(true);
    entry.viewport = await browser.normalizeSize();
    const network = await page.recordNetwork({ initiators: true, asyncStacks: process.argv.includes('--async-stacks') });
    for (let run = 1; run <= runs; run++) {
      for (const videoId of videos) {
        if (spec.opennull) await browser.invoke('adblock.clearLog', null, 'page').catch(() => undefined);
        const from = network().length;
        await openVideo(page, `https://www.youtube.com/watch?v=${videoId}`, 45_000);
        const end = Date.now() + 25_000;
        let m = await read(page);
        while (Date.now() < end && !(m && m.firstContentAt !== null && m.time > 12)) {
          await sleep(500);
          m = await read(page).catch(() => m);
        }
        await sleep(1500);
        const requests = network().slice(from);
        const doc = requests.find((r) => r.type === 'Document' || r.type === 'document' || (r.url.includes(`/watch?v=${videoId}`) && r.method === 'GET'));
        const t0 = doc ? doc.at : null;
        const isVideo = (r) => { try { return new URL(r.url).pathname.endsWith('/videoplayback'); } catch { return false; } };
        const contentIds = new Set(requests.filter((r) => isVideo(r) && r.method === 'POST').map((r) => new URL(r.url).searchParams.get('id')).filter(Boolean));
        const video = requests.filter(isVideo).map((r) => describeVideoRequest(r, t0, contentIds));
        // Chromium: decode the first streaming responses (control messages such as "wait before the next request").
        if (spec.kind === 'cdp') {
          const raw = requests.filter(isVideo);
          for (let i = 0; i < raw.length && i < 6; i++) {
            if (raw[i].method !== 'POST' || raw[i].failed) continue;
            video[i].ump = await page.responseBody(raw[i].id).then((b) => describeUmp(b)).catch((e) => ({ error: e.message }));
          }
        }
        const adCalls = requests.filter((r) => { try { return isAdCall(new URL(r.url)); } catch { return false; } }).map((r) => {
          const u = new URL(r.url);
          return { host: u.hostname, path: u.pathname.slice(0, 60), method: r.method, atMs: t0 !== null ? r.at - t0 : null, outcome: r.blocked ? `blocked (${r.blocked})` : r.failed ? `failed (${r.failed})` : r.status, initiator: r.initiator ?? null };
        });
        // Every endpoint of the view with its outcomes (retries of blocked telemetry show up as higher counts).
        const endpoints = {};
        for (const r of requests) {
          let u;
          try { u = new URL(r.url); } catch { continue; }
          if (u.pathname.endsWith('/videoplayback')) continue;
          const key = `${r.method} ${u.hostname.replace(/^rr\d+---sn-[a-z0-9-]+/, 'rrN---sn-X')}${u.pathname.replace(/\/[A-Za-z0-9_-]{16,}/g, '/…').slice(0, 48)} -> ${r.blocked ? 'blocked' : r.failed ? 'failed' : r.status}`;
          endpoints[key] = (endpoints[key] ?? 0) + 1;
        }
        let rules = null;
        if (spec.opennull) {
          const log = (await browser.invoke('adblock.log', null, 'page').catch(() => [])) ?? [];
          rules = {};
          for (const e of log) {
            let u;
            try { u = new URL(e.url); } catch { continue; }
            if (!/youtube|googlevideo|doubleclick|googlesyndication|googleadservices|google\.com/.test(u.hostname)) continue;
            const key = `${u.hostname.replace(/^rr\d+---sn-[a-z0-9-]+/, 'rrN---sn-X')}${u.pathname.slice(0, 40)} ${u.pathname.endsWith('/videoplayback') ? (Number(u.searchParams.get('expire')) > Date.now() / 1000 + 365 * 86400 ? '[far expiry]' : '[near expiry]') : ''} <- ${e.action}: ${e.filter}`;
            rules[key] = (rules[key] ?? 0) + 1;
          }
        }
        const state = await page.evaluate(PLAYER_STATE).catch((e) => ({ error: e.message }));
        const phases = await readPhases(page).catch((e) => ({ error: e.message }));
        const view = {
          videoId, run, effectiveStartMs: m?.reached3sAt != null ? m.reached3sAt - 3000 : null, firstContentAtMs: m?.firstContentAt ?? null, adSeconds: m ? Math.round(m.adMs / 100) / 10 : null,
          network: classifyNetwork(requests, m ? m.adMs / 1000 : 0), phases, player: state, video, adCalls, rules, endpoints,
        };
        entry.views.push(view);
        const far = video.filter((v) => v.method === 'GET' && v.expire.startsWith('far'));
        console.log(`  ${videoId} #${run}: start ${view.effectiveStartMs} ms, video requests ${video.length} (POST ${video.filter((v) => v.method === 'POST').length}, GET far-expiry ${far.length}, blocked ${video.filter((v) => String(v.outcome).startsWith('blocked')).length}), ad calls ${adCalls.length}, player ad keys ${JSON.stringify(state.player && { p: state.player.adPlacements, a: state.player.playerAds, s: state.player.adSlots })}`);
      }
    }
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error);
    console.log(`  FAILED: ${entry.error}`);
  } finally {
    browser?.onTop(false);
    await browser?.close().catch(() => undefined);
  }
  writeFileSync(out, JSON.stringify(report, null, 1));
}
releaseDisplay();
console.log(`\nwritten: ${out}`);
