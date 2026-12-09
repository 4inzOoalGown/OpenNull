import { describe, expect, it } from 'vitest';
// @ts-expect-error – plain ES module script without type declarations
import { TOR_BUNDLE, readTar } from '../../scripts/fetch-tor.mjs';

/** One ustar entry (header + data padded to 512 bytes). */
function entry(name: string, data: string, type = '0'): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write(data.length.toString(8).padStart(11, '0'), 124, 'ascii');
  header.write(type, 156, 'ascii');
  const body = Buffer.alloc(Math.ceil(data.length / 512) * 512);
  body.write(data);
  return Buffer.concat([header, body]);
}

describe('Tor bundle fetcher', () => {
  it('pins an official download by SHA-256', () => {
    expect(TOR_BUNDLE.url).toBe(`https://dist.torproject.org/torbrowser/${TOR_BUNDLE.version}/${TOR_BUNDLE.file}`);
    expect(TOR_BUNDLE.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads regular files from a tar archive and skips directories', () => {
    const archive = Buffer.concat([entry('tor/', '', '5'), entry('tor/tor.exe', 'MZ'.repeat(300)), entry('data/geoip', 'x'), Buffer.alloc(1024)]);
    const files = readTar(archive) as Map<string, Buffer>;
    expect([...files.keys()]).toEqual(['tor/tor.exe', 'data/geoip']);
    expect(files.get('tor/tor.exe')!.length).toBe(600);
  });
});

