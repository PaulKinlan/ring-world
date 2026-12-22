// /health is a same-origin, no-store response bypassing the service worker. Its HTTP Date
// is available even when presence is off. Keep the last good sample through outages.
const MAX_RTT_MS = 2_000;
const RETRY_MS = 30_000;
const REFRESH_MS = 300_000;

export function createServerClock(publish: (offsetMs: number) => void) {
  let offsetMs = 0;
  let session: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update(value: number): void {
    if (value === offsetMs) return;
    offsetMs = value;
    publish(value);
  }

  async function sample(signal: AbortSignal): Promise<void> {
    const start = Date.now();
    let delay = RETRY_MS;
    try {
      const response = await fetch('/health', {
        method: 'HEAD',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(MAX_RTT_MS)]),
      });
      const end = Date.now();
      const date = Date.parse(response.headers.get('Date') ?? '');
      if (signal.aborted) return;
      if (response.ok && Number.isFinite(date) && end >= start && end - start <= MAX_RTT_MS) {
        // HTTP dates truncate to seconds. Compare the middle of that second with the
        // midpoint of the round trip, so transport and worker queue delays don't accumulate.
        update(date + 500 - (start + end) / 2);
        delay = REFRESH_MS;
      }
    } catch {
      // Offline or timed out. The ring continues ticking between samples.
    }
    if (!signal.aborted) timer = setTimeout(() => void sample(signal), delay);
  }

  return {
    now: () => Date.now() + offsetMs,
    setShared(shared: boolean): void {
      if (shared === !!session) return;
      if (shared) {
        session = new AbortController();
        void sample(session.signal);
      } else {
        session?.abort();
        session = undefined;
        clearTimeout(timer);
        update(0);
      }
    },
  };
}
