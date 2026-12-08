import { app, type AuthInfo, type AuthenticationResponseDetails, type WebContents } from 'electron';
import { hostnameOf, type AuthRequest } from '@browser/shared';
import type { Services } from './services.js';

interface Pending {
  request: AuthRequest;
  webContentsId: number;
  callback: (username?: string, password?: string) => void;
}

const MAX_PENDING = 20;

/**
 * HTTP authentication (Basic / Digest / NTLM / proxy).
 *
 * The prompt is drawn by the trusted toolbar, never by page content, and shows
 * the host that Chromium reports for the challenge – not text chosen by a page.
 * Credentials go straight to Chromium's network stack; this browser neither
 * stores nor logs them (Chromium keeps them in memory for the session, and the
 * private session's copy is wiped when the last private window closes).
 *
 * Only navigations of real tabs may ask. A password prompt triggered by an
 * embedded image or script of another site is a known phishing trick and is
 * cancelled without bothering the user, as is every request of the browser itself.
 */
export class AuthService {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly services: Services) {
    app.on('login', (event, webContents, details, authInfo, callback) => this.onLogin(event, webContents, details, authInfo, callback));
  }

  private onLogin(event: Electron.Event, webContents: WebContents | null, details: AuthenticationResponseDetails, authInfo: AuthInfo, callback: Pending['callback']): void {
    if (!webContents) return;
    const tab = this.services.windows.tabByWebContentsId(webContents.id);
    if (!tab || tab.kind !== 'web' || tab.webContents?.id !== webContents.id) return;
    if (!authInfo.isProxy && (!details.isRequestForNavigation || hostnameOf(details.url) !== authInfo.host)) return;
    if (this.pending.size >= MAX_PENDING) return;
    // One prompt per tab: a newer challenge replaces the open one.
    this.cancelFor(webContents.id, false);

    event.preventDefault();
    const requestId = this.nextId++;
    this.pending.set(requestId, {
      webContentsId: webContents.id,
      callback,
      request: {
        requestId,
        tabId: tab.id,
        host: authInfo.port && ![80, 443].includes(authInfo.port) ? `${authInfo.host}:${authInfo.port}` : authInfo.host,
        realm: authInfo.realm.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120),
        isProxy: authInfo.isProxy,
        // Basic credentials over plain HTTP can be read by anyone on the path.
        encrypted: authInfo.isProxy ? false : details.url.startsWith('https:') || details.url.startsWith('wss:'),
        retry: !details.firstAuthAttempt,
      },
    });
    this.services.windows.broadcastAuthRequests();
  }

  pendingRequests(): AuthRequest[] {
    return [...this.pending.values()].map((p) => p.request);
  }

  /** `credentials` null cancels the request (the server's 401 page is shown). */
  respond(requestId: number, credentials: { username: string; password: string } | null): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    try {
      if (credentials) entry.callback(credentials.username, credentials.password);
      else entry.callback();
    } catch {
      /* the request is gone already */
    }
    this.services.windows.broadcastAuthRequests();
  }

  /** The tab navigated elsewhere or was closed: its open prompt is void. */
  cancelFor(webContentsId: number, notify = true): void {
    let changed = false;
    for (const [id, entry] of this.pending) {
      if (entry.webContentsId !== webContentsId) continue;
      this.pending.delete(id);
      changed = true;
      try {
        entry.callback();
      } catch {
        /* already cancelled by Chromium */
      }
    }
    if (changed && notify) this.services.windows.broadcastAuthRequests();
  }
}
