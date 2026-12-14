// Local visibility only. Never persist the note, label, reason or reporter identity.
// Echo stones are the default-on consumer. Keep this tiny shared filter here so their
// boot chunk never imports the lazy report UI or lazy-shared bundle (#5751).
import type { ReportTarget } from '../player-reports/model.ts';

type Target = Omit<ReportTarget, 'label'>;
const KEY = 'arcward.report-hidden.v1';
const LIMIT = 1024;
const listeners = new Set<() => void>();

// Neither ring keys nor target ids can contain '/'. Keep storage off the read hot path.
function load(): Set<string> {
  try {
    const rows: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '[]');
    if (Array.isArray(rows)) {
      return new Set(
        rows.slice(-LIMIT).filter((row) => typeof row === 'string' && row.length <= 210),
      );
    }
  } catch {
    // Storage may be unavailable or corrupt. Reports still hide for this page.
  }
  return new Set();
}

let hidden: Set<string> | undefined;

export function isReported(kind: Target['kind'], ring: string, id: string): boolean {
  hidden ??= load();
  return hidden.size > 0 && hidden.has(`${kind}/${ring}/${id}`);
}

function refresh(): void {
  for (const listener of listeners) listener();
}

export function hideReported({ kind, ringKey, targetId }: Target): void {
  const key = `${kind}/${ringKey}/${targetId}`;
  hidden ??= load();
  hidden.delete(key);
  hidden.add(key);
  if (hidden.size > LIMIT) hidden = new Set([...hidden].slice(-LIMIT));
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify([...hidden]));
  } catch {
    // Keep the in-memory filter even when storage is full or blocked.
  }
  refresh();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== KEY && event.key !== null) return;
  hidden = load();
  refresh();
}

export function onReportsChanged(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) globalThis.window?.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) globalThis.window?.removeEventListener('storage', onStorage);
  };
}
