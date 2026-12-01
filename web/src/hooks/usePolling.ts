import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Runs `load` now and every `intervalMs`, pausing while the tab is hidden (saves public RPC quota) and backing off
 * after errors. Keeps the last good value while a refresh is in flight or failing.
 */
export function usePolling<T>(load: () => Promise<T>, intervalMs: number, deps: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const failures = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const tick = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const run = async () => {
      if (!alive) return;
      window.clearTimeout(timer);
      if (document.hidden) {
        timer = window.setTimeout(run, intervalMs);
        return;
      }
      try {
        const v = await loadRef.current();
        if (!alive) return;
        setData(v);
        setError(undefined);
        failures.current = 0;
      } catch (e) {
        if (!alive) return;
        setError(e);
        failures.current++;
      } finally {
        if (alive) setLoading(false);
      }
      if (alive) timer = window.setTimeout(run, intervalMs * Math.min(8, 2 ** failures.current));
    };
    tick.current = run;
    setLoading(true);
    run();
    const onVisible = () => !document.hidden && run();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);

  /** Re-reads now; resolves once the fresh value is in state. */
  const refresh = useCallback((): Promise<void> => tick.current(), []);
  return { data, error, loading, refresh };
}
