/** Import/export of the Netscape bookmark file format used by all major browsers. */
export interface BookmarkTreeNode {
  type: 'folder' | 'url';
  title: string;
  url?: string;
  children?: BookmarkTreeNode[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const decode = (text: string): string =>
  text
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
      const lower = name.toLowerCase();
      if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 0xfffd);
      if (lower.startsWith('#') && lower !== '#39') return String.fromCodePoint(parseInt(lower.slice(1), 10) || 0xfffd);
      return ENTITIES[lower] ?? match;
    })
    .trim();
const encode = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Only web links are imported – javascript: bookmarklets and other schemes are dropped. */
const isImportableUrl = (url: string): boolean => /^https?:\/\//i.test(url) && url.length <= 4096;

export function parseBookmarksHtml(html: string, maxItems = 20_000): BookmarkTreeNode[] {
  const root: BookmarkTreeNode = { type: 'folder', title: '', children: [] };
  const stack: BookmarkTreeNode[] = [root];
  let pendingFolder: BookmarkTreeNode | null = null;
  let count = 0;
  const token = /<h3[^>]*>([\s\S]*?)<\/h3>|<a\s[^>]*?href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>|<dl[^>]*>|<\/dl>/gi;
  for (let m = token.exec(html); m !== null && count < maxItems; m = token.exec(html)) {
    const tag = m[0].slice(0, 4).toLowerCase();
    const current = stack[stack.length - 1]!;
    if (tag.startsWith('<h3')) {
      pendingFolder = { type: 'folder', title: decode(m[1] ?? '').slice(0, 300) || 'Folder', children: [] };
      current.children!.push(pendingFolder);
      count += 1;
    } else if (tag.startsWith('<a')) {
      const url = decode(m[2] ?? '');
      if (isImportableUrl(url)) {
        current.children!.push({ type: 'url', title: decode(m[3] ?? '').slice(0, 300) || url, url });
        count += 1;
      }
    } else if (tag.startsWith('<dl')) {
      if (pendingFolder) {
        stack.push(pendingFolder);
        pendingFolder = null;
      } else if (stack.length > 1 || root.children!.length > 0) {
        // Stray <DL> without heading – keep nesting balanced.
        stack.push(current);
      }
    } else if (stack.length > 1) {
      stack.pop();
    }
  }
  return root.children!;
}

export function serializeBookmarksHtml(nodes: BookmarkTreeNode[]): string {
  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- This is an automatically generated file. -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ];
  const walk = (list: BookmarkTreeNode[], depth: number) => {
    const pad = '    '.repeat(depth);
    for (const node of list) {
      if (node.type === 'folder') {
        lines.push(`${pad}<DT><H3>${encode(node.title)}</H3>`, `${pad}<DL><p>`);
        walk(node.children ?? [], depth + 1);
        lines.push(`${pad}</DL><p>`);
      } else if (node.url) {
        lines.push(`${pad}<DT><A HREF="${encode(node.url)}">${encode(node.title)}</A>`);
      }
    }
  };
  walk(nodes, 1);
  lines.push('</DL><p>', '');
  return lines.join('\n');
}

/** Converts the JSON "Bookmarks" file of Chromium-based browsers (Chrome, Edge, Brave). */
export function parseChromiumBookmarks(json: unknown, maxItems = 20_000): BookmarkTreeNode[] {
  let count = 0;
  const convert = (node: unknown, depth: number): BookmarkTreeNode | null => {
    if (typeof node !== 'object' || node === null || depth > 50 || count >= maxItems) return null;
    const { type, name, url, children } = node as { type?: unknown; name?: unknown; url?: unknown; children?: unknown };
    const title = typeof name === 'string' ? name.slice(0, 300) : '';
    if (type === 'url' && typeof url === 'string' && isImportableUrl(url)) {
      count += 1;
      return { type: 'url', title: title || url, url };
    }
    if (type === 'folder' && Array.isArray(children)) {
      count += 1;
      return { type: 'folder', title: title || 'Folder', children: children.map((c) => convert(c, depth + 1)).filter((c): c is BookmarkTreeNode => c !== null) };
    }
    return null;
  };
  const roots = (json as { roots?: Record<string, unknown> } | null)?.roots;
  if (typeof roots !== 'object' || roots === null) return [];
  const out: BookmarkTreeNode[] = [];
  for (const key of ['bookmark_bar', 'other', 'synced']) {
    const converted = convert(roots[key], 0);
    if (converted?.children?.length) out.push(...(key === 'bookmark_bar' ? converted.children : [converted]));
  }
  return out;
}
