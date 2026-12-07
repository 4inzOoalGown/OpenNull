import { ipcMain } from 'electron';
import { IPC_INVOKE_CHANNEL, ValidationError, type ApiMethod } from '@browser/shared';
import { API_HANDLERS, type ApiContext } from './api.js';
import type { Services } from './services.js';

/**
 * The single entry point for privileged calls. Every call is checked in this order:
 *   1. the sender is a registered trusted view AND its main frame shows an internal URL
 *   2. the method exists and is allowed for that kind of view
 *   3. the argument passes the method's validator
 * Web content never has a bridge to this channel; if a compromised renderer
 * sent a message anyway, step 1 rejects it.
 */
export function installApiIpc(services: Services): void {
  ipcMain.handle(IPC_INVOKE_CHANNEL, async (event, method: unknown, arg: unknown) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) throw new Error('forbidden');
    const scope = services.windows.scopeOf(event.sender, frame.url);
    if (!scope) throw new Error('forbidden');
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(API_HANDLERS, method)) throw new Error('unknown method');
    const def = API_HANDLERS[method as ApiMethod];
    if (!def.scopes.includes(scope)) throw new Error('forbidden');

    const tab = scope === 'page' ? services.windows.tabByWebContentsId(event.sender.id) : null;
    const window = scope === 'chrome' ? services.windows.windowOfChrome(event.sender.id) : (tab?.window ?? null);
    if (!window) throw new Error('forbidden');

    let validated: unknown;
    try {
      validated = (def.arg as (value: unknown, path?: string) => unknown)(arg, method);
    } catch (error) {
      throw new Error(error instanceof ValidationError ? `invalid argument: ${error.message}` : 'invalid argument');
    }
    const ctx: ApiContext = { services, sender: event.sender, scope, window, tab };
    try {
      return await (def.run as (a: unknown, c: ApiContext) => unknown)(validated, ctx);
    } catch (error) {
      if (error instanceof ValidationError) throw new Error(`invalid argument: ${error.message}`);
      throw error;
    }
  });
}
