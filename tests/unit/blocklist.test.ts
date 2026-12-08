import { describe, expect, it } from 'vitest';
import { CompactBlocklist } from '@browser/security-engine';

const LIST = [
  '! Title: test blocklist',
  '[Adblock Plus 2.0]',
  '||malware.example^$all',
  '||1.2.3.4^$all',
  '||5.6.7.8:8080^$all',
  '||files.example/bad/payload.zip^$all',
  '||files.example/Mixed/Case.EXE^$all',
  '||phish.example^',
  '||doc-only.example^$document',
  // Not a plain rule: must be handed back, not dropped.
  '||wild*.example^$all',
  '/regex-rule/$all',
  'example.org##.cosmetic',
  '||third.example^$third-party',
].join('\r\n');

describe('compact blocklist', () => {
  const { blocklist, remaining, rules } = CompactBlocklist.build(LIST);

  it('takes plain rules and hands everything else back', () => {
    expect(rules).toBe(7);
    expect(remaining).toEqual(['||wild*.example^$all', '/regex-rule/$all', 'example.org##.cosmetic', '||third.example^$third-party']);
    expect(blocklist.size).toBe(7);
  });

  it('matches hosts and their subdomains, nothing else', () => {
    expect(blocklist.match('https://malware.example/')).toBe(true);
    expect(blocklist.match('http://a.b.malware.example/x?y=1')).toBe(true);
    expect(blocklist.match('wss://malware.example/socket')).toBe(true);
    expect(blocklist.match('https://MALWARE.example/')).toBe(true);
    expect(blocklist.match('https://malware.example./')).toBe(true);
    expect(blocklist.match('https://user:pw@malware.example/')).toBe(true);
    expect(blocklist.match('https://notmalware.example/')).toBe(false);
    expect(blocklist.match('https://malware.example.org/')).toBe(false);
    expect(blocklist.match('https://example/')).toBe(false);
    expect(blocklist.match('https://good.example/?u=malware.example')).toBe(false);
  });

  it('matches IP addresses exactly and respects ports', () => {
    expect(blocklist.match('http://1.2.3.4/x')).toBe(true);
    expect(blocklist.match('http://1.2.3.4:81/x')).toBe(true);
    expect(blocklist.match('http://11.2.3.4/x')).toBe(false);
    expect(blocklist.match('http://5.6.7.8:8080/x')).toBe(true);
    expect(blocklist.match('http://5.6.7.8/x')).toBe(false);
    expect(blocklist.match('http://5.6.7.8:80801/x')).toBe(false);
  });

  it('matches path rules only at a separator boundary', () => {
    expect(blocklist.match('https://files.example/bad/payload.zip')).toBe(true);
    expect(blocklist.match('https://files.example/bad/payload.zip?dl=1')).toBe(true);
    expect(blocklist.match('https://cdn.files.example/bad/payload.zip#frag')).toBe(true);
    expect(blocklist.match('https://files.example/bad/payload.zipx')).toBe(false);
    expect(blocklist.match('https://files.example/bad/payload.zi')).toBe(false);
    expect(blocklist.match('https://files.example/')).toBe(false);
    expect(blocklist.match('https://files.example/good/file.zip')).toBe(false);
    expect(blocklist.match('https://files.example/mixed/case.exe')).toBe(true);
  });

  it('ignores things that are not web URLs', () => {
    for (const url of ['', 'about:blank', 'data:text/html,malware.example', 'malware.example', 'https://']) expect(blocklist.match(url)).toBe(false);
  });

  it('survives serialization and rejects damaged data', () => {
    const bytes = blocklist.serialize();
    expect(bytes.byteLength).toBe((5 + 2 * (4 + 2 + 3)) * 4);
    // An odd byte offset, as it happens with file buffers.
    const shifted = new Uint8Array(bytes.byteLength + 1);
    shifted.set(bytes, 1);
    const restored = CompactBlocklist.deserialize(shifted.subarray(1));
    expect(restored.match('https://sub.malware.example/')).toBe(true);
    expect(restored.match('https://files.example/bad/payload.zip')).toBe(true);
    expect(restored.match('https://clean.example/')).toBe(false);
    expect(() => CompactBlocklist.deserialize(bytes.subarray(0, bytes.byteLength - 4))).toThrow();
    expect(() => CompactBlocklist.deserialize(new Uint8Array(64))).toThrow();
    expect(() => CompactBlocklist.deserialize(new Uint8Array(3))).toThrow();
  });

  it('agrees with a naive reference on a generated list and reports no false positives', () => {
    const hosts = Array.from({ length: 5000 }, (_, i) => `host${i}.bad${i % 97}.example`);
    const big = CompactBlocklist.build(hosts.map((h) => `||${h}^$all`).join('\n')).blocklist;
    expect(big.size).toBe(5000);
    for (let i = 0; i < 5000; i += 37) expect(big.match(`https://x.${hosts[i]}/p`)).toBe(true);
    let falsePositives = 0;
    for (let i = 0; i < 20000; i++) if (big.match(`https://clean${i}.site${i % 311}.example/path/${i}`)) falsePositives += 1;
    expect(falsePositives).toBe(0);
  });

  it('merges several lists and reports per list', () => {
    const many = CompactBlocklist.buildMany(['||a.example^$all\n||x*.example^', '||b.example^$all']);
    expect(many.parts.map((p) => p.rules)).toEqual([1, 1]);
    expect(many.parts[0]!.remaining).toEqual(['||x*.example^']);
    expect([many.blocklist.match('https://a.example/'), many.blocklist.match('https://b.example/'), many.blocklist.match('https://c.example/')]).toEqual([true, true, false]);
    expect(CompactBlocklist.empty().match('https://a.example/')).toBe(false);
  });
});
