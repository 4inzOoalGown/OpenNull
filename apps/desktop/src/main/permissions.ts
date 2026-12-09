import type { Session, WebContents } from 'electron';
import type { BrowsingScope, PermissionDecision, PermissionName, PermissionRequest, PermissionResponse } from '@browser/shared';
import { ALWAYS_DENIED, AUTO_GRANTED, isPermissionCapableOrigin, mapElectronPermission } from '@browser/security-engine';
import type { Services } from './services.js';

/** Same span Chromium uses for a "transient user activation". */
const RECENT_INPUT_MS = 5000;

interface Pending {
  request: PermissionRequest;
  webContentsId: number;
  scope: BrowsingScope;
  resolve(granted: boolean): void;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/**
 * Central permission broker. Deny by default: anything unknown, any insecure
 * origin and every device-level API is refused without asking.
 */
export class PermissionService {
  private nextRequestId = 1;
  private readonly pending = new Map<number, Pending>();
  /** "Allow once" grants: valid for one tab + origin until the tab navigates elsewhere or closes. */
  private readonly onceGrants = new Map<number, Map<string, Set<PermissionName>>>();
  /** Decisions made in private and Onion windows are kept in memory only, separately per scope. */
  private readonly scopedDecisions = { private: new Map<string, PermissionDecision>(), onion: new Map<string, PermissionDecision>() };

  constructor(private readonly services: Services) {}

  install(session: Session, scope: BrowsingScope): void {
    session.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const requestingUrl = 'requestingUrl' in details && typeof details.requestingUrl === 'string' ? details.requestingUrl : webContents.getURL();
      const mediaTypes = 'mediaTypes' in details ? (details.mediaTypes as string[] | undefined) : undefined;
      void this.handleRequest(webContents, permission, originOf(requestingUrl), mediaTypes, scope).then(callback, () => callback(false));
    });
    session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      const mediaType = (details as { mediaType?: string }).mediaType;
      const mediaTypes = mediaType && mediaType !== 'unknown' ? [mediaType] : ['video', 'audio'];
      const names = mapElectronPermission(permission, mediaTypes);
      if (names.length === 0) return false;
      const origin = originOf(requestingOrigin);
      // A bare capability probe for camera+microphone passes if either is granted.
      const check = (name: PermissionName) => this.isGranted(webContents?.id ?? -1, origin, name, scope);
      return permission === 'media' && !mediaType ? names.some(check) : names.every(check);
    });
    session.setDevicePermissionHandler(() => false);
  }

  /**
   * Full screen, pointer lock and clipboard writes need no prompt, but they do need the user:
   * real mouse or keyboard input in that tab within the last seconds. Chromium's own "user
   * activation" is not enough here, because this browser hands it to pages that are allowed to
   * autoplay media (see the content script) – that must not let a page take over the screen.
   */
  private hadRecentInput(webContentsId: number): boolean {
    const tab = this.services.windows.tabByWebContentsId(webContentsId);
    return tab !== null && tab.msSinceUserInput() <= RECENT_INPUT_MS;
  }

  private decisionKey(origin: string, permission: PermissionName): string {
    return `${origin}\n${permission}`;
  }

  private storedDecision(origin: string, permission: PermissionName, scope: BrowsingScope): PermissionDecision | null {
    // Onion windows: the location would undo what Tor hides. Never granted, never asked.
    if (scope === 'onion' && permission === 'geolocation') return 'block';
    if (scope !== 'normal') return this.scopedDecisions[scope].get(this.decisionKey(origin, permission)) ?? null;
    return this.services.permissionStore.lookup(origin, permission);
  }

  private isGranted(webContentsId: number, origin: string, permission: PermissionName, scope: BrowsingScope): boolean {
    if (ALWAYS_DENIED.has(permission)) return false;
    if (AUTO_GRANTED.has(permission)) return this.hadRecentInput(webContentsId);
    if (!isPermissionCapableOrigin(origin)) return false;
    const stored = this.storedDecision(origin, permission, scope);
    if (stored) return stored === 'allow';
    return this.onceGrants.get(webContentsId)?.get(origin)?.has(permission) ?? false;
  }

  private async handleRequest(webContents: WebContents, electronPermission: string, origin: string, mediaTypes: string[] | undefined, scope: BrowsingScope): Promise<boolean> {
    const names = mapElectronPermission(electronPermission, mediaTypes);
    if (names.length === 0) return false;
    if (names.some((n) => ALWAYS_DENIED.has(n))) return false;
    if (names.every((n) => AUTO_GRANTED.has(n))) return this.hadRecentInput(webContents.id);
    if (!isPermissionCapableOrigin(origin)) return false;

    const undecided: PermissionName[] = [];
    for (const name of names) {
      if (AUTO_GRANTED.has(name)) continue;
      const stored = this.storedDecision(origin, name, scope);
      if (stored === 'block') return false;
      if (stored === null && !this.onceGrants.get(webContents.id)?.get(origin)?.has(name)) undecided.push(name);
    }
    if (undecided.length === 0) return true;
    if (undecided.includes('notifications') && this.services.settings.get().permissions.blockNotificationRequests) return false;

    const tab = this.services.windows.tabByWebContentsId(webContents.id);
    if (!tab) return false;
    return new Promise<boolean>((resolve) => {
      const requestId = this.nextRequestId++;
      this.pending.set(requestId, { request: { requestId, tabId: tab.id, origin, permissions: undecided }, webContentsId: webContents.id, scope, resolve });
      this.services.windows.broadcastPermissionRequests();
    });
  }

  pendingRequests(): PermissionRequest[] {
    return [...this.pending.values()].map((p) => p.request);
  }

  respond(requestId: number, response: PermissionResponse): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    const allow = response === 'allow-once' || response === 'allow-always';
    const { origin, permissions } = entry.request;
    if (response === 'allow-always' || response === 'block-always') {
      for (const permission of permissions) {
        if (entry.scope !== 'normal') this.scopedDecisions[entry.scope].set(this.decisionKey(origin, permission), allow ? 'allow' : 'block');
        else this.services.permissionStore.set(origin, permission, allow ? 'allow' : 'block');
      }
    } else if (response === 'allow-once') {
      let byOrigin = this.onceGrants.get(entry.webContentsId);
      if (!byOrigin) this.onceGrants.set(entry.webContentsId, (byOrigin = new Map()));
      const set = byOrigin.get(origin) ?? new Set<PermissionName>();
      permissions.forEach((p) => set.add(p));
      byOrigin.set(origin, set);
    }
    entry.resolve(allow);
    this.services.windows.broadcastPermissionRequests();
  }

  /** Permissions currently usable by a tab for the given origin (shown in the shield menu). */
  activeFor(webContentsId: number, origin: string, scope: BrowsingScope): PermissionName[] {
    const out = new Set<PermissionName>(this.onceGrants.get(webContentsId)?.get(origin) ?? []);
    if (scope !== 'normal') {
      for (const [key, decision] of this.scopedDecisions[scope]) {
        const [o, p] = key.split('\n') as [string, PermissionName];
        if (o === origin && decision === 'allow') out.add(p);
      }
    } else {
      for (const p of this.services.permissionStore.forOrigin(origin)) if (p.decision === 'allow') out.add(p.permission);
    }
    return [...out];
  }

  /** Tab navigated to another origin or was closed: drop one-time grants and open prompts. */
  onTabNavigated(webContentsId: number, newOrigin: string | null): void {
    const grants = this.onceGrants.get(webContentsId);
    if (grants) {
      for (const origin of [...grants.keys()]) if (origin !== newOrigin) grants.delete(origin);
      if (grants.size === 0) this.onceGrants.delete(webContentsId);
    }
    let changed = false;
    for (const [id, entry] of this.pending) {
      if (entry.webContentsId === webContentsId && entry.request.origin !== newOrigin) {
        this.pending.delete(id);
        entry.resolve(false);
        changed = true;
      }
    }
    if (changed) this.services.windows.broadcastPermissionRequests();
  }

  clearScope(scope: Exclude<BrowsingScope, 'normal'>): void {
    this.scopedDecisions[scope].clear();
  }
}
