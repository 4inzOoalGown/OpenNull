import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHORTCUTS, acceleratorFromInput, matchShortcut, parseBookmarksHtml, parseChromiumBookmarks, serializeBookmarksHtml, translate, resolveLanguage } from '@browser/shared';
import { ALL_STRINGS } from '@browser/ui/strings';

const key = (k: string, mods: Partial<{ control: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}) => ({ key: k, control: false, alt: false, shift: false, meta: false, ...mods });

describe('keyboard shortcuts', () => {
  it('matches common browser shortcuts', () => {
    expect(matchShortcut(key('t', { control: true }))).toBe('new-tab');
    expect(matchShortcut(key('T', { control: true, shift: true }))).toBe('reopen-tab');
    expect(matchShortcut(key('Tab', { control: true }))).toBe('next-tab');
    expect(matchShortcut(key('ArrowLeft', { alt: true }))).toBe('back');
    expect(matchShortcut(key('F5'))).toBe('reload-f5');
    expect(matchShortcut(key('+', { control: true, shift: true }))).toBe('zoom-in');
    expect(matchShortcut(key('9', { control: true }))).toBe('tab-9');
    expect(matchShortcut(key('t'))).toBeNull();
    expect(matchShortcut(key('a', { control: true }))).toBeNull();
  });
  it('uses the command key on macOS', () => {
    expect(acceleratorFromInput(key('t', { meta: true }), true)).toBe('Ctrl+T');
    expect(matchShortcut(key('t', { control: true }), true)).toBeNull();
  });
  it('has no duplicate accelerators', () => {
    const seen = new Set<string>();
    for (const s of SHORTCUTS) {
      expect(seen.has(s.accelerator), s.accelerator).toBe(false);
      seen.add(s.accelerator);
    }
  });
});

describe('bookmark import / export', () => {
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3 ADD_DATE="1">Work &amp; Tools</H3>
  <DL><p>
    <DT><A HREF="https://example.com/a?x=1&amp;y=2" ADD_DATE="2">Example &lt;A&gt;</A>
    <DT><A HREF="javascript:alert(1)">Bookmarklet</A>
    <DT><H3>Nested</H3>
    <DL><p>
      <DT><A HREF="http://nested.example/">Nested link</A>
    </DL><p>
  </DL><p>
  <DT><A HREF="https://top.example/">Top</A>
</DL><p>`;
  it('parses folders, links and entities and drops non-web links', () => {
    const tree = parseBookmarksHtml(html);
    expect(tree).toHaveLength(2);
    expect(tree[0]).toMatchObject({ type: 'folder', title: 'Work & Tools' });
    expect(tree[0]!.children).toHaveLength(2);
    expect(tree[0]!.children![0]).toEqual({ type: 'url', title: 'Example <A>', url: 'https://example.com/a?x=1&y=2' });
    expect(tree[0]!.children![1]!.children![0]!.url).toBe('http://nested.example/');
    expect(tree[1]).toEqual({ type: 'url', title: 'Top', url: 'https://top.example/' });
    expect(JSON.stringify(tree)).not.toContain('javascript:');
  });
  it('round-trips through the serializer with escaping', () => {
    const tree = [{ type: 'folder' as const, title: 'A "quoted" <folder>', children: [{ type: 'url' as const, title: 'x & y', url: 'https://e.example/?a=1&b="2"' }] }];
    const out = serializeBookmarksHtml(tree);
    expect(out).not.toContain('<folder>');
    expect(parseBookmarksHtml(out)).toEqual(tree);
  });
  it('respects the item limit', () => {
    const many = `<DL>${'<DT><A HREF="https://e.example/">x</A>'.repeat(50)}</DL>`;
    expect(parseBookmarksHtml(many, 10)).toHaveLength(10);
  });
  it('reads Chromium bookmark JSON', () => {
    const json = { roots: { bookmark_bar: { type: 'folder', name: 'Bar', children: [{ type: 'url', name: 'A', url: 'https://a.example/' }, { type: 'url', name: 'JS', url: 'javascript:1' }] }, other: { type: 'folder', name: 'Other', children: [] } } };
    expect(parseChromiumBookmarks(json)).toEqual([{ type: 'url', title: 'A', url: 'https://a.example/' }]);
    expect(parseChromiumBookmarks(null)).toEqual([]);
    expect(parseChromiumBookmarks({ roots: 5 })).toEqual([]);
  });
});

describe('translations', () => {
  const uiDir = join(__dirname, '../../packages/ui/src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name) && !name.startsWith('strings')) files.push(full);
    }
  };
  walk(uiDir);
  const source = files.map((f) => readFileSync(f, 'utf8')).join('\n');

  it('every literal key used by the UI exists', () => {
    const used = new Set<string>();
    for (const m of source.matchAll(/\bt\('([a-zA-Z0-9_.-]+)'/g)) used.add(m[1]!);
    expect(used.size).toBeGreaterThan(150);
    const missing = [...used].filter((k) => !(k in ALL_STRINGS));
    expect(missing).toEqual([]);
  });
  it('every dynamic key prefix has entries', () => {
    const prefixes = new Set<string>();
    for (const m of source.matchAll(/\bt\(`([a-zA-Z0-9_.-]+)\$\{/g)) prefixes.add(m[1]!);
    expect(prefixes.size).toBeGreaterThan(10);
    for (const prefix of prefixes) expect(Object.keys(ALL_STRINGS).some((k) => k.startsWith(prefix)), prefix).toBe(true);
  });
  it('both languages are filled in', () => {
    const empty = Object.entries(ALL_STRINGS).filter(([k, [de, en]]) => k !== 'inter.certificate.proceed' && (!de.trim() || !en.trim())).map(([k]) => k);
    expect(empty).toEqual([]);
  });
  it('substitutes placeholders and resolves the language', () => {
    expect(translate(ALL_STRINGS, 'en', 'find.count', { active: 2, total: 9 })).toBe('2 of 9');
    expect(translate(ALL_STRINGS, 'de', 'no.such.key')).toBe('no.such.key');
    expect(resolveLanguage('system', 'de-CH')).toBe('de');
    expect(resolveLanguage('system', 'fr-FR')).toBe('en');
    expect(resolveLanguage('en', 'de-DE')).toBe('en');
  });
});
