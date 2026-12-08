// One-off look into the YouTube player of one browser: why does (or doesn't) a video start?
//   node scripts/compare/yt-probe.mjs opennull [videoId]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserCatalog, keepDisplayAwake, launch, settleConsent, sleep } from './lib.mjs';

const id = process.argv[2] ?? 'opennull';
const video = process.argv[3] ?? 'kJQP7kiw5Fk';
const release = keepDisplayAwake();
const patch = process.env.SETTINGS ? JSON.parse(process.env.SETTINGS) : undefined;
const log = join(tmpdir(), 'on-bench', `probe-${id}.log`);
const browser = await launch(browserCatalog(join(tmpdir(), 'on-browsers'))[id], { url: 'https://www.youtube.com/', settingsPatch: patch, log });
console.log(`settings patch: ${JSON.stringify(patch ?? null)}; browser log: ${log}`);
const { page } = browser;
const STATE = `(() => {
  const p = document.querySelector('#movie_player'); const v = p && p.querySelector('video');
  return {
    url: location.href.slice(0, 80), visibility: document.visibilityState, focus: document.hasFocus(),
    activation: navigator.userActivation ? { active: navigator.userActivation.isActive, hasBeen: navigator.userActivation.hasBeenActive } : null,
    player: !!p, playerState: p && p.getPlayerState ? p.getPlayerState() : null, classes: p ? p.className.split(' ').filter((c) => /mode|ad-|playing|paused|unstarted|buffering|ended/.test(c)).join(' ') : null,
    video: v ? { paused: v.paused, time: v.currentTime, ready: v.readyState, src: !!v.currentSrc, muted: v.muted, error: v.error && v.error.message } : null,
    error: !!document.querySelector('.ytp-error'), errorText: (document.querySelector('.ytp-error-content-wrap') || {}).innerText || null,
    enforcement: !!document.querySelector('ytd-enforcement-message-view-model'),
    initial: window.ytInitialPlayerResponse ? { status: window.ytInitialPlayerResponse.playabilityStatus && window.ytInitialPlayerResponse.playabilityStatus.status, adPlacements: 'adPlacements' in window.ytInitialPlayerResponse, playerAds: 'playerAds' in window.ytInitialPlayerResponse, adSlots: 'adSlots' in window.ytInitialPlayerResponse, formats: !!(window.ytInitialPlayerResponse.streamingData) } : null,
    autoplayPref: window.ytcfg && window.ytcfg.get ? { playerJs: (window.ytcfg.get('PLAYER_JS_URL') || '').slice(0, 60), clientVersion: window.ytcfg.get('INNERTUBE_CLIENT_VERSION') } : null,
  };
})()`;
try {
  await sleep(4000);
  console.log('consent:', await settleConsent(page));
  await sleep(6000);
  browser.onTop(true);
  const consoleLines = [];
  page.connection.listeners.push((m) => {
    if (m.sessionId !== page.sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') consoleLines.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) consoleLines.push(m.params.type.toUpperCase() + ' ' + m.params.args.map((x) => x.value ?? x.description ?? '').join(' ').slice(0, 300));
    if (m.method === 'Log.entryAdded' && m.params.entry.level !== 'info' && m.params.entry.level !== 'verbose') consoleLines.push('LOG ' + m.params.entry.level + ' ' + m.params.entry.text.slice(0, 200) + ' ' + (m.params.entry.url ?? '').slice(0, 100));
  });
  await page.send('Log.enable').catch(() => undefined);
  const network = await page.recordNetwork();
  await page.navigate(`https://www.youtube.com/watch?v=${video}`);
  for (const wait of [3000, 4000, 5000, 8000, 10000]) {
    await sleep(wait);
    const state = await page.evaluate(STATE).catch((e) => ({ evalError: e.message }));
    console.log(JSON.stringify({ playerState: state.playerState, ad: /ad-showing|ad-interrupting/.test(String(state.classes)), video: state.video, activation: state.activation, error: state.errorText, enforcement: state.enforcement, evalError: state.evalError }));
  }
  console.log('--- page data');
  console.log(JSON.stringify(await page.evaluate(`(() => {
    const r = window.ytInitialPlayerResponse || {};
    const describe = (v) => v === undefined ? 'undefined' : Array.isArray(v) ? 'array(' + v.length + ')' : typeof v;
    let pruneTest; try { pruneTest = JSON.stringify(JSON.parse('{"adPlacements":[1],"playerAds":[2],"adSlots":[3],"video":"ok"}')); } catch (e) { pruneTest = 'error ' + e.message; }
    const p = document.querySelector('#movie_player');
    let playerResponse = null; try { const pr = p && p.getPlayerResponse && p.getPlayerResponse(); playerResponse = pr ? { adPlacements: describe(pr.adPlacements), playerAds: describe(pr.playerAds), adSlots: describe(pr.adSlots), adBreakHeartbeatParams: describe(pr.adBreakHeartbeatParams) } : null; } catch (e) { playerResponse = 'error ' + e.message; }
    return { initial: { adPlacements: describe(r.adPlacements), playerAds: describe(r.playerAds), adSlots: describe(r.adSlots), adBreakHeartbeatParams: describe(r.adBreakHeartbeatParams) }, playerResponse, jsonParsePrunes: pruneTest, adState: p && p.getAdState ? p.getAdState() : null, progress: p && p.getProgressState ? p.getProgressState() : null };
  })()`).catch((e) => ({ evalError: e.message }))));
  console.log('--- console (' + consoleLines.length + ')');
  for (const line of consoleLines.slice(0, 25)) console.log('  ' + line);
  const summary = new Map();
  for (const r of network()) {
    let u;
    try { u = new URL(r.url); } catch { continue; }
    const key = `${u.hostname.replace(/^rr\d+---sn-[a-z0-9-]+/, 'rrN---sn-X')}${u.pathname.replace(/\/[A-Za-z0-9_-]{20,}.*/, '/…').slice(0, 50)} [${r.method} ${r.type}] ${r.blocked ? 'BLOCKED' : r.failed ? r.failed : r.status}`;
    const e = summary.get(key) ?? { count: 0, bytes: 0 };
    e.count++; e.bytes += r.bytes || 0;
    summary.set(key, e);
  }
  console.log('--- video data requests');
  for (const r of network().filter((x) => x.url.includes('/videoplayback'))) {
    const u = new URL(r.url);
    const keep = ['expire', 'itag', 'mime', 'source', 'ctier', 'oad', 'sabr', 'range', 'rn', 'pot', 'c', 'cver'];
    console.log(`  ${r.method} ${r.blocked ? 'BLOCKED' : r.failed ?? r.status} ${Math.round((r.bytes || 0) / 1024)} kB  ${keep.filter((k) => u.searchParams.has(k)).map((k) => `${k}=${u.searchParams.get(k).slice(0, 24)}`).join(' ')}  [params: ${[...u.searchParams.keys()].join(',').slice(0, 200)}]`);
  }
  console.log('now (epoch s):', Math.round(Date.now() / 1000));
  console.log('--- network');
  for (const [key, e] of [...summary].sort((a, b) => a[0].localeCompare(b[0]))) console.log(`${String(e.count).padStart(3)}  ${String(Math.round(e.bytes / 1024)).padStart(6)} kB  ${key}`);
} catch (error) {
  console.log('probe stopped:', error.message, '| browser exited:', JSON.stringify(browser.exited));
} finally {
  browser.onTop(false);
  await browser.close();
  release();
}
