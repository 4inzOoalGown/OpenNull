/**
 * Preload for trusted UI (toolbar and internal pages). Exposes exactly two
 * functions; all authorisation and validation happens in the main process.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC_EVENT_CHANNEL, IPC_INVOKE_CHANNEL, type BrowserBridge } from '@browser/shared';

const listeners = new Map<string, Set<(payload: unknown) => void>>();
ipcRenderer.on(IPC_EVENT_CHANNEL, (_event: IpcRendererEvent, name: string, payload: unknown) => {
  for (const listener of listeners.get(name) ?? []) {
    try {
      listener(payload);
    } catch (error) {
      console.error(error);
    }
  }
});

const bridge: BrowserBridge = {
  invoke: (method, arg) => ipcRenderer.invoke(IPC_INVOKE_CHANNEL, method, arg),
  on: (event, listener) => {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    const wrapped = listener as (payload: unknown) => void;
    set.add(wrapped);
    return () => void set.delete(wrapped);
  },
};

contextBridge.exposeInMainWorld('browser', bridge);
