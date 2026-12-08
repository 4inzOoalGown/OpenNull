import { describe, expect, it } from 'vitest';
import { displayUrl, internalUrl, isAllowedSessionUrl, isLocalOrPrivateHost, resolveAddressInput } from '@browser/shared';

const SEARCH = 'https://search.example/?q=%s';
const resolve = (input: string) => resolveAddressInput(input, SEARCH);

describe('resolveAddressInput', () => {
  it('treats host names as URLs and tries HTTPS first', () => {
    expect(resolve('example.com')).toEqual({ kind: 'url', url: 'https://example.com/', schemeAdded: true });
    expect(resolve('sub.example.co.uk/path?x=1').url).toBe('https://sub.example.co.uk/path?x=1');
    expect(resolve('  example.com  ').url).toBe('https://example.com/');
  });
  it('uses plain HTTP for local and private hosts', () => {
    expect(resolve('localhost:3000').url).toBe('http://localhost:3000/');
    expect(resolve('192.168.1.1').url).toBe('http://192.168.1.1/');
    expect(resolve('app.localhost:8080/x').url).toBe('http://app.localhost:8080/x');
  });
  it('keeps explicit schemes', () => {
    expect(resolve('http://example.com/a')).toEqual({ kind: 'url', url: 'http://example.com/a', schemeAdded: false });
    expect(resolve('https://example.com').schemeAdded).toBe(false);
    expect(resolve(internalUrl('settings')).kind).toBe('url');
  });
  it('searches for everything else, without adding parameters', () => {
    expect(resolve('how to bake bread')).toEqual({ kind: 'search', url: 'https://search.example/?q=how%20to%20bake%20bread', schemeAdded: false });
    expect(resolve('singleword').kind).toBe('search');
    expect(resolve('c++ & rust?').url).toBe(`https://search.example/?q=${encodeURIComponent('c++ & rust?')}`);
  });
  it('never turns dangerous schemes into navigations', () => {
    for (const input of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'chrome://settings', 'ms-msdt:/id']) {
      expect(resolve(input).kind, input).toBe('search');
    }
  });
  it('handles empty input', () => {
    expect(resolve('   ').url).toBe('about:blank');
  });
});

describe('host classification', () => {
  it('recognises local and private hosts', () => {
    for (const host of ['localhost', 'a.localhost', '127.0.0.1', '10.1.2.3', '192.168.0.10', '172.16.5.5', '169.254.1.1', 'printer', 'nas.local', '::1', '[::1]', 'fe80::1']) {
      expect(isLocalOrPrivateHost(host), host).toBe(true);
    }
  });
  it('treats public hosts as public', () => {
    for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '193.168.1.1', 'fcbarcelona.com', 'fd.example.org', '2001:db8::1']) {
      expect(isLocalOrPrivateHost(host), host).toBe(false);
    }
  });
});

describe('misc url helpers', () => {
  it('hides the new-tab URL in the address bar', () => {
    expect(displayUrl(internalUrl('newtab'))).toBe('');
    expect(displayUrl('https://example.com/')).toBe('https://example.com/');
  });
  it('restores only safe URLs from a saved session', () => {
    expect(isAllowedSessionUrl('https://example.com/')).toBe(true);
    expect(isAllowedSessionUrl(internalUrl('settings'))).toBe(true);
    expect(isAllowedSessionUrl(internalUrl('interstitial'))).toBe(false);
    expect(isAllowedSessionUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedSessionUrl('data:text/html,x')).toBe(false);
  });
});
