// YouTube comparison: time from navigation to the first frame of the actual video,
// seconds of advertising shown, and behaviour in further scenarios – measured the
// same way in every browser. Nobody is signed in; consent walls are answered with "reject all".
//
//   node scripts/compare/youtube.mjs --browsers opennull,brave,firefox,edge --out docs/reports/youtube-compare.json
//   options: --portable <dir with brave/ and firefox/>   --scenarios preroll,midroll,postroll,shorts,live,playlist,features
//            --runs 2 (pre-roll repetitions per video)   --opennull-env KEY=VALUE (extra environment for this browser)
//
// Responsible use: one tab, one video at a time, a handful of page loads per browser – what a person would do in an evening.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCatalog, consentDialogOpen, keepDisplayAwake, launch, machineInfo, median, rejectConsent, settleConsent, sleep, waitFor } from './lib.mjs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
};
const browsers = arg('--browsers', 'opennull,brave,firefox,edge').split(',');
const scenarios = new Set(arg('--scenarios', 'preroll,midroll,postroll,shorts,live,playlist,features').split(','));
const runs = Number(arg('--runs', '2'));
const out = arg('--out', join('docs', 'reports', 'youtube-compare.json'));
const catalog = browserCatalog(arg('--portable', join(tmpdir(), 'on-browsers')));
const opennullEnv = Object.fromEntries((arg('--opennull-env', '') || '').split(',').filter(Boolean).map((kv) => kv.split('=')));
const label = arg('--label', '');
// Settings for this browser, applied through its own settings API before measuring (e.g. '{"youtube":{"module":false}}').
const opennullSettings = arg('--opennull-settings', null);

// Long-running, heavily monetised public videos (the same four as in the 0.1.0 report).
const PREROLL_VIDEOS = ['kJQP7kiw5Fk', '9bZkp7q19f0', 'JGwWNGJdvx8', 'OPf0YbXqDm0'];
// A long documentary-style upload for mid-roll / post-roll checks, a 24/7 live stream and a playlist.
const LONG_VIDEO = arg('--long-video', 'aqz-KE-bpKQ');
const LIVE_CHANNEL = arg('--live', 'https://www.youtube.com/@NASA/live');
const PLAYLIST = arg('--playlist', 'https://www.youtube.com/watch?v=kJQP7kiw5Fk&list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI');

/** Runs in every document from its first moment and samples the player 20 times a second. */
const SAMPLER = `
(() => {
  if (window.top !== window || window.__m) return;
  const m = window.__m = { adMs: 0, adEpisodes: 0, firstPlayerAt: null, firstAdAt: null, firstContentAt: null, reached3sAt: null, stalledMs: 0, enforcement: false, hiddenSamples: 0, samples: 0, events: [] };
  let wasAd = false; let last = performance.now();
  setInterval(() => {
    const now = performance.now(); const dt = now - last; last = now; m.samples++;
    if (document.visibilityState !== 'visible') m.hiddenSamples++;
    const p = document.querySelector('#movie_player, #shorts-player'); const v = p && p.querySelector('video');
    if (p && m.firstPlayerAt === null) m.firstPlayerAt = Math.round(now);
    if (document.querySelector('ytd-enforcement-message-view-model')) m.enforcement = true;
    if (!p || !v) return;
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

const read = (page) => page.evaluate(`(() => { const m = window.__m; return m ? { ...m, adMs: Math.round(m.adMs), stalledMs: Math.round(m.stalledMs), url: location.href, visible: document.visibilityState } : null; })()`);
const pageAds = (page) =>
  page.evaluate(`(() => { const sel = 'ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer, #player-ads > *, ytd-companion-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer, #masthead-ad'; const all = [...document.querySelectorAll(sel)]; return { adElements: all.length, visibleAdElements: all.filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0).length }; })()`);
const player = (code) => `(() => { const p = document.querySelector('#movie_player'); if (!p) return null; ${code} })()`;

async function openVideo(page, url, settleMs) {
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
 * Advertising video data is recognised by what distinguishes it in the unprotected reference run:
 * a "ctier" parameter on video data requests, or a plain GET for video data whose expiry lies years
 * ahead (the content stream uses POST and expires within hours). Advertising calls are the known
 * ad endpoints. Categories follow the test plan:
 *   1 no advertising request made · 2 requested, stopped before any data · 3 partly downloaded
 *   4 downloaded, not shown · 5 shown · 6 cannot be told apart from content
 */
function classifyNetwork(requests, adSeconds) {
  const now = Date.now() / 1000;
  const media = { requests: 0, stopped: 0, bytes: 0, partial: 0 };
  const calls = { requests: 0, stopped: 0 };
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
      const isAd = u.searchParams.has('ctier') || (r.method === 'GET' && expire > now + 365 * 86400);
      if (!isAd) {
        contentBytes += r.bytes || 0;
        continue;
      }
      media.requests++;
      if (stopped) media.stopped++;
      else {
        media.bytes += r.bytes || 0;
        if (r.failed) media.partial++;
      }
    } else if (/(^|\.)doubleclick\.net$|(^|\.)googleadservices\.com$|(^|\.)googlesyndication\.com$|^imasdk\.googleapis\.com$/.test(u.hostname) || (/(^|\.)youtube\.com$/.test(u.hostname) && /^\/(pagead\/|api\/stats\/ads|youtubei\/v1\/player\/ad_break|get_midroll_info|ptracking)/.test(u.pathname))) {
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
  return { category, adMedia: { ...media, kB: Math.round(media.bytes / 1024) }, adCalls: calls, callsReachedServer: calls.requests - calls.stopped, contentKB: Math.round(contentBytes / 1024) };
}

async function preroll(page, videoId, run, network) {
  const networkStart = network ? network().length : 0;
  const nudged = await openVideo(page, `https://www.youtube.com/watch?v=${videoId}`, 45_000);
  // Keep watching until 12 s of content have played or the time is up, so skipped/blocked ads cannot hide later.
  const end = Date.now() + 25_000;
  let m = await read(page);
  while (Date.now() < end && !(m && m.firstContentAt !== null && m.time > 12)) {
    await sleep(500);
    m = await read(page).catch(() => m);
  }
  const ads = await pageAds(page).catch(() => ({}));
  const playerError = await page.evaluate(`(() => { const e = document.querySelector('.ytp-error-content-wrap'); return e && e.getBoundingClientRect().height > 0 ? (e.innerText || 'error').slice(0, 120) : null; })()`).catch(() => null);
  const quality = await page.evaluate(`(() => { const v = document.querySelector('#movie_player video'); const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null; return q ? { total: q.totalVideoFrames, dropped: q.droppedVideoFrames } : null; })()`).catch(() => null);
  return {
    videoId, run, startedByScript: nudged, playerError, frames: quality,
    network: network ? classifyNetwork(network().slice(networkStart), m ? m.adMs / 1000 : 0) : null, visible: m?.visible, hiddenSamples: m?.hiddenSamples ?? null,
    playerAfterMs: m?.firstPlayerAt ?? null, contentAfterMs: m?.firstContentAt ?? null, firstAdAfterMs: m?.firstAdAt ?? null,
    // Start delay as a viewer experiences it: when three seconds had played, minus those three seconds.
    effectiveStartMs: m?.reached3sAt != null ? m.reached3sAt - 3000 : null, stalledMs: m?.stalledMs ?? null,
    adSeconds: m ? Math.round(m.adMs / 100) / 10 : null, adEpisodes: m?.adEpisodes ?? null, enforcementMessage: m?.enforcement ?? null,
    positionAtEnd: m ? Math.round(m.time * 10) / 10 : null, videoHeight: m?.height ?? null, ...ads,
  };
}

async function midAndPostRoll(page) {
  const result = { videoId: LONG_VIDEO };
  await openVideo(page, `https://www.youtube.com/watch?v=${LONG_VIDEO}`, 30_000);
  let m = await read(page);
  result.duration = m?.duration ?? null;
  // Ad break positions as announced to this browser (empty when an ad blocker removed them from the player data).
  result.announcedBreaksMs = await page.evaluate(`(() => { const r = window.ytInitialPlayerResponse; const a = (r && (r.adPlacements || [])) || []; return a.map((x) => x.adPlacementRenderer && x.adPlacementRenderer.config && x.adPlacementRenderer.config.adPlacementConfig && x.adPlacementRenderer.config.adPlacementConfig.adTimeOffset && x.adPlacementRenderer.config.adPlacementConfig.adTimeOffset.offsetStartMilliseconds).filter((x) => x !== undefined && x !== null).map(String); })()`).catch(() => null);
  if (scenarios.has('midroll')) {
    const before = (await read(page))?.adMs ?? 0;
    const target = Math.max(60, Math.floor((result.duration ?? 600) / 2));
    await page.evaluate(player(`p.seekTo(${target}, true); return true;`));
    await sleep(20_000);
    m = await read(page);
    result.midroll = { seekedTo: target, adSecondsAfterSeek: Math.round((m.adMs - before) / 100) / 10, positionAfter20s: Math.round(m.time), advanced: m.time > target + 8, paused: m.paused };
  }
  if (scenarios.has('postroll') && result.duration) {
    const before = (await read(page))?.adMs ?? 0;
    await page.evaluate(player(`p.setAutonav && p.setAutonav(false); p.seekTo(${Math.floor(result.duration - 6)}, true); p.playVideo(); return true;`));
    await sleep(16_000);
    m = await read(page);
    result.postroll = { adSecondsAtEnd: Math.round((m.adMs - before) / 100) / 10, ended: m.ended === true || m.time >= result.duration - 1, stillOnSameVideo: m.url.includes(LONG_VIDEO) };
  }
  return result;
}

async function shorts(page) {
  await page.navigate('https://www.youtube.com/shorts/');
  await sleep(6000);
  if (await rejectConsent(page)) await sleep(5000);
  const seen = [];
  for (let i = 0; i < 12; i++) {
    const info = await page
      .evaluate(`(() => { const active = document.querySelector('ytd-reel-video-renderer[is-active]') || document.querySelector('#shorts-player') && document.body; const ad = !!document.querySelector('ytd-reel-video-renderer[is-active] ytd-ad-slot-renderer, ytd-reel-video-renderer[is-active] .ytd-ad-slot-renderer, ad-badge-view-model, .badge-shape-wiz--ad'); const v = document.querySelector('#shorts-player video'); return { url: location.pathname, ad, playing: !!v && !v.paused && v.currentTime > 0, hasVideo: !!v }; })()`)
      .catch(() => null);
    if (info) seen.push(info);
    await page.pressKey('ArrowDown', 'ArrowDown', 40);
    await sleep(2500);
  }
  const distinct = new Set(seen.map((s) => s.url));
  return { viewed: seen.length, distinctShorts: distinct.size, adShorts: seen.filter((s) => s.ad).length, playing: seen.filter((s) => s.playing).length };
}

async function live(page) {
  await openVideo(page, LIVE_CHANNEL, 30_000);
  await sleep(8000);
  const m = await read(page);
  const isLive = await page.evaluate(player(`const d = p.getVideoData ? p.getVideoData() : {}; return { isLive: !!d.isLive, title: (d.title || '').slice(0, 60) };`)).catch(() => null);
  return { url: m?.url, ...isLive, contentAfterMs: m?.firstContentAt ?? null, adSeconds: m ? Math.round(m.adMs / 100) / 10 : null, playing: !!m && !m.paused && m.time > 0 };
}

async function playlist(page) {
  await openVideo(page, PLAYLIST, 30_000);
  const first = await read(page);
  const firstUrl = first?.url ?? '';
  const before = first?.adMs ?? 0;
  await page.evaluate(player(`p.nextVideo(); return true;`));
  await sleep(18_000);
  const second = await read(page);
  return {
    firstVideoContentAfterMs: first?.firstContentAt ?? null, firstVideoAdSeconds: first ? Math.round(first.adMs / 100) / 10 : null,
    movedToNextVideo: !!second && second.url !== firstUrl && second.url.includes('list='), adSecondsBetweenVideos: second ? Math.round((second.adMs - before) / 100) / 10 : null,
    secondVideoPlaying: !!second && !second.paused && second.time > 1,
  };
}

async function features(page) {
  await openVideo(page, `https://www.youtube.com/watch?v=${LONG_VIDEO}`, 30_000);
  const result = {};
  // Resolutions the player offers and whether switching works.
  result.availableQualities = await page.evaluate(player(`return p.getAvailableQualityLevels ? p.getAvailableQualityLevels() : null;`)).catch(() => null);
  result.qualitySwitch = [];
  for (const quality of ['hd1080', 'hd720', 'large', 'medium']) {
    if (!result.availableQualities?.includes(quality)) continue;
    await page.evaluate(player(`p.setPlaybackQualityRange('${quality}', '${quality}'); return true;`));
    const height = await waitFor(async () => {
      const m = await read(page);
      const expected = { hd1080: 1080, hd720: 720, large: 480, medium: 360 }[quality];
      return m && m.height === expected ? m.height : null;
    }, `quality ${quality}`, 15_000, 500).catch(() => null);
    result.qualitySwitch.push({ quality, reachedHeight: height });
  }
  // Subtitles.
  result.subtitles = await page
    .evaluate(player(`const tracks = (p.getOption && p.getOption('captions', 'tracklist')) || []; if (p.toggleSubtitlesOn) p.toggleSubtitlesOn(); else if (tracks[0]) p.setOption('captions', 'track', tracks[0]); return { tracks: tracks.length };`))
    .catch(() => null);
  await sleep(6000);
  if (result.subtitles) result.subtitles.captionVisible = await page.evaluate(`!!document.querySelector('.ytp-caption-segment, .captions-text')`).catch(() => null);
  // Full screen through a real key press (no click before it: a click on the player would pause it).
  await page.pressKey('f', 'KeyF', 70);
  await sleep(2500);
  const full = await page.evaluate(`({ element: !!document.fullscreenElement, playing: (() => { const v = document.querySelector('#movie_player video'); return !!v && !v.paused; })(), innerHeight: window.innerHeight, screenHeight: screen.height })`).catch(() => null);
  result.fullscreen = full;
  await page.pressKey('f', 'KeyF', 70);
  await sleep(1500);
  result.fullscreenLeft = await page.evaluate(`!document.fullscreenElement`).catch(() => null);
  return result;
}

const report = { date: new Date().toISOString(), label, machine: machineInfo(), method: 'Fresh temporary profile per browser, visible window kept above other windows, not signed in, audio muted. Times are milliseconds from navigation start of the watch page (performance.now). First frame:  the first frame of the requested video while no ad is marked in the player. Effective start: the moment three seconds of the video had played, minus those three seconds (a first frame followed by buffering does not count as started).', browsers: {} };
mkdirSync(dirname(out), { recursive: true });
const releaseDisplay = keepDisplayAwake();
await sleep(3000);

for (const id of browsers) {
  const spec = catalog[id];
  if (!spec) throw new Error(`unknown browser ${id}`);
  console.log(`\n=== ${spec.label}`);
  let browser;
  const entry = { label: spec.label };
  report.browsers[id] = entry;
  try {
    browser = await launch(spec, { url: 'https://www.youtube.com/', env: id === 'opennull' ? opennullEnv : {}, settingsPatch: id === 'opennull' && opennullSettings ? JSON.parse(opennullSettings) : undefined });
    if (id === 'opennull' && opennullSettings) entry.settings = JSON.parse(opennullSettings);
    entry.version = browser.version;
    const { page } = browser;
    await page.addStartupScript(SAMPLER);
    // Blockers of a fresh profile need a moment (Brave downloads its components, uBlock Origin compiles its lists).
    const warmup = id === 'brave' ? 75_000 : id === 'firefox' ? 40_000 : 8000;
    await sleep(3000);
    entry.consent = await settleConsent(page);
    await sleep(warmup);
    if (await consentDialogOpen(page)) throw new Error('consent dialog still open – playback would stay paused');
    browser.onTop(true);
    entry.viewport = await browser.normalizeSize();
    console.log(`  viewport after normalising the window: ${JSON.stringify(entry.viewport)}`);

    const network = await page.recordNetwork().catch((e) => {
      entry.networkRecording = `not available: ${e.message}`;
      return null;
    });
    if (scenarios.has('preroll')) {
      entry.preroll = [];
      for (let run = 1; run <= runs; run++) {
        for (const videoId of PREROLL_VIDEOS) {
          const r = await preroll(page, videoId, run, network);
          entry.preroll.push(r);
          console.log(`  pre-roll ${videoId} #${run}: first frame ${r.contentAfterMs} ms, playing since ${r.effectiveStartMs} ms, stalled ${r.stalledMs} ms, network category ${r.network?.category ?? '?'} (ad media ${r.network?.adMedia.requests ?? '?'} req / ${r.network?.adMedia.kB ?? '?'} kB, ad calls reaching server ${r.network?.callsReachedServer ?? '?'}), ads ${r.adSeconds} s, visible ad elements ${r.visibleAdElements}${r.startedByScript ? ' (started by script)' : ''}${r.enforcementMessage ? ' ENFORCEMENT MESSAGE' : ''}`);
        }
      }
      const times = entry.preroll.map((r) => r.effectiveStartMs);
      entry.prerollSummary = {
        videos: entry.preroll.length, medianEffectiveStartMs: median(times), minEffectiveStartMs: Math.min(...times.filter((t) => t !== null)), maxEffectiveStartMs: Math.max(...times.filter((t) => t !== null)), medianFirstFrameMs: median(entry.preroll.map((r) => r.contentAfterMs)),
        spreadMs: (() => { const v = times.filter((t) => t !== null); if (v.length < 2) return null; const mean = v.reduce((a, b) => a + b, 0) / v.length; return Math.round(Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1))); })(),
        networkCategories: entry.preroll.reduce((acc, r) => { const c = r.network?.category ?? 'unknown'; acc[c] = (acc[c] ?? 0) + 1; return acc; }, {}),
        adMediaKB: entry.preroll.reduce((a, r) => a + (r.network?.adMedia.kB ?? 0), 0),
        playerErrors: entry.preroll.filter((r) => r.playerError).length, enforcementMessages: entry.preroll.filter((r) => r.enforcementMessage).length,
        notStarted: times.filter((t) => t === null).length, totalAdSeconds: Math.round(entry.preroll.reduce((a, r) => a + (r.adSeconds ?? 0), 0) * 10) / 10, videosWithAds: entry.preroll.filter((r) => (r.adSeconds ?? 0) > 0).length,
      };
      console.log(`  summary: ${JSON.stringify(entry.prerollSummary)}`);
    }
    if (scenarios.has('midroll') || scenarios.has('postroll')) {
      entry.longVideo = await midAndPostRoll(page).catch((e) => ({ error: e.message }));
      console.log(`  long video: ${JSON.stringify(entry.longVideo)}`);
    }
    if (scenarios.has('playlist')) {
      entry.playlist = await playlist(page).catch((e) => ({ error: e.message }));
      console.log(`  playlist: ${JSON.stringify(entry.playlist)}`);
    }
    if (scenarios.has('live')) {
      entry.live = await live(page).catch((e) => ({ error: e.message }));
      console.log(`  live: ${JSON.stringify(entry.live)}`);
    }
    if (scenarios.has('shorts')) {
      entry.shorts = await shorts(page).catch((e) => ({ error: e.message }));
      console.log(`  shorts: ${JSON.stringify(entry.shorts)}`);
    }
    if (scenarios.has('features')) {
      entry.features = await features(page).catch((e) => ({ error: e.message }));
      console.log(`  features: ${JSON.stringify(entry.features)}`);
    }
  } catch (error) {
    entry.error = error instanceof Error ? error.message : String(error);
    console.log(`  FAILED: ${entry.error}`);
  } finally {
    await browser?.close().catch(() => undefined);
  }
  writeFileSync(out, JSON.stringify(report, null, 2));
}
releaseDisplay();
console.log(`\nwritten: ${out}`);
