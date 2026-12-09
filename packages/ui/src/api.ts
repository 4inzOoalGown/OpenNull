import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiArg, ApiMethod, ApiResult, BrowserBridge, BrowserEventName, BrowserEvents, OnionStatus, Settings } from '@browser/shared';

declare global {
  interface Window {
    browser: BrowserBridge;
  }
}

/** Typed access to the privileged API exposed by the trusted preload. */
export function call<M extends ApiMethod>(method: M, arg: ApiArg<M>): Promise<ApiResult<M>> {
  return window.browser.invoke(method, arg);
}

export function useEvent<E extends BrowserEventName>(event: E, listener: (payload: BrowserEvents[E]) => void): void {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => window.browser.on(event, (payload) => ref.current(payload)), [event]);
}

/** Loads a value once and offers a `reload` function. */
export function useQuery<M extends ApiMethod>(method: M, arg: ApiArg<M>, deps: unknown[] = []): { data: ApiResult<M> | undefined; reload: () => void; error: string | null } {
  const [data, setData] = useState<ApiResult<M>>();
  const [error, setError] = useState<string | null>(null);
  const argRef = useRef(arg);
  argRef.current = arg;
  const reload = useCallback(() => {
    call(method, argRef.current).then(
      (value) => {
        setData(value);
        setError(null);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, ...deps]);
  useEffect(reload, [reload]);
  return { data, reload, error };
}

/** Live status of OpenNull Onion, as reported by the Tor process. */
export function useOnionStatus(): OnionStatus | null {
  const [status, setStatus] = useState<OnionStatus | null>(null);
  useEffect(() => {
    void call('onion.status', null).then(setStatus);
  }, []);
  useEvent('onion-status', setStatus);
  return status;
}

export function useSettings(): [Settings | undefined, (patch: Parameters<typeof call<'settings.patch'>>[1]) => void] {
  const [settings, setSettings] = useState<Settings>();
  useEffect(() => {
    void call('settings.get', null).then(setSettings);
  }, []);
  useEvent('settings-changed', setSettings);
  const patch = useCallback((p: Parameters<typeof call<'settings.patch'>>[1]) => {
    void call('settings.patch', p).then(setSettings);
  }, []);
  return [settings, patch];
}
