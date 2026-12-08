import { app, session, type Session } from 'electron';
import type { CertificateSummary } from '@browser/shared';
import { BRANDING } from '@browser/shared';
import { installInternalProtocol } from './protocol.js';
import { clearPrivateContentState } from './content-ipc.js';
import type { Services } from './services.js';
import { faviconCaches } from './tab.js';

const CERT_CACHE_LIMIT = 500;

/**
 * Three strictly separated storage partitions:
 *  - internal: trusted UI only, in memory, the only one that can resolve the internal scheme
 *  - web:      normal browsing, persistent
 *  - private:  in memory, recreated for every "generation" of private windows
 * The Electron default session is deliberately left unused and unprivileged.
 */
export class WebSessions {
  readonly internal: Session;
  readonly web: Session;
  /** Network requests of the browser itself (filter lists, update check, suggestions). No cookies, no cache on disk. */
  readonly system: Session;
  private privateSession: Session | null = null;
  private privateGeneration = 0;
  private privateWindows = 0;
  readonly userAgent: string;
  private readonly certificates = new Map<string, CertificateSummary>();
  /** Certificates seen in private windows: kept apart so they disappear with the private session. */
  private readonly privateCertificates = new Map<string, CertificateSummary>();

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
    this.configure(this.web, false);
  }

  private configure(target: Session, isPrivate: boolean): void {
    target.setUserAgent(this.userAgent);
    // The spell checker would download dictionaries from a Google CDN in the background.
    target.setSpellCheckerEnabled(false);
    this.services.pipeline.install(target);
    this.services.permissions.install(target, isPrivate);
    this.services.downloads.install(target, isPrivate);
    // Record certificate details for the site-information panel. Returning -3
    // keeps Chromium's own verification result – validation is never weakened.
    target.setCertificateVerifyProc((request, callback) => {
      try {
        const c = request.certificate;
        const store = isPrivate ? this.privateCertificates : this.certificates;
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

  certificateFor(hostname: string, isPrivate = false): CertificateSummary | null {
    return (isPrivate ? this.privateCertificates : this.certificates).get(hostname) ?? null;
  }

  acquirePrivate(): Session {
    if (!this.privateSession) {
      this.privateGeneration += 1;
      // No "persist:" prefix → storage lives in memory only.
      this.privateSession = session.fromPartition(`private-${this.privateGeneration}`, { cache: false });
      this.configure(this.privateSession, true);
    }
    this.privateWindows += 1;
    return this.privateSession;
  }

  /** Last private window gone → wipe everything that session ever stored. */
  async releasePrivate(): Promise<void> {
    this.privateWindows = Math.max(0, this.privateWindows - 1);
    if (this.privateWindows > 0 || !this.privateSession) return;
    const old = this.privateSession;
    this.privateSession = null;
    this.services.permissions.clearPrivate();
    this.services.downloads.clearPrivate();
    // In-memory traces of what was visited in the private windows.
    faviconCaches.private.clear();
    this.privateCertificates.clear();
    this.services.pipeline.clearPrivate();
    clearPrivateContentState();
    try {
      await old.clearStorageData();
      await old.clearCache();
      await old.clearAuthCache();
      await old.clearHostResolverCache();
    } catch {
      /* session already torn down */
    }
  }

  hasPrivateSession(): boolean {
    return this.privateSession !== null;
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
