import { obs } from '@arcward/obs';

/** Optional host hooks and telemetry must not interrupt edit reconciliation. */
export function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate unavailable or detaching hosts.
  }
}

export function safeObsCount(name: string, n: number): void {
  safeCall(() => obs.count(name, n));
}

export function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  safeCall(() => {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(Ev ? new Ev(type, { detail }) : ({ type, detail } as unknown as Event));
  });
}
