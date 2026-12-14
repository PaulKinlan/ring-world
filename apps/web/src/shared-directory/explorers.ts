// Pure explorer-count and canonical ring-key matching helpers for `/_/w/directory` (#5909).

import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function toNonNegInt(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 0;
  return Math.floor(v);
}

/** Extracts canonical `<gen>:<16hex>:<hash>` ringKey and live `explorerCount` from a directory item. */
export function parseDirectoryExplorerMeta(rec: Record<string, unknown>): {
  readonly canonicalRingKey?: string;
  readonly explorerCount: number;
} {
  const rawKey = own(rec, 'ringKey') ?? own(rec, 'ring_key') ?? own(rec, 'ring');
  const canonicalRingKey =
    typeof rawKey === 'string' && /^[a-z0-9-]+:[0-9a-f]{16}:[0-9a-f]+$/i.test(rawKey.trim())
      ? rawKey.trim().toLowerCase()
      : undefined;

  const explicit =
    own(rec, 'explorerCount') ??
    own(rec, 'explorer_count') ??
    own(rec, 'explorers') ??
    own(rec, 'activeExplorers') ??
    own(rec, 'active_explorers');
  const explorerCount =
    explicit !== undefined
      ? toNonNegInt(explicit)
      : toNonNegInt(own(rec, 'humanCount') ?? own(rec, 'human_count')) +
        toNonNegInt(own(rec, 'agentCount') ?? own(rec, 'agent_count'));

  return { ...(canonicalRingKey ? { canonicalRingKey } : {}), explorerCount };
}

/** Extracts canonical lowercase `ringKey(spec)` safely when `spec.seed` is a bigint. */
export function safeCanonicalRingKey(spec: RingSpec | null | undefined): string | null {
  if (!spec) return null;
  try {
    return ringKey(spec).toLowerCase();
  } catch {
    return null;
  }
}

/** Formats explorer count copy or returns `null` when zero or unavailable. */
export function formatExplorerCountLabel(count: number): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return null;
  const n = Math.floor(count);
  return n === 1 ? '1 explorer on this ring' : `${n} explorers on this ring`;
}
