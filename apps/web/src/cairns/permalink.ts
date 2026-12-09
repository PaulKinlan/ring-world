import { formatAddress } from '@arcward/address';
import type { RingOverrides, RingPos, RingSpec } from '@arcward/core';
import {
  type CairnKind,
  type CairnPhrase,
  decodeCairnPhraseCode,
  encodeCairnPhraseCode,
  formatCairnPhrase,
  SIGNAL_CAIRNS_FLAG,
} from '@arcward/sim';
import { sectorOf } from '../world.ts';

/** Query parameter carrying an optional validated read-only cairn phrase preview token. */
export const CAIRN_QUERY_PARAM = 'cairn';

export interface ParsedCairnPreview {
  readonly kind: CairnKind;
  readonly phrase: CairnPhrase;
  readonly label: string;
}

export interface BuildCairnPermalinkOptions {
  /** Base origin (e.g. `https://arcward.app`). When omitted, returns a path+query URL. */
  readonly origin?: string;
  /** Optional ring overrides to preserve in the formatted address (e.g. `{ class: 'ringlet' }`). */
  readonly overrides?: RingOverrides;
  /** Feature flags to include on the shared URL. Defaults to `[SIGNAL_CAIRNS_FLAG]`. */
  readonly flags?: readonly string[];
}

function roundKm(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
}

/**
 * Formats an exact `/r/<ring>/<sector>/<x>,<y>` permalink via `@arcward/address` plus a
 * strictly encoded `?cairn=<kind>.<code>` preview token (never raw free text).
 */
export function buildCairnPermalink(
  spec: RingSpec,
  cairn: { readonly kind: CairnKind; readonly pos: RingPos; readonly phrase: CairnPhrase },
  opts?: BuildCairnPermalinkOptions | null,
): string {
  const safeOpts: BuildCairnPermalinkOptions = opts && typeof opts === 'object' ? opts : {};
  const sec = sectorOf(spec, cairn.pos);
  const flags = Array.isArray(safeOpts.flags) ? [...safeOpts.flags] : [SIGNAL_CAIRNS_FLAG];
  if (!flags.includes(SIGNAL_CAIRNS_FLAG)) flags.push(SIGNAL_CAIRNS_FLAG);

  const overrides: RingOverrides =
    safeOpts.overrides && typeof safeOpts.overrides === 'object'
      ? { ...safeOpts.overrides }
      : spec.ringClass && spec.ringClass !== 'great'
        ? { ringClass: spec.ringClass }
        : {};

  const path = formatAddress({
    ring: spec.name,
    overrides,
    sector: sec.sector,
    x: roundKm(sec.x),
    y: roundKm(sec.y),
    flags,
  });

  const code = encodeCairnPhraseCode(cairn.phrase);
  const sep = path.includes('?') ? '&' : '?';
  const relative = `${path}${sep}${CAIRN_QUERY_PARAM}=${cairn.kind}.${code}`;
  if (typeof safeOpts.origin !== 'string' || !safeOpts.origin) return relative;
  const trimmedOrigin = safeOpts.origin.endsWith('/')
    ? safeOpts.origin.slice(0, -1)
    : safeOpts.origin;
  return `${trimmedOrigin}${relative}`;
}

const CAIRN_TOKEN_RE = /^(trail|beacon)\.([0-9a-z]{4})$/;

/**
 * Parses and strictly validates `?cairn=<kind>.<code>` from a query string. Returns `null` for
 * any malformed, tampered, or out-of-range token so raw URL strings are never displayed.
 */
export function parseCairnPermalinkParam(search: string): ParsedCairnPreview | null {
  if (typeof search !== 'string' || !search) return null;
  let raw: string | null = null;
  try {
    raw = new URLSearchParams(search).get(CAIRN_QUERY_PARAM);
  } catch {
    return null;
  }
  if (!raw) return null;
  const m = CAIRN_TOKEN_RE.exec(raw.trim());
  if (!m) return null;
  const kind = m[1] as CairnKind;
  const code = m[2];
  if (!code) return null;
  const phrase = decodeCairnPhraseCode(code);
  if (!phrase) return null;
  return {
    kind,
    phrase,
    label: formatCairnPhrase(phrase),
  };
}
