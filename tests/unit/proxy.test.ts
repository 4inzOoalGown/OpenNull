import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, applySettingsPatch, isProxyError, isProxyException, normalizeProxyException, normalizeProxyHost, parseProxyAddress, parseProxyExceptions, proxyRulesFor,
  sanitizeSettings, type Settings,
} from '@browser/shared';
import { ProxyService, webRtcPolicyFor } from '../../apps/desktop/src/main/proxy.js';
import type { Services } from '../../apps/desktop/src/main/services.js';

const on = (proxy: Partial<Settings['proxy']>): Settings['proxy'] => ({ ...DEFAULT_SETTINGS.proxy, enabled: true, host: 'proxy.example', ...proxy });

describe('proxy settings', () => {
  it('is off by default and cannot be on without a server', () => {
    expect(DEFAULT_SETTINGS.proxy.enabled).toBe(false);
    expect(sanitizeSettings({ proxy: { enabled: true, host: '' } }).proxy.enabled).toBe(false);
    expect(sanitizeSettings({ proxy: { enabled: true, host: 'bad host!' } }).proxy).toMatchObject({ enabled: false, host: '' });
    expect(sanitizeSettings({ proxy: { enabled: true, host: 'Proxy.Example', port: 3128, type: 'http' } }).proxy).toMatchObject({ enabled: true, host: 'proxy.example', port: 3128, type: 'http' });
  });

  it('rejects invalid types, ports and exceptions', () => {
    const s = sanitizeSettings({ proxy: { enabled: true, host: '10.64.0.1', type: 'socks4', port: 70000, exceptions: ['ok.example', 'not valid', 42, '*.sub.example', 'https://x.example/path'] } });
    expect(s.proxy.type).toBe('socks5');
    expect(s.proxy.port).toBe(65535);
    expect(s.proxy.exceptions).toEqual(['ok.example', 'sub.example', 'x.example']);
    expect(applySettingsPatch(s, { proxy: { port: 0 } }).proxy.port).toBe(1);
  });

  it('accepts host names and IP addresses, nothing else', () => {
    expect(normalizeProxyHost(' 10.64.0.1 ')).toBe('10.64.0.1');
    expect(normalizeProxyHost('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normalizeProxyHost('::1')).toBe('::1');
    expect(normalizeProxyHost('se-sto-wg-socks5-001.relays.mullvad.net')).toBe('se-sto-wg-socks5-001.relays.mullvad.net');
    for (const bad of ['300.1.1.1', '1.2.3', 'host name', 'host:80', 'http://host', '-host', 'a..b', '2001:db8:::1', `${'a'.repeat(64)}.example`]) expect(normalizeProxyHost(bad), bad).toBe('');
  });

  it('takes over addresses as VPN providers show them, but never credentials', () => {
    expect(parseProxyAddress('socks5://10.64.0.1:1080')).toEqual({ type: 'socks5', host: '10.64.0.1', port: 1080 });
    expect(parseProxyAddress('socks5h://Relay.Example:1080/')).toEqual({ type: 'socks5', host: 'relay.example', port: 1080 });
    expect(parseProxyAddress('http://proxy.example:8080')).toEqual({ type: 'http', host: 'proxy.example', port: 8080 });
    expect(parseProxyAddress('proxy.example:3128')).toEqual({ host: 'proxy.example', port: 3128 });
    expect(parseProxyAddress('[2001:db8::1]:1080')).toEqual({ host: '2001:db8::1', port: 1080 });
    expect(parseProxyAddress('proxy.example')).toEqual({ host: 'proxy.example' });
    expect(parseProxyAddress('socks4://proxy.example:1080')).toBeNull();
    expect(parseProxyAddress('http://user:secret@proxy.example:8080')).toBeNull();
    expect(parseProxyAddress('proxy.example:99999')).toBeNull();
    expect(parseProxyAddress('proxy.example:abc')).toBeNull();
  });

  it('builds Chromium rules: the server, and every exception with its subdomains', () => {
    expect(proxyRulesFor(DEFAULT_SETTINGS.proxy)).toBeNull();
    expect(proxyRulesFor(on({ type: 'socks5', host: '10.64.0.1', port: 1080 }))).toEqual({ proxyRules: 'socks5://10.64.0.1:1080', proxyBypassRules: '' });
    expect(proxyRulesFor(on({ type: 'https', host: '2001:db8::1', port: 443, exceptions: ['nba.example', '192.168.1.1', 'fe80::1'] }))).toEqual({
      proxyRules: 'https://[2001:db8::1]:443',
      proxyBypassRules: 'nba.example,*.nba.example,192.168.1.1,[fe80::1]',
    });
    // Nothing a user typed can add rules of its own (separators, "<-loopback>", "*").
    expect(parseProxyExceptions('a.example, b.example;<-loopback> * *.c.example\n\nhttp://d.example:8080/x')).toEqual(['a.example', 'b.example', 'c.example', 'd.example']);
    expect(normalizeProxyException('<local>')).toBeNull();
  });

  it('knows which hosts an exception covers', () => {
    expect(isProxyException('www.nba.example', ['nba.example'])).toBe(true);
    expect(isProxyException('nba.example', ['nba.example'])).toBe(true);
    expect(isProxyException('notnba.example', ['nba.example'])).toBe(false);
    expect(isProxyException('1.192.168.1.1', ['192.168.1.1'])).toBe(false);
  });

  it('recognises the network errors that mean "proxy failed"', () => {
    expect(isProxyError(-130)).toBe(true); // PROXY_CONNECTION_FAILED
    expect(isProxyError(-111)).toBe(true); // TUNNEL_CONNECTION_FAILED
    expect(isProxyError(-105)).toBe(false); // NAME_NOT_RESOLVED
    expect(isProxyError(-102)).toBe(false); // CONNECTION_REFUSED
  });

  it('WebRTC may only use the proxy while it is on', () => {
    const base = structuredClone(DEFAULT_SETTINGS);
    expect(webRtcPolicyFor(base)).toBe('default_public_interface_only');
    expect(webRtcPolicyFor({ ...base, proxy: on({}) })).toBe('disable_non_proxied_udp');
    expect(webRtcPolicyFor({ ...base, privacy: { ...base.privacy, webrtcPolicy: 'default' } })).toBe('default');
  });
});

function fakeSession() {
  const calls: unknown[] = [];
  let fail = false;
  let delay = 0;
  const target = {
    calls,
    failNext: (value: boolean) => (fail = value),
    slow: (ms: number) => (delay = ms),
    setProxy: vi.fn(async (config: unknown) => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (fail) throw new Error('setProxy failed');
      calls.push(config);
    }),
    closeAllConnections: vi.fn(async () => {
      calls.push('close');
    }),
  };
  return target;
}

describe('ProxyService', () => {
  const make = (proxy: Settings['proxy'], options = {}) => {
    const state = { settings: { ...structuredClone(DEFAULT_SETTINGS), proxy } };
    const services = { settings: { get: () => state.settings } } as unknown as Services;
    return { state, service: new ProxyService(services, options) };
  };

  it('off: a new session keeps the system settings and nothing waits', () => {
    const { service } = make(DEFAULT_SETTINGS.proxy);
    const target = fakeSession();
    service.configure(target as never);
    expect(target.setProxy).not.toHaveBeenCalled();
    expect(service.whenApplied(target as never)).toBeNull();
  });

  it('on: requests wait until the proxy is set and the old connections are closed', async () => {
    const { service } = make(on({ host: '10.64.0.1', port: 1080 }), { proxyLoopback: true });
    const target = fakeSession();
    service.configure(target as never);
    const wait = service.whenApplied(target as never);
    expect(wait).not.toBeNull();
    expect(service.isApplied(target as never)).toBe(false);
    await wait;
    expect(target.calls).toEqual([{ mode: 'fixed_servers', proxyRules: 'socks5://10.64.0.1:1080', proxyBypassRules: '<-loopback>' }, 'close']);
    expect(service.isApplied(target as never)).toBe(true);
    expect(service.whenApplied(target as never)).toBeNull();
  });

  it('a failed attempt leaves the session "not applied" (requests are refused), the next request tries again', async () => {
    const { service } = make(on({}));
    const target = fakeSession();
    target.failNext(true);
    service.configure(target as never);
    await service.whenApplied(target as never);
    expect(service.isApplied(target as never)).toBe(false);
    target.failNext(false);
    await service.whenApplied(target as never);
    expect(service.isApplied(target as never)).toBe(true);
  });

  it('quick changes are applied in order; the newest settings win', async () => {
    const { state, service } = make(on({ host: 'first.example' }));
    const target = fakeSession();
    target.slow(30);
    service.configure(target as never);
    state.settings = { ...state.settings, proxy: on({ host: 'second.example' }) };
    service.applyAll();
    expect(service.isApplied(target as never)).toBe(false);
    state.settings = { ...state.settings, proxy: { ...state.settings.proxy, enabled: false } };
    service.applyAll();
    await service.whenApplied(target as never);
    expect(target.calls.at(-2)).toEqual({ mode: 'system' });
    expect(service.isApplied(target as never)).toBe(true);
    expect(target.calls.filter((c) => c !== 'close').length).toBe(3);
  });

  it('a forgotten (closed private) session is no longer updated', async () => {
    const { state, service } = make(DEFAULT_SETTINGS.proxy);
    const target = fakeSession();
    service.configure(target as never);
    service.forget(target as never);
    state.settings = { ...state.settings, proxy: on({}) };
    service.applyAll();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(target.setProxy).not.toHaveBeenCalled();
  });
});
