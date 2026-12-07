export interface SearchEngine {
  id: string;
  name: string;
  /** Search URL with %s placeholder. */
  url: string;
  /** Optional suggestion endpoint with %s placeholder, OpenSearch JSON format. */
  suggestUrl?: string;
  builtin?: boolean;
}

/** Templates are used verbatim – no affiliate or tracking parameters are added. */
export const BUILTIN_SEARCH_ENGINES: readonly SearchEngine[] = [
  { id: 'duckduckgo', name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s', suggestUrl: 'https://duckduckgo.com/ac/?q=%s&type=list', builtin: true },
  { id: 'brave', name: 'Brave Search', url: 'https://search.brave.com/search?q=%s', suggestUrl: 'https://search.brave.com/api/suggest?q=%s', builtin: true },
  { id: 'startpage', name: 'Startpage', url: 'https://www.startpage.com/sp/search?query=%s', builtin: true },
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s', suggestUrl: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s', builtin: true },
  { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s', suggestUrl: 'https://api.bing.com/osjson.aspx?query=%s', builtin: true },
];

export function isValidSearchTemplate(url: string): boolean {
  if (!url.includes('%s')) return false;
  try {
    const parsed = new URL(url.replace('%s', 'test'));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
