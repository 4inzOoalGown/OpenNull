// Shared parts of the YouTube measurements: the in-page sampler, opening a video, and the
// classification of what happened to advertising on the network.
import { rejectConsent, sleep, waitFor } from './lib.mjs';

/** Runs in every document from its first moment and samples the player 20 times a second. */
export const SAMPLER = `
(() => {
  if (window.top !== window || window.__m) return;
  const m = window.__m = { adMs: 0, adEpisodes: 0, firstPlayerAt: null, firstAdAt: null, firstContentAt: null, reached3sAt: null, stalledMs: 0, enforcement: false, hiddenSamples: 0, samples: 0, events: [], media: {}, waits: 0, waitMs: 0, firstFrameAt: null, initialResponseAt: null, loaf: { frames: 0, ms: 0, blockingMs: 0, scriptMs: {} } };
  let wasAd = false; let last = performance.now();
  // Media element events (they do not bubble, so capture them on the document): first time each one fired
  // for the video that is not an ad, and buffering ("waiting" until "playing") before three seconds had played.
  let waitingSince = null;
  const isAdNow = () => { const p = document.querySelector('#movie_player, #shorts-player'); return !!p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')); };
  for (const type of ['loadstart', 'durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'play', 'playing', 'waiting', 'seeking', 'stalled', 'error']) {
    document.addEventListener(type, (e) => {
      if (!(e.target instanceof HTMLVideoElement) || isAdNow()) return;
      const now = Math.round(performance.now());
      if (m.media[type] === undefined) m.media[type] = now;
      if (m.reached3sAt !== null) return;
      if (type === 'waiting' && waitingSince === null) { waitingSince = now; m.waits++; }
      if (type === 'playing' && waitingSince !== null) { m.waitMs += now - waitingSince; waitingSince = null; }
    }, true);
  }
  // Main-thread work (Chromium: long animation frames, with the scripts that took the time).
  try {
    new PerformanceObserver((list) => {
      if (m.reached3sAt !== null) return;
      for (const f of list.getEntries()) {
        m.loaf.frames++; m.loaf.ms += f.duration; m.loaf.blockingMs += f.blockingDuration || 0;
        for (const sc of f.scripts || []) {
          let key = 'other';
          try { const u = new URL(sc.sourceURL); key = u.hostname + (u.pathname.includes('/base.js') ? '/…/base.js' : u.pathname.replace(/\\/[^/]{24,}/g, '/…').slice(0, 40)); } catch (e) { key = sc.sourceURL ? 'unparsed' : (sc.invokerType || 'injected/inline'); }
          m.loaf.scriptMs[key] = (m.loaf.scriptMs[key] || 0) + sc.duration;
        }
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
    m.loaf.supported = true;
  } catch (e) { m.loaf.supported = false; }
  let framed = null;
  setInterval(() => {
    const now = performance.now(); const dt = now - last; last = now; m.samples++;
    if (document.visibilityState !== 'visible') m.hiddenSamples++;
    const p = document.querySelector('#movie_player, #shorts-player'); const v = p && p.querySelector('video');
    if (p && m.firstPlayerAt === null) m.firstPlayerAt = Math.round(now);
    if (document.querySelector('ytd-enforcement-message-view-model')) m.enforcement = true;
    if (m.initialResponseAt === null && window.ytInitialPlayerResponse) m.initialResponseAt = Math.round(now);
    if (!p || !v) return;
    // Time the first frame of the video was handed to the compositor (not an ad frame).
    if (framed !== v && v.requestVideoFrameCallback) {
      framed = v;
      const ask = () => v.requestVideoFrameCallback((t) => { if (m.firstFrameAt !== null) return; if (isAdNow() || v.currentTime <= 0) { ask(); return; } m.firstFrameAt = Math.round(t); });
      ask();
    }
    const ad = p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting');
    if (ad) { m.adMs += dt; if (!wasAd) { m.adEpisodes++; if (m.firstAdAt === null) m.firstAdAt = Math.round(now); m.events.push(['ad', Math.round(now)]); } }
    else if (wasAd) m.events.push(['ad-end', Math.round(now)]);
    wasAd = ad;
    if (!ad && m.firstContentAt === null && v.currentTime > 0.05 && !v.paused && v.readyState >= 2) { m.firstContentAt = Math.round(now); m.events.push(['content', Math.round(now)]); }
    // A first frame is not playback yet: also note when three seconds of the video have really played,
    // and how long the player sat still (not paused, not advancing) before that.
    if (!ad && m.reached3sAt === null && v.currentTime >= 3) { m.reached3sAt = Math.round(now); m.events.push(['3s', Math.round(now)]); }
    if (!ad && m.reached3sAt === null && !v.paused && m.firstContentAt !== null && v.currentTime === m.time) m.stalledMs += dt;
    m.ad = ad; m.time = v.currentTime; m.paused = v.paused; m.ready = v.readyState; m.height = v.videoHeight; m.duration = v.duration; m.ended = v.ended;
  }, 50);
})();`;

/**
 * Where the time to the first frame went, from the page's own timing data (same in every browser):
 * navigation phases of the watch document, the player script, the first video data request.
 */
export const readPhases = (page) =>
  page.evaluate(`(() => {
    const n = performance.getEntriesByType('navigation')[0];
    const r = (x) => (x === undefined || x === null ? null : Math.round(x));
    const nav = n ? { redirect: r(n.redirectEnd - n.redirectStart), dns: r(n.domainLookupEnd - n.domainLookupStart), connect: r(n.connectEnd - n.connectStart), tls: n.secureConnectionStart > 0 ? r(n.connectEnd - n.secureConnectionStart) : 0, requestStart: r(n.requestStart), ttfb: r(n.responseStart), responseEnd: r(n.responseEnd), domInteractive: r(n.domInteractive), domContentLoaded: r(n.domContentLoadedEventEnd), load: r(n.loadEventEnd), protocol: n.nextHopProtocol || null, transferKB: r((n.transferSize || 0) / 1024) } : null;
    const res = performance.getEntriesByType('resource');
    const base = res.find((e) => /\\/s\\/player\\/[^/]+\\/.*base\\.js/.test(e.name));
    const vp = res.filter((e) => e.name.includes('/videoplayback'));
    const m = window.__m || {};
    return {
      nav,
      playerJs: base ? { start: r(base.startTime), end: r(base.responseEnd), fromCache: base.transferSize === 0 && base.decodedBodySize > 0, kB: r(base.decodedBodySize / 1024) } : null,
      firstVideoRequest: vp[0] ? { start: r(vp[0].startTime), end: r(vp[0].responseEnd) } : null,
      // The first video-data requests in order (start, end, bytes where the browser may tell): shows pauses between them.
      videoRequests: vp.slice(0, 5).map((e) => [r(e.startTime), r(e.responseEnd), e.encodedBodySize ? r(e.encodedBodySize / 1024) : null]),
      videoRequestsBefore3s: m.reached3sAt != null ? vp.filter((e) => e.startTime < m.reached3sAt).length : vp.length,
      initialResponseAt: m.initialResponseAt ?? null, playerAt: m.firstPlayerAt ?? null, media: m.media || {}, firstFrameAt: m.firstFrameAt ?? null, firstContentAt: m.firstContentAt ?? null, reached3sAt: m.reached3sAt ?? null,
      buffering: { waits: m.waits ?? null, ms: m.waitMs ?? null },
      mainThread: m.loaf && m.loaf.supported ? { frames: m.loaf.frames, ms: r(m.loaf.ms), blockingMs: r(m.loaf.blockingMs), scriptMs: Object.fromEntries(Object.entries(m.loaf.scriptMs).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, r(v)])) } : null,
    };
  })()`);

export const read = (page) => page.evaluate(`(() => { const m = window.__m; return m ? { ...m, adMs: Math.round(m.adMs), stalledMs: Math.round(m.stalledMs), url: location.href, visible: document.visibilityState } : null; })()`);
export const pageAds = (page) =>
  page.evaluate(`(() => { const sel = 'ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, #player-ads > *, ytd-companion-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer, #masthead-ad'; const all = [...document.querySelectorAll(sel)]; return { adElements: all.length, visibleAdElements: all.filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0).length }; })()`);
export const player = (code) => `(() => { const p = document.querySelector('#movie_player'); if (!p) return null; ${code} })()`;

export async function openVideo(page, url, settleMs) {
  await page.navigate(url);
  await sleep(1500);
  if (await rejectConsent(page)) await sleep(2000);
  await waitFor(() => read(page), 'sampler', 30_000);
  // Without a click the player may wait; a trusted "k" key press is what a user would do. Recorded in the result.
  let nudged = false;
  const started = Date.now();
  while (Date.now() - started < settleMs) {
    await sleep(500);
    const m = await read(page).catch(() => null);
    if (m && m.firstContentAt !== null) break;
    // Still paused 8 s after the player appeared, no ad: start it like a user would.
    if (m && !nudged && m.firstPlayerAt !== null && m.adMs === 0 && m.paused && Date.now() - started > 8000) {
      await page.evaluate(player(`p.playVideo && p.playVideo(); return true;`)).catch(() => null);
      nudged = true;
    }
  }
  return nudged;
}

/**
 * What happened to advertising on the network during one video.
 *
 * Kinds of requests, as established by request traces (docs/reports/youtube-network-analysis.json):
 *  - advertising video data: requests of the streaming protocol (POST …/videoplayback) that carry the
 *    "ctier" marker, and any video-data request with that marker that actually delivered data. In the
 *    unprotected reference (Edge) the ads that were shown arrived exactly this way.
 *  - probe requests: plain GETs for video data with an expiry centuries ahead or in the past (or the "ctier" marker) that
 *    YouTube's web app (not the player) sends in pairs. In the unprotected reference they never deliver
 *    data (aborted by the page or the host does not resolve). They are reported separately and do not
 *    count as advertising.
 *  - advertising calls: the known ad endpoints (pagead, ad stats, ad break, Google ad servers).
 *  - playback tracking: /ptracking, sent for every video; reported separately, not counted as advertising.
 * Categories follow the test plan:
 *   1 no advertising request made · 2 requested, stopped before any data · 3 partly downloaded
 *   4 downloaded, not shown · 5 shown · 6 cannot be told apart from content
 */
export function classifyNetwork(requests, adSeconds) {
  const now = Date.now() / 1000;
  const media = { requests: 0, stopped: 0, bytes: 0, partial: 0 };
  const probes = { requests: 0, stopped: 0, bytes: 0 };
  const calls = { requests: 0, stopped: 0 };
  const tracking = { requests: 0, stopped: 0 };
  let contentBytes = 0;
  for (const r of requests) {
    let u;
    try {
      u = new URL(r.url);
    } catch {
      continue;
    }
    const stopped = r.blocked !== null || (r.failed !== null && !r.bytes);
    if (u.pathname.endsWith('/videoplayback')) {
      const expire = Number(u.searchParams.get('expire') ?? 0);
      const marked = u.searchParams.has('ctier');
      // Content URLs expire a few hours ahead; the probes carry dates centuries ahead or in the past.
      const implausibleExpiry = expire > now + 365 * 86400 || (expire > 0 && expire < now);
      if (r.method === 'GET' && (implausibleExpiry || marked) && !(r.bytes > 0)) {
        probes.requests++;
        if (stopped) probes.stopped++;
        continue;
      }
      if (!marked) {
        contentBytes += r.bytes || 0;
        continue;
      }
      media.requests++;
      if (stopped) media.stopped++;
      else {
        media.bytes += r.bytes || 0;
        if (r.failed) media.partial++;
      }
    } else if (/(^|\.)youtube\.com$/.test(u.hostname) && u.pathname.startsWith('/ptracking')) {
      tracking.requests++;
      if (stopped) tracking.stopped++;
    } else if (/(^|\.)doubleclick\.net$|(^|\.)googleadservices\.com$|(^|\.)googlesyndication\.com$|^imasdk\.googleapis\.com$/.test(u.hostname) || (/(^|\.)youtube\.com$/.test(u.hostname) && /^\/(pagead\/|api\/stats\/ads|youtubei\/v1\/player\/ad_break|get_midroll_)/.test(u.pathname))) {
      calls.requests++;
      if (stopped) calls.stopped++;
    }
  }
  let category;
  if (adSeconds > 0) category = 5;
  else if (media.requests === 0 && calls.requests === 0) category = 1;
  else if (media.bytes === 0 && media.requests === media.stopped && calls.requests === calls.stopped) category = 2;
  else if (media.bytes > 0 && media.partial > 0) category = 3;
  else if (media.bytes > 0) category = 4;
  else category = 2; // advertising calls went out, no advertising media was fetched
  return {
    category, adMedia: { ...media, kB: Math.round(media.bytes / 1024) }, adCalls: calls, callsReachedServer: calls.requests - calls.stopped,
    probes, playbackTracking: tracking, contentKB: Math.round(contentBytes / 1024),
  };
}

