// Kept URL query extra appending split from `instant-class-switch/transform.ts` so `app.ts`
// never pulls hot-swap ring geometry (`world.ts`) into its own split helper chunk (#5374).

import type { OneillCylinderPresetId } from '@arcward/render';

// Shared here so the boot shell never imports the lazy cylinder switcher chunk.
const ONEILL_PRESET_ALIAS_MAP: Readonly<Record<string, OneillCylinderPresetId>> = {
  'closed-cylinder': 'closed-cylinder',
  'banded-cylinder': 'banded-cylinder',
  'deep-cylinder': 'deep-cylinder',
  topopolis: 'topopolis',
  'island-three': 'closed-cylinder',
  'island-three-banded': 'banded-cylinder',
  rama: 'deep-cylinder',
  'heavens-river': 'topopolis',
};

/** Resolves canonical or legacy O'Neill cylinder preset identifiers to the canonical preset ID. */
export function canonicalOneillPresetId(raw: unknown): OneillCylinderPresetId | undefined {
  if (typeof raw !== 'string') return undefined;
  const key = raw.trim().toLowerCase();
  return Object.hasOwn(ONEILL_PRESET_ALIAS_MAP, key) ? ONEILL_PRESET_ALIAS_MAP[key] : undefined;
}

function stripAsciiControls(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += s[i];
  }
  return out;
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

export interface KeptQueryParams {
  readonly cylinder?: string | null | undefined;
  readonly telemetry?: string | null | undefined;
  readonly quality?: string | null | undefined;
  readonly tour?: boolean | undefined;
  readonly hash?: string | undefined;
}

/** Appends preserved `cylinder`, `telemetry`, `q`, `tour`, and hash state onto a formatted address URL. */
export function appendKeptQueryExtras(url: string, kept: KeptQueryParams = {}): string {
  const safeUrl = typeof url === 'string' ? url : '';
  const safeKept: Record<string, unknown> =
    kept && typeof kept === 'object' && !Array.isArray(kept)
      ? (kept as Record<string, unknown>)
      : {};
  const telemetry = ownProp<unknown>(safeKept, 'telemetry');
  const quality = ownProp<unknown>(safeKept, 'quality');
  const tour = ownProp<unknown>(safeKept, 'tour');
  const hashVal = ownProp<unknown>(safeKept, 'hash');
  const raw = ownProp<unknown>(safeKept, 'cylinder');
  const id = typeof raw === 'string' ? raw.trim().toLowerCase() : undefined;
  const cylinder = id === 'open' ? id : canonicalOneillPresetId(id);
  const extras: string[] = [];
  if (cylinder) extras.push(`cylinder=${cylinder}`);
  if (telemetry === 'off' || telemetry === 'on') {
    extras.push(`telemetry=${telemetry}`);
  }
  if (quality === 'low' || quality === 'high') {
    extras.push(`q=${quality}`);
  }
  if (tour === true) {
    extras.push('tour=1');
  }
  const hashIdx = safeUrl.indexOf('#');
  const base = hashIdx >= 0 ? safeUrl.slice(0, hashIdx) : safeUrl;
  const existingHash = hashIdx >= 0 ? safeUrl.slice(hashIdx) : '';
  const withExtras =
    extras.length > 0 ? `${base}${base.includes('?') ? '&' : '?'}${extras.join('&')}` : base;
  const rawHash =
    typeof hashVal === 'string' && hashVal.length > 0 ? stripAsciiControls(hashVal) : existingHash;
  const normalizedHash = rawHash.length > 0 && !rawHash.startsWith('#') ? `#${rawHash}` : rawHash;
  return `${withExtras}${normalizedHash}`;
}
