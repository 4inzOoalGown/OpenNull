import type { ProxyConfig, Session } from 'electron';
import { proxyRulesFor, type Settings } from '@browser/shared';
import type { Services } from './services.js';

export interface ProxyOptions {
  /**
   * Tests: also send loopback addresses (localhost, *.localhost, 127.0.0.1) to the proxy. Chromium
   * normally loads them directly, and the test pages live on loopback addresses.
   */
  proxyLoopback?: boolean;
}

/** WebRTC policy of a tab outside Onion windows. With a proxy, WebRTC may only use the proxy as well. */
export function webRtcPolicyFor(settings: Settings): 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp' {
  if (proxyRulesFor(settings.proxy)) return 'disable_non_proxied_udp';
  const policy = settings.privacy.webrtcPolicy;
  return policy === 'default' ? 'default' : policy === 'public-only' ? 'default_public_interface_only' : 'disable_non_proxied_udp';
}

/**
 * The user's proxy (Settings.proxy) for the sessions of normal and private windows. Onion sessions
 * are never handed to this service; they have their own, fixed Tor proxy.
 *
 * Chromium applies a new proxy configuration asynchronously, and connections opened before it stay
 * usable. So: after every change all connections of the session are closed, and until the new
 * configuration is confirmed every web request of the session waits in the request pipeline
 * (`whenApplied`). A request is never sent with an older configuration than the settings say.
 */
export class ProxyService {
  /** Configuration (as JSON) confirmed for a session. */
  private readonly applied = new WeakMap<Session, string>();
  private readonly pending = new WeakMap<Session, Promise<void>>();
  private readonly sessions = new Set<Session>();

  constructor(private readonly services: Services, private readonly options: ProxyOptions = {}) {}

  config(): ProxyConfig {
    const rules = proxyRulesFor(this.services.settings.get().proxy);
    // Off: the operating system's proxy settings, as before (Chromium's default for a session).
    if (!rules) return { mode: 'system' };
    // Chromium lets later bypass rules win, so the test switch comes first and the user's exceptions still apply.
    const bypass = [this.options.proxyLoopback ? '<-loopback>' : '', rules.proxyBypassRules].filter(Boolean).join(',');
    return { mode: 'fixed_servers', proxyRules: rules.proxyRules, proxyBypassRules: bypass };
  }

  /** A new session of a normal or private window, before any window uses it. */
  configure(target: Session): void {
    this.sessions.add(target);
    const config = this.config();
    // A fresh session already follows the system settings; nothing to wait for.
    if (config.mode === 'system') this.applied.set(target, JSON.stringify(config));
    else void this.apply(target);
  }

  /** The private session of a closed generation is gone. */
  forget(target: Session): void {
    this.sessions.delete(target);
  }

  /** Settings changed: every session takes the new configuration. */
  applyAll(): void {
    for (const target of this.sessions) void this.apply(target);
  }

  isApplied(target: Session): boolean {
    return this.applied.get(target) === JSON.stringify(this.config());
  }

  /**
   * null when the session runs with the current configuration, else a promise that settles once an
   * attempt to apply it ended. The caller checks `isApplied` again: after a failed attempt it is still false.
   */
  whenApplied(target: Session): Promise<void> | null {
    if (this.isApplied(target)) return null;
    return this.inFlight.has(target) ? this.pending.get(target)! : this.apply(target);
  }

  private readonly inFlight = new WeakSet<Session>();

  private apply(target: Session): Promise<void> {
    this.applied.delete(target);
    this.inFlight.add(target);
    const previous = this.pending.get(target) ?? Promise.resolve();
    // One change after the other: a slower earlier call must not overwrite a later one.
    const run = previous.then(async () => {
      // Read when it is this call's turn: the newest settings win.
      const config = this.config();
      const key = JSON.stringify(config);
      try {
        await target.setProxy(config);
        // Connections opened under the old configuration (direct or to the old proxy) must not carry new requests.
        await target.closeAllConnections();
        if (JSON.stringify(this.config()) === key) this.applied.set(target, key);
      } catch (error) {
        console.error('[proxy] could not apply the proxy configuration', error);
      } finally {
        if (this.pending.get(target) === run) this.inFlight.delete(target);
      }
    });
    this.pending.set(target, run);
    return run;
  }
}
