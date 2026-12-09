import { app, session, type Session } from 'electron';
import type { OnBeforeRequestListenerDetails } from 'electron';
import { BRANDING, type BrowsingScope, type CertificateSummary } from '@browser/shared';
import { installInternalProtocol } from './protocol.js';
import { clearScopedContentState } from './content-ipc.js';
import type { Services } from './services.js';
import { faviconCaches } from './tab.js';

const CERT_CACHE_LIMIT = 500;

type TransientScope = Exclude<BrowsingScope, 'normal'>;

/** Prepares a freshly created Onion session (proxy, gate) before any window may use it. */
export interface OnionSessionHooks {
  /** Runs once for every new Onion session, before it is handed to a window. */
  configure(target: Session): void;
  /** Request gate of the Onion session: true lets the request continue to the normal pipeline. */
  gate(target: Session, details: OnBeforeRequestListenerDetails): boolean;
}

/**
 * Strictly separated storage partitions:
 *  - internal: trusted UI only, in memory, the only one that can resolve the internal scheme
 *  - web:      normal browsing, persistent
 *  - private:  in memory, recreated for every "generation" of private windows
 *  - onion:    in memory, recreated for every generation of Onion windows and on "new identity";
 *              all traffic through Tor (see onion-service.ts)
 * The Electron default session is deliberately left unused and unprivileged.
 */
export class WebSessions {
  readonly internal: Session;
  readonly web: Session;
  /** Network requests of the browser itself (filter lists, update check, suggestions). No cookies, no cache on disk. */
  readonly system: Session;
  private readonly transient: Record<TransientScope, { session: Session | null; generation: number; windows: number }> = {
    private: { session: null, generation: 0, windows: 0 },
    onion: { session: null, generation: 0, windows: 0 },
  };
  readonly userAgent: string;
  /** Certificates seen per scope: kept apart so they disappear with the private or Onion session. */
  private readonly certificates: Record<BrowsingScope, Map<string, CertificateSummary>> = { normal: new Map(), private: new Map(), onion: new Map() };
  /** Set by the Onion service; without it no Onion session can be created. */
  onionHooks: OnionSessionHooks | null = null;

  constructor(private readonly services: Services) {
    // A stock Chrome user agent: no product or Electron token that would single this browser out.
    this.userAgent = session.defaultSession
      .getUserAgent()
      .replace(/\s?Electron\/\S+/i, '')
      .replace(new RegExp(`\\s?${app.getName().replace(/[^a-z0-9]/gi, '.')}\\/\\S+`, 'i'), '')
      .replace(/\s?opennull-desktop\/\S+/i, '');
    app.userAgentFallback = this.userAgent;

    this.internal = session.fromPartition('internal');
    installInternalProtocol(this.internal);
    this.internal.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    this.internal.setPermissionCheckHandler(() => false);

    this.system = session.fromPartition('system');
    this.system.setUserAgent(this.userAgent);

    this.web = session.fromPartition('persist:web');
    this.configure(this.web, 'normal');
  }

  private configure(target: Session, scope: BrowsingScope): void {
    target.setUserAgent(this.userAgent);
    // The spell checker would download dictionaries from a Google CDN in the background.
    target.setSpellCheckerEnabled(false);
    const hooks = this.onionHooks;
    if (scope === 'onion') {
      if (!hooks) throw new Error('Onion sessions need the Onion service');
      hooks.configure(target);
      this.services.pipeline.install(target, scope, (details) => hooks.gate(target, details));
    } else {
      // Before the first request: requests wait until the session's proxy configuration is confirmed.
      this.services.proxy.configure(target);
      this.services.pipeline.install(target, scope);
    }
    this.services.permissions.install(target, scope);
    this.services.downloads.install(target, scope);
    // Record certificate details for the site-information panel. Returning -3
    // keeps Chromium's own verification result – validation is never weakened.
    target.setCertificateVerifyProc((request, callback) => {
      try {
        const c = request.certificate;
        const store = this.certificates[scope];
        if (store.size >= CERT_CACHE_LIMIT) store.delete(store.keys().next().value as string);
        store.set(request.hostname, {
          subject: c.subjectName, issuer: c.issuerName, validFrom: c.validStart * 1000, validTo: c.validExpiry * 1000, fingerprint: c.fingerprint,
        });
      } catch {
        /* informational only */
      }
      callback(-3);
    });
  }

  certificateFor(hostname: string, scope: BrowsingScope = 'normal'): CertificateSummary | null {
    return this.certificates[scope].get(hostname) ?? null;
  }

  /** Session for a new private or Onion window (created on first use of a generation). */
  acquire(scope: TransientScope): Session {
    const slot = this.transient[scope];
    if (!slot.session) {
      slot.generation += 1;
      // No "persist:" prefix → storage lives in memory only. No HTTP cache at all.
      const created = session.fromPartition(`${scope}-${slot.generation}`, { cache: false });
      this.configure(created, scope);
      slot.session = created;
    }
    slot.windows += 1;
    return slot.session;
  }

  /** Current session of a scope, if a window of it is open. */
  current(scope: TransientScope): Session | null {
    return this.transient[scope].session;
  }

  /**
   * A window of the scope closed (or a borrowed use ended). Only counts if `used` is still the scope's
   * current session: windows of a discarded generation (Onion "new identity") close later and must not
   * touch the session that replaced it. Last user gone → wipe everything that session ever stored.
   */
  async release(scope: TransientScope, used: Session): Promise<void> {
    const slot = this.transient[scope];
    if (slot.session !== used) return;
    slot.windows = Math.max(0, slot.windows - 1);
    if (slot.windows > 0 || !slot.session) return;
    await this.discard(scope);
  }

  /**
   * Drops the scope's session and every in-memory trace of it, even while windows of it are still
   * open (Onion "new identity" closes them first). The next window gets a new partition.
   */
  async discard(scope: TransientScope): Promise<void> {
    const slot = this.transient[scope];
    const old = slot.session;
    slot.session = null;
    slot.windows = 0;
    this.services.permissions.clearScope(scope);
    this.services.downloads.clearScope(scope);
    faviconCaches[scope].clear();
    this.certificates[scope].clear();
    this.services.pipeline.clearScope(scope);
    clearScopedContentState(scope);
    if (!old) return;
    this.services.proxy.forget(old);
    try {
      await old.clearStorageData();
      await old.clearCache();
      await old.clearAuthCache();
      await old.clearHostResolverCache();
      await old.closeAllConnections();
    } catch {
      /* session already torn down */
    }
  }

  hasPrivateSession(): boolean {
    return this.transient.private.session !== null;
  }

  async clearWebData(options: { cookies: boolean; cache: boolean; storage: boolean }): Promise<void> {
    if (options.cache) await this.web.clearCache();
    const storages: ('cookies' | 'filesystem' | 'indexdb' | 'localstorage' | 'shadercache' | 'serviceworkers' | 'cachestorage')[] = [];
    if (options.cookies) storages.push('cookies');
    if (options.storage) storages.push('filesystem', 'indexdb', 'localstorage', 'serviceworkers', 'cachestorage');
    if (storages.length) await this.web.clearStorageData({ storages });
  }
}

export const INTERNAL_ORIGIN_PREFIX = `${BRANDING.internalScheme}://`;
