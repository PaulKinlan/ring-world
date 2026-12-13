// The spec a shared-world writer hashed into its ring key, for the collector to verify (#5901).
// Shared routes key a ring by `ringKey(spec)`; the collector cannot rebuild the spec from the
// key (the hash covers overrides and options), so writes carry it in `x-arcward-ring-spec`.
// The collector re-hashes it and uses the circumference only if it gives back the same key
// (`apps/collector/src/lib/ring-circumference.ts`).
import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';

/** Header name the collector reads; keep equal to `RING_SPEC_HEADER` in the collector. */
const RING_SPEC_HEADER = 'x-arcward-ring-spec';

/** Same canonical form `ringKey` hashes: keys sorted at every level, bigints as 16 hex digits. */
function canonicalValue(v: unknown): unknown {
  if (typeof v === 'bigint') return BigInt.asUintN(64, v).toString(16).padStart(16, '0');
  if (Array.isArray(v)) return v.map(canonicalValue);
  if (typeof v === 'object' && v !== null) {
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(v).sort())
      out[k] = canonicalValue((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] as number);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The shared-world key for `spec` and the header value proving it; `null` for an unusable spec. */
export function sharedWorldRing(
  spec: RingSpec | null | undefined,
): { readonly ringKey: string; readonly specHeader: string } | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    const { name: _name, ...built } = spec;
    return {
      ringKey: ringKey(spec),
      specHeader: base64Url(JSON.stringify(canonicalValue(built))),
    };
  } catch {
    return null;
  }
}

/** JSON request headers, plus the ring spec proof when there is one. */
export function jsonHeadersWithRingSpec(specHeader: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (specHeader) headers[RING_SPEC_HEADER] = specHeader;
  return headers;
}

/** Spec proofs per ring key, so edits queued for a previous ring still carry their own. */
export class RingSpecHeaders {
  readonly #byKey = new Map<string, string>();

  remember(key: string, header: unknown): void {
    if (!key || typeof header !== 'string' || header.length === 0) return;
    this.#byKey.delete(key);
    this.#byKey.set(key, header);
    for (const oldest of this.#byKey.keys()) {
      if (this.#byKey.size <= 4) break;
      this.#byKey.delete(oldest);
    }
  }

  get(key: string): string | undefined {
    return this.#byKey.get(key);
  }
}
