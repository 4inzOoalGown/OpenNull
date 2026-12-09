// Fetches the official Tor Expert Bundle for OpenNull Onion and unpacks the parts the browser uses
// into apps/desktop/vendor/tor (packaged as resources/tor):
//   tor/tor.exe, data/geoip, data/geoip6, docs/*.txt (licences)
// Pluggable transports are left out: bridges are not supported yet (docs/ONION.md).
//
// The download is accepted only if its SHA-256 equals the pinned value below. The pin was set after
// checking the OpenPGP signature (.asc) with the Tor Browser Developers signing key
// EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87 9329 8290 – see docs/ONION.md, "Updating Tor".
//
//   node scripts/fetch-tor.mjs
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const TOR_BUNDLE = {
  version: '16.0.4',
  tor: '0.4.9.18',
  file: 'tor-expert-bundle-windows-x86_64-16.0.4.tar.gz',
  url: 'https://dist.torproject.org/torbrowser/16.0.4/tor-expert-bundle-windows-x86_64-16.0.4.tar.gz',
  sha256: 'a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9',
};
// Licences of tor and of the libraries built into tor.exe; not those of the pluggable transports (not shipped).
const WANTED = /^(tor\/tor\.exe|data\/geoip6?|docs\/(tor|openssl|libevent|zlib)\.txt)$/;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = join(root, '.cache', 'tor');
const target = join(root, 'apps', 'desktop', 'vendor', 'tor');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Minimal reader for the ustar archives the Tor Project publishes (regular files only). */
export function readTar(archive) {
  const files = new Map();
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
    const name = field(0, 100);
    const prefix = field(345, 155);
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const fullName = prefix ? `${prefix}/${name}` : name;
    offset += 512;
    if (type === '0' || type === '\0') files.set(fullName, archive.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}

async function download() {
  const cached = join(cacheDir, TOR_BUNDLE.file);
  if (existsSync(cached) && sha256(readFileSync(cached)) === TOR_BUNDLE.sha256) return readFileSync(cached);
  console.log(`downloading ${TOR_BUNDLE.url}`);
  const response = await fetch(TOR_BUNDLE.url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  const actual = sha256(data);
  if (actual !== TOR_BUNDLE.sha256) throw new Error(`SHA-256 mismatch for ${TOR_BUNDLE.file}: expected ${TOR_BUNDLE.sha256}, got ${actual} – refusing to use it`);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cached, data);
  return data;
}

async function main() {
  const marker = join(target, 'BUNDLE.json');
  if (existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).sha256 === TOR_BUNDLE.sha256 && existsSync(join(target, 'tor', 'tor.exe'))) {
    console.log(`Tor ${TOR_BUNDLE.tor} (Expert Bundle ${TOR_BUNDLE.version}) already in place`);
    return;
  }
  const files = readTar(gunzipSync(await download()));
  rmSync(target, { recursive: true, force: true });
  let count = 0;
  for (const [name, data] of files) {
    if (!WANTED.test(name)) continue;
    const path = join(target, ...name.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    count += 1;
  }
  if (!existsSync(join(target, 'tor', 'tor.exe'))) throw new Error('tor.exe missing from the bundle');
  writeFileSync(marker, `${JSON.stringify({ ...TOR_BUNDLE, files: count }, null, 2)}\n`);
  console.log(`Tor ${TOR_BUNDLE.tor} (Expert Bundle ${TOR_BUNDLE.version}): ${count} files in apps/desktop/vendor/tor`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
