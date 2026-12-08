// What each browser tells web pages about video decoding (YouTube chooses codec and resolution from
// this), and – for Chromium browsers – which decoders the GPU process actually offers.
//   node scripts/compare/media-caps.mjs --browsers opennull,brave,edge,firefox [--out file.json]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { browserCatalog, launch, sleep } from './lib.mjs';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
};
const browsers = arg('--browsers', 'opennull,brave,edge,firefox').split(',');
const out = arg('--out', null);
const catalog = browserCatalog(arg('--portable', join(tmpdir(), 'on-browsers')));

const CONFIGS = [
  ['avc1.640028', 1920, 1080, 30], ['avc1.640028', 1920, 1080, 60],
  ['vp09.00.40.08', 1920, 1080, 30], ['vp09.00.40.08', 1920, 1080, 60], ['vp09.00.50.08', 2560, 1440, 60], ['vp09.00.51.08', 3840, 2160, 60],
  ['vp09.02.51.10.01.09.16.09.00', 3840, 2160, 60],
  ['av01.0.08M.08', 1920, 1080, 30], ['av01.0.09M.08', 1920, 1080, 60], ['av01.0.12M.08', 2560, 1440, 60], ['av01.0.13M.08', 3840, 2160, 60],
  ['av01.0.13M.10.0.110.09.16.09.0', 3840, 2160, 60],
];
const PAGE = `(async () => {
  const configs = ${JSON.stringify(CONFIGS)};
  const rows = [];
  for (const [codec, width, height, framerate] of configs) {
    const contentType = 'video/' + (codec.startsWith('avc1') ? 'mp4' : codec.startsWith('av01') ? 'mp4' : 'webm') + '; codecs="' + codec + '"';
    let info = null;
    try {
      const r = await navigator.mediaCapabilities.decodingInfo({ type: 'media-source', video: { contentType, width, height, bitrate: 8000000, framerate } });
      info = { supported: r.supported, smooth: r.smooth, powerEfficient: r.powerEfficient };
    } catch (e) { info = { error: String(e.message || e) }; }
    rows.push({ codec, size: width + 'x' + height + '@' + framerate, mse: window.MediaSource ? MediaSource.isTypeSupported(contentType) : null, ...info });
  }
  return { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency, devicePixelRatio, screen: screen.width + 'x' + screen.height, rows };
})()`;

const report = { date: new Date().toISOString(), browsers: {} };
for (const id of browsers) {
  const spec = catalog[id];
  const entry = { label: spec.label };
  report.browsers[id] = entry;
  let browser;
  try {
    browser = await launch(spec, { url: 'https://example.com/' });
    await sleep(3000);
    entry.page = await browser.page.evaluate(PAGE);
    if (spec.kind === 'cdp') {
      // Browser-level call: GPU feature status and the decoders the GPU process reports.
      const info = await browser.page.connection.send('SystemInfo.getInfo').catch((e) => ({ error: e.message }));
      entry.gpu = info.gpu
        ? {
            devices: (info.gpu.devices || []).map((d) => `${d.vendorString || d.vendorId} ${d.deviceString || d.deviceId} ${d.driverVersion}`),
            featureStatus: Object.fromEntries(Object.entries(info.gpu.featureStatus || {}).filter(([k]) => /video|gpu_compositing|webgl$|rasterization|vulkan|skia/.test(k))),
            videoDecoding: (info.gpu.videoDecoding || []).map((d) => `${d.profile} up to ${d.maxResolution.width}x${d.maxResolution.height}`),
          }
        : info;
    }
    console.log(`\n=== ${spec.label}`);
    for (const r of entry.page.rows) console.log(`  ${r.codec.padEnd(32)} ${r.size.padEnd(16)} mse=${r.mse} supported=${r.supported} smooth=${r.smooth} powerEfficient=${r.powerEfficient}${r.error ? ' ' + r.error : ''}`);
    if (entry.gpu) console.log(`  GPU: ${JSON.stringify(entry.gpu.featureStatus)}\n  decoders: ${(entry.gpu.videoDecoding || []).join('; ').slice(0, 600)}`);
  } catch (error) {
    entry.error = error.message;
    console.log(`=== ${id}: FAILED ${error.message}`);
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
if (out) writeFileSync(out, JSON.stringify(report, null, 1));
