// The measurement tools decide what the reports say, so their arithmetic and parsing are tested too.
import { describe, expect, it } from 'vitest';
// @ts-expect-error – plain ES modules of the measurement scripts, without type declarations
import { shuffled, statistics } from '../../scripts/compare/stats.mjs';
// @ts-expect-error – see above
import { describeUmp, protoFields, readUmpVarint } from '../../scripts/compare/ump.mjs';
// @ts-expect-error – see above
import * as common from '../../scripts/compare/yt-common.mjs';

describe('statistics of the benchmark', () => {
  it('reports median, mean, nearest-rank percentiles, sample standard deviation and failures', () => {
    const values = [100, 200, 300, 400, null, 500, null];
    const s = statistics(values);
    expect(s).toMatchObject({ n: 5, attempts: 7, failures: 2, median: 300, mean: 300, min: 100, max: 500, p95: 500, p99: 500, sd: 158 });
    expect(s.failureRate).toBeCloseTo(2 / 7, 3);
    expect(statistics([1, 2, 3, 4]).median).toBe(3); // (2 + 3) / 2 rounded
    expect(statistics(Array.from({ length: 100 }, (_, i) => i + 1)).p95).toBe(95);
    expect(statistics([null, null])).toMatchObject({ n: 0, failures: 2, failureRate: 1 });
  });

  it('shuffles reproducibly with a seed and keeps every block', () => {
    const blocks = Array.from({ length: 30 }, (_, i) => i);
    const a = shuffled(blocks, 42);
    expect(shuffled(blocks, 42)).toEqual(a);
    expect(shuffled(blocks, 43)).not.toEqual(a);
    expect([...a].sort((x, y) => x - y)).toEqual(blocks);
  });
});

describe('streaming response reader (UMP)', () => {
  it('reads the 1- to 5-byte length prefixes', () => {
    expect(readUmpVarint(Uint8Array.from([0x05]), 0)).toEqual({ value: 5, next: 1 });
    expect(readUmpVarint(Buffer.from([0x85, 0x02]), 0)).toEqual({ value: 5 + 64 * 2, next: 2 });
    expect(readUmpVarint(Buffer.from([0xc1, 0x00, 0x01]), 0)).toEqual({ value: 1 + 32 * 256, next: 3 });
    expect(readUmpVarint(Buffer.from([0xf0, 0x10, 0x27, 0x00, 0x00]), 0)).toEqual({ value: 10000, next: 5 });
    expect(readUmpVarint(Buffer.from([0x85]), 0)).toBeNull();
  });

  it('lists parts, merges media chunks and decodes control messages', () => {
    const policy = Buffer.from([0x20, 0xdc, 0x0b]); // field 4 = 1500
    const body = Buffer.concat([Buffer.from([35, policy.length]), policy, Buffer.from([20, 1, 0]), Buffer.from([21, 2, 9, 9]), Buffer.from([21, 1, 9]), Buffer.from([22, 0])]);
    const d = describeUmp(body);
    expect(d.parts.map((p: { name: string }) => p.name)).toEqual(['NEXT_REQUEST_POLICY', 'MEDIA_HEADER', 'MEDIA', 'MEDIA_END']);
    expect(d.parts[2]).toEqual({ name: 'MEDIA', count: 2, bytes: 3 });
    expect(d.control).toEqual([{ name: 'NEXT_REQUEST_POLICY', fields: { 4: [1500] } }]);
  });

  it('reports a cut-off response instead of reading past its end', () => {
    expect(describeUmp(Buffer.from([21, 10, 1, 2])).parts).toEqual([{ name: 'MEDIA', count: 1, bytes: 10 }, { name: 'TRUNCATED', count: 1, bytes: 2 }]);
    expect(protoFields(Buffer.from([0x08]))._error).toBe('truncated');
  });
});

describe('classification of advertising on the network (MEAS-005)', () => {
  const now = Math.round(Date.now() / 1000);
  const far = now + 200 * 365 * 86400;
  const near = now + 6 * 3600;
  const req = (url: string, extra: Record<string, unknown> = {}) => ({ url, method: 'POST', blocked: null, failed: null, bytes: 0, ...extra });
  const gv = (query: string) => `https://rr1---sn-abc.googlevideo.com/videoplayback?${query}`;

  it('does not count the web app\'s probe requests as advertising media', () => {
    // As seen in Brave and OpenNull: content stream, paired probe GETs (blocked), playback tracking (blocked).
    const r = common.classifyNetwork([
      req(gv(`expire=${near}&sabr=1&rn=1`), { bytes: 128 }), req(gv(`expire=${near}&sabr=1&rn=2`), { bytes: 1_400_000 }),
      req(gv(`expire=${far}&itag=18&ctier=L`), { method: 'GET', blocked: 'client', failed: 'net::ERR_BLOCKED_BY_CLIENT' }),
      req(gv(`expire=${far}&itag=18`), { method: 'GET', blocked: 'client', failed: 'net::ERR_BLOCKED_BY_CLIENT' }),
      req(gv(`expire=${now - 400 * 86400}&itag=18`), { method: 'GET', blocked: 'client', failed: 'net::ERR_BLOCKED_BY_CLIENT' }),
      req('https://www.youtube.com/ptracking?pltype=content', { method: 'GET', blocked: 'client', failed: 'net::ERR_BLOCKED_BY_CLIENT' }),
    ], 0);
    expect(r.category).toBe(1);
    expect(r.adMedia.requests).toBe(0);
    expect(r.probes).toEqual({ requests: 3, stopped: 3, bytes: 0 });
    expect(r.playbackTracking).toEqual({ requests: 1, stopped: 1 });
    expect(r.contentKB).toBe(Math.round(1_400_128 / 1024));
  });

  it('counts marked stream requests as advertising media, also when the probes fail on their own', () => {
    // As seen in Edge without blocker: ad stream (ctier) delivered and shown; probes aborted / host not resolved.
    const r = common.classifyNetwork([
      req(gv(`expire=${near}&sabr=1&ctier=L`), { bytes: 900_000 }),
      req(gv(`expire=${far}&itag=18&ctier=L`), { method: 'GET', failed: 'net::ERR_NAME_NOT_RESOLVED' }),
      req('https://www.youtube.com/pagead/adview?x=1', { method: 'GET', bytes: 40 }),
    ], 21.7);
    expect(r.category).toBe(5);
    expect(r.adMedia).toMatchObject({ requests: 1, stopped: 0, kB: 879 });
    expect(r.probes.requests).toBe(1);
    expect(r.callsReachedServer).toBe(1);
    // Downloaded but never shown.
    expect(common.classifyNetwork([req(gv(`expire=${near}&sabr=1&ctier=L`), { bytes: 900_000 })], 0).category).toBe(4);
    // A probe that does deliver data is treated as advertising media (never under-count).
    expect(common.classifyNetwork([req(gv(`expire=${far}&itag=18&ctier=L`), { method: 'GET', bytes: 5000 })], 0).adMedia.requests).toBe(1);
  });

  it('reports blocked advertising calls without advertising media as category 2', () => {
    const r = common.classifyNetwork([req('https://www.youtube.com/api/stats/ads?ver=2', { method: 'GET', blocked: 'client', failed: 'x' })], 0);
    expect(r.category).toBe(2);
  });
});

describe('scripts sent into the measured browsers', () => {
  it('still parse after template-literal escaping (a lost backslash turns a regex into a comment)', async () => {
    const page = { evaluate: async (expression: string) => expression };
    for (const code of [common.SAMPLER, await common.readPhases(page), await common.read(page)] as string[]) {
      expect(() => new Function(code.trim().startsWith('(') ? `return ${code}` : code)).not.toThrow();
    }
  });
});
