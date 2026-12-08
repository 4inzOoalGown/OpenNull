import type { WebContents } from 'electron';

const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe' }] };

/**
 * Chromium's automatic dark mode ("force dark") for the pages of one tab.
 *
 * Chromium offers it only as a start-up switch for the whole browser. Per tab, and switchable at
 * any time, it is available through the DevTools protocol of that tab (Emulation.setAutoDarkModeOverride):
 * the main process attaches to the tab's own WebContents only while dark mode is wanted, so tabs
 * without it are untouched. The override survives navigations. Frames of other sites run in their
 * own renderer and are separate targets; they are attached automatically and paused until they have
 * the same override, so an embedded light frame does not flash. Nothing of this is reachable from
 * web content.
 */
export class PageDarkMode {
  private wanted = false;
  private attached = false;
  private readonly frames = new Set<string>();

  constructor(private readonly wc: WebContents) {}

  get active(): boolean {
    return this.wanted && this.attached;
  }

  set(enabled: boolean): void {
    if (this.wc.isDestroyed()) return;
    if (enabled === this.wanted && enabled === this.attached) return;
    this.wanted = enabled;
    if (enabled) this.enable();
    else this.disable();
  }

  private enable(): void {
    const dbg = this.wc.debugger;
    if (!this.attached) {
      try {
        dbg.attach('1.3');
      } catch {
        // Already attached by another protocol client; that client owns the session.
        return;
      }
      this.attached = true;
      dbg.on('message', this.onMessage);
      dbg.on('detach', this.onDetach);
    }
    void this.send('Emulation.setAutoDarkModeOverride', { enabled: true });
    void this.send('Target.setAutoAttach', AUTO_ATTACH);
  }

  /** Ends the session: Chromium drops every override of a protocol client when it detaches. */
  private disable(): void {
    if (!this.attached) return;
    const dbg = this.wc.debugger;
    dbg.removeListener('message', this.onMessage);
    dbg.removeListener('detach', this.onDetach);
    this.attached = false;
    this.frames.clear();
    try {
      dbg.detach();
    } catch {
      /* already detached */
    }
  }

  private send(method: string, params: object, sessionId?: string): Promise<unknown> {
    if (!this.attached || this.wc.isDestroyed()) return Promise.resolve();
    return this.wc.debugger.sendCommand(method, params, sessionId).catch(() => undefined);
  }

  private readonly onMessage = (_event: Electron.Event, method: string, params: Record<string, unknown>): void => {
    if (method === 'Target.attachedToTarget') {
      const sessionId = params.sessionId as string;
      this.frames.add(sessionId);
      // The frame waits for us; it must be released whatever happens to the commands before.
      void Promise.all([this.send('Emulation.setAutoDarkModeOverride', { enabled: true }, sessionId), this.send('Target.setAutoAttach', AUTO_ATTACH, sessionId)]).finally(
        () => void this.send('Runtime.runIfWaitingForDebugger', {}, sessionId),
      );
    } else if (method === 'Target.detachedFromTarget') {
      this.frames.delete(params.sessionId as string);
    }
  };

  /** The page's renderer went away or the session was taken over; the next set(true) attaches again. */
  private readonly onDetach = (): void => {
    const dbg = this.wc.debugger;
    dbg.removeListener('message', this.onMessage);
    dbg.removeListener('detach', this.onDetach);
    this.attached = false;
    this.frames.clear();
  };
}
