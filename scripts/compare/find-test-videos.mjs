// Finds public videos that are suitable for the mid-roll / post-roll / subtitle tests: YouTube must
// actually schedule ad breaks inside them (seen in a browser WITHOUT ad blocking) and they should
// have subtitles. A handful of page loads in Microsoft Edge with a fresh profile.
//   node scripts/compare/find-test-videos.mjs [query ...]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserCatalog, keepDisplayAwake, launch, settleConsent, sleep } from './lib.mjs';

const queries = process.argv.slice(2).length ? process.argv.slice(2) : ['dokumentation deutsch', 'documentary full'];
const release = keepDisplayAwake();
const browser = await launch(browserCatalog(join(tmpdir(), 'on-browsers')).edge, { url: 'https://www.youtube.com/' });
const { page } = browser;
const found = [];
try {
  await sleep(3000);
  await settleConsent(page);
  for (const query of queries) {
    // sp=EgIYAg%3D%3D: duration over 20 minutes
    await page.navigate(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIYAg%253D%253D`);
    await sleep(5000);
    const ids = await page.evaluate(`[...new Set([...document.querySelectorAll('a#video-title, a#thumbnail')].map((a) => (/[?&]v=([A-Za-z0-9_-]{11})/.exec(a.href) || [])[1]).filter(Boolean))].slice(0, 5)`).catch(() => []);
    for (const id of ids) {
      await page.navigate(`https://www.youtube.com/watch?v=${id}`);
      await sleep(5000);
      const info = await page
        .evaluate(`(() => {
          const r = window.ytInitialPlayerResponse || {};
          const offsets = (r.adPlacements || []).map((a) => { const c = a.adPlacementRenderer && a.adPlacementRenderer.config && a.adPlacementRenderer.config.adPlacementConfig; return c && c.adTimeOffset ? Number(c.adTimeOffset.offsetStartMilliseconds) : null; }).filter((x) => x !== null);
          const tracks = (((r.captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks || []).length;
          return { id: (r.videoDetails || {}).videoId, title: ((r.videoDetails || {}).title || '').slice(0, 60), seconds: Number((r.videoDetails || {}).lengthSeconds || 0), adOffsetsMs: offsets, captionTracks: tracks };
        })()`)
        .catch(() => null);
      if (!info) continue;
      console.log(JSON.stringify(info));
      found.push(info);
    }
  }
} finally {
  await browser.close();
  release();
}
const good = found.filter((v) => v.adOffsetsMs.some((o) => o > 0) && v.adOffsetsMs.includes(-1) === false);
console.log('\nwith mid-roll breaks:', JSON.stringify(found.filter((v) => v.adOffsetsMs.some((o) => o > 0)).map((v) => ({ id: v.id, breaks: v.adOffsetsMs.length, captions: v.captionTracks, seconds: v.seconds }))));
console.log('with a break at the end (offset -1):', JSON.stringify(found.filter((v) => v.adOffsetsMs.includes(-1)).map((v) => v.id)));
void good;
