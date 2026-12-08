/**
 * Compact matcher for malware / phishing blocklists.
 *
 * Those lists consist almost entirely of rules of the form
 *     ||host^$all            (block the host and its subdomains)
 *     ||host/path^$all       (block URLs below that path)
 * A general filter engine needs about 20 MB for 150,000 such rules. This matcher
 * stores two independent 32-bit hashes per rule (8 bytes) in sorted arrays and
 * answers with a binary search. A false positive needs a 64-bit collision.
 *
 * Lines the matcher does not understand are returned by `build` so the caller
 * can hand them to the general engine – nothing is silently dropped.
 */

const MAGIC = 0x4f4e424c; // "ONBL"
const FORMAT = 1;
const SIMPLE_RULE = /^\|\|([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)((?:[:/][^\s^$*|]*)?)\^(?:\$(all|doc|document|popup(?:,doc(?:ument)?)?|doc(?:ument)?,popup))?$/;

const H1_SEED = 0x811c9dc5;
const H2_SEED = 0x9747b28c;
const step1 = (h: number, c: number): number => Math.imul(h ^ c, 0x01000193);
const step2 = (h: number, c: number): number => {
  h = Math.imul(h ^ c, 0x5bd1e995);
  return h ^ (h >>> 13);
};

function hashString(text: string, h1 = H1_SEED, h2 = H2_SEED): [number, number] {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = step1(h1, c);
    h2 = step2(h2, c);
  }
  return [h1 >>> 0, h2 >>> 0];
}

/** ABP separator: anything but a letter, a digit or one of "_-.%". */
function isSeparator(c: number): boolean {
  return !((c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 45 || c === 46 || c === 37);
}

function toSortedPairs(keys: [number, number][]): Uint32Array {
  keys.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Uint32Array(keys.length * 2);
  let n = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (i > 0 && keys[i - 1]![0] === key[0] && keys[i - 1]![1] === key[1]) continue;
    out[n++] = key[0];
    out[n++] = key[1];
  }
  return out.subarray(0, n);
}

function contains(pairs: Uint32Array, h1: number, h2: number): boolean {
  let low = 0;
  let high = (pairs.length >>> 1) - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const a = pairs[mid * 2]!;
    if (a < h1) low = mid + 1;
    else if (a > h1) high = mid - 1;
    else {
      const b = pairs[mid * 2 + 1]!;
      if (b === h2) return true;
      if (b < h2) low = mid + 1;
      else high = mid - 1;
    }
  }
  return false;
}

export interface BlocklistPart {
  /** Rule lines that need a general filter engine (wildcards, options, cosmetic rules …). */
  remaining: string[];
  /** Rules taken over by the compact matcher. */
  rules: number;
}

export interface BlocklistBuild extends BlocklistPart {
  blocklist: CompactBlocklist;
}

export class CompactBlocklist {
  private constructor(
    /** hash(host) of rules without path. */
    private readonly hosts: Uint32Array,
    /** hash(host) of hosts that have at least one path rule. */
    private readonly pathHosts: Uint32Array,
    /** hash(host + path) of path rules. */
    private readonly paths: Uint32Array,
  ) {}

  static empty(): CompactBlocklist {
    return new CompactBlocklist(new Uint32Array(0), new Uint32Array(0), new Uint32Array(0));
  }

  static build(text: string): BlocklistBuild {
    const { blocklist, parts } = CompactBlocklist.buildMany([text]);
    return { blocklist, ...parts[0]! };
  }

  /** One matcher for several lists; `parts[i]` reports what happened to `texts[i]`. */
  static buildMany(texts: readonly string[]): { blocklist: CompactBlocklist; parts: BlocklistPart[] } {
    const hosts: [number, number][] = [];
    const pathHosts: [number, number][] = [];
    const paths: [number, number][] = [];
    const parts: BlocklistPart[] = [];
    for (const text of texts) {
      const remaining: string[] = [];
      let rules = 0;
      let start = 0;
      while (start < text.length) {
        let end = text.indexOf('\n', start);
        if (end === -1) end = text.length;
        let line = text.slice(start, end);
        start = end + 1;
        line = line.trim();
        if (line === '' || line.charCodeAt(0) === 33 /* ! */ || line.charCodeAt(0) === 91 /* [ */) continue;
        const match = SIMPLE_RULE.exec(line.toLowerCase());
        if (!match) {
          remaining.push(line);
          continue;
        }
        rules += 1;
        const host = match[1]!;
        const rest = match[2]!;
        if (rest === '' || rest === '/') {
          hosts.push(hashString(host));
        } else {
          pathHosts.push(hashString(host));
          paths.push(hashString(host + rest));
        }
      }
      parts.push({ remaining, rules });
    }
    return { blocklist: new CompactBlocklist(toSortedPairs(hosts), toSortedPairs(pathHosts), toSortedPairs(paths)), parts };
  }

  get size(): number {
    return (this.hosts.length + this.paths.length) >>> 1;
  }

  /** True when the URL is covered by a rule. Works for http(s) and ws(s) URLs. */
  match(url: string): boolean {
    if (this.hosts.length === 0 && this.paths.length === 0) return false;
    const schemeEnd = url.indexOf('://');
    if (schemeEnd === -1) return false;
    let hostEnd = url.length;
    for (let i = schemeEnd + 3; i < url.length; i++) {
      const c = url.charCodeAt(i);
      if (c === 47 /* / */ || c === 63 /* ? */ || c === 35 /* # */) {
        hostEnd = i;
        break;
      }
    }
    let authority = url.slice(schemeEnd + 3, hostEnd).toLowerCase();
    const at = authority.lastIndexOf('@');
    if (at !== -1) authority = authority.slice(at + 1);
    let host = authority;
    let port = '';
    const colon = authority.lastIndexOf(':');
    if (colon !== -1 && !authority.endsWith(']')) {
      host = authority.slice(0, colon);
      port = authority.slice(colon);
    }
    if (host.endsWith('.')) host = host.slice(0, -1);
    if (host === '') return false;
    let rest: string | null = null;

    // Every label boundary: "a.b.example.com" → itself, "b.example.com", "example.com", "com".
    for (let offset = 0; offset !== -1 && offset < host.length; ) {
      const suffix = offset === 0 ? host : host.slice(offset);
      const [h1, h2] = hashString(suffix);
      if (contains(this.hosts, h1, h2)) return true;
      if (this.paths.length > 0 && contains(this.pathHosts, h1, h2)) {
        if (rest === null) {
          const hash = url.indexOf('#', hostEnd);
          rest = (port + url.slice(hostEnd, hash === -1 ? url.length : hash)).toLowerCase();
        }
        // Continue hashing from the state after the host; test at every position where "^" could match.
        let a = h1;
        let b = h2;
        for (let i = 0; i <= rest.length; i++) {
          const c = i < rest.length ? rest.charCodeAt(i) : -1;
          if (i > 0 && (c === -1 || isSeparator(c)) && contains(this.paths, a >>> 0, b >>> 0)) return true;
          if (c === -1) break;
          a = step1(a, c);
          b = step2(b, c);
        }
      }
      const dot = host.indexOf('.', offset);
      offset = dot === -1 ? -1 : dot + 1;
    }
    return false;
  }

  serialize(): Uint8Array {
    const header = new Uint32Array([MAGIC, FORMAT, this.hosts.length, this.pathHosts.length, this.paths.length]);
    const out = new Uint8Array((header.length + this.hosts.length + this.pathHosts.length + this.paths.length) * 4);
    let offset = 0;
    for (const part of [header, this.hosts, this.pathHosts, this.paths]) {
      out.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), offset);
      offset += part.byteLength;
    }
    return out;
  }

  /** Throws on anything that is not a complete, well-formed blocklist of the current format. */
  static deserialize(bytes: Uint8Array): CompactBlocklist {
    if (bytes.byteLength < 20 || bytes.byteLength % 4 !== 0) throw new Error('blocklist: truncated data');
    // Copy into an aligned buffer (file buffers may start at an odd offset).
    const words = new Uint32Array(bytes.byteLength / 4);
    new Uint8Array(words.buffer).set(bytes);
    if (words[0] !== MAGIC || words[1] !== FORMAT) throw new Error('blocklist: unknown format');
    const [, , hosts = 0, pathHosts = 0, paths = 0] = words;
    if (hosts % 2 !== 0 || pathHosts % 2 !== 0 || paths % 2 !== 0 || 5 + hosts + pathHosts + paths !== words.length) throw new Error('blocklist: inconsistent sizes');
    return new CompactBlocklist(words.subarray(5, 5 + hosts), words.subarray(5 + hosts, 5 + hosts + pathHosts), words.subarray(5 + hosts + pathHosts));
  }
}
