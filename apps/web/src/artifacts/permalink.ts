import { formatAddress } from '@arcward/address';
import type { RingOverrides, RingPos, RingSpec } from '@arcward/core';
import {
  type CairnPhrase,
  CHIME_MATERIALS,
  CHIME_SCALES,
  type ChimeMaterial,
  type ChimeScale,
  decodeCairnPhraseCode,
  encodeCairnPhraseCode,
  formatCairnPhrase,
  isValidChimeMaterial,
  isValidChimeScale,
  PHYSICAL_ARTIFACTS_FLAG,
} from '@arcward/sim';
import { sectorOf } from '../world.ts';

/** Query parameter carrying an optional validated read-only artifact preview token. */
export const ARTIFACT_QUERY_PARAM = 'artifact';

const SCALE_LABELS: Readonly<Record<ChimeScale, string>> = {
  pentatonic: 'Pentatonic',
  dorian: 'Dorian',
  lydian: 'Lydian',
  harmonic: 'Harmonic',
};

const MATERIAL_LABELS: Readonly<Record<ChimeMaterial, string>> = {
  brass: 'Brass',
  glass: 'Glass',
  stone: 'Stone',
  reed: 'Reed',
};

export type ParsedArtifactPreview =
  | { readonly kind: 'bottle'; readonly phrase: CairnPhrase; readonly label: string }
  | {
      readonly kind: 'chime';
      readonly scale: ChimeScale;
      readonly material: ChimeMaterial;
      readonly label: string;
    };

export interface BuildArtifactPermalinkOptions {
  readonly origin?: string;
  readonly overrides?: RingOverrides;
  readonly flags?: readonly string[];
  /** Preserve shared `/w/` world prefix when active on a shared world. */
  readonly shared?: boolean;
}

/** Maximum accepted URL search string length for `?artifact=` parsing. */
export const MAX_ARTIFACT_SEARCH_LENGTH = 4_096;

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function parseSafeHttpOrigin(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || hasControlChars(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.origin || parsed.origin === 'null') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function roundKm(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const rounded = Math.round(v * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

export function formatChimeLabel(scale: ChimeScale, material: ChimeMaterial): string {
  const scaleLabel =
    typeof scale === 'string' && Object.hasOwn(SCALE_LABELS, scale)
      ? SCALE_LABELS[scale]
      : 'Pentatonic';
  const matLabel =
    typeof material === 'string' && Object.hasOwn(MATERIAL_LABELS, material)
      ? MATERIAL_LABELS[material]
      : 'Brass';
  return `${scaleLabel} · ${matLabel} Chime`;
}

/**
 * Formats an exact `/r/<ring>/<sector>/<x>,<y>` permalink via `@arcward/address` plus a
 * strictly encoded `?artifact=bottle.<code>` or `?artifact=chime.<scale>.<material>` token
 * (zero free text).
 */
export function buildArtifactPermalink(
  spec: RingSpec,
  artifact:
    | { readonly kind: 'bottle'; readonly pos: RingPos; readonly phrase: CairnPhrase }
    | {
        readonly kind: 'chime';
        readonly pos: RingPos;
        readonly scale: ChimeScale;
        readonly material: ChimeMaterial;
      },
  opts: BuildArtifactPermalinkOptions = {},
): string {
  const safeOpts: BuildArtifactPermalinkOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sec = sectorOf(spec, artifact.pos);
  const flags = Array.isArray(safeOpts.flags) ? [...safeOpts.flags] : [PHYSICAL_ARTIFACTS_FLAG];
  if (!flags.includes(PHYSICAL_ARTIFACTS_FLAG)) flags.push(PHYSICAL_ARTIFACTS_FLAG);

  const path = formatAddress({
    ring: spec.name,
    sector: sec.sector,
    x: roundKm(sec.x),
    y: roundKm(sec.y),
    overrides: safeOpts.overrides ?? {},
    flags,
    ...(safeOpts.shared === true ? { shared: true } : {}),
  });

  const token =
    artifact.kind === 'bottle'
      ? `bottle.${encodeCairnPhraseCode(artifact.phrase)}`
      : `chime.${artifact.scale}.${artifact.material}`;
  const sep = path.includes('?') ? '&' : '?';
  const relative = `${path}${sep}${ARTIFACT_QUERY_PARAM}=${encodeURIComponent(token)}`;
  const safeOrigin = parseSafeHttpOrigin(safeOpts.origin);
  if (!safeOrigin) return relative;
  return `${safeOrigin}${relative}`;
}

const BOTTLE_TOKEN_RE = /^bottle\.([0-9a-z]{4})$/;
const CHIME_TOKEN_RE = new RegExp(
  `^chime\\.(${CHIME_SCALES.join('|')})\\.(${CHIME_MATERIALS.join('|')})$`,
);

/** Parses and strictly validates `?artifact=` URL parameters; returns `null` for malformed tokens. */
export function parseArtifactPermalinkParam(search: string): ParsedArtifactPreview | null {
  if (
    typeof search !== 'string' ||
    search.length === 0 ||
    search.length > MAX_ARTIFACT_SEARCH_LENGTH
  ) {
    return null;
  }
  let raw: string | null = null;
  try {
    raw = new URLSearchParams(search).get(ARTIFACT_QUERY_PARAM);
  } catch {
    return null;
  }
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();

  const bm = BOTTLE_TOKEN_RE.exec(trimmed);
  if (bm?.[1]) {
    const phrase = decodeCairnPhraseCode(bm[1]);
    if (!phrase) return null;
    return {
      kind: 'bottle',
      phrase,
      label: formatCairnPhrase(phrase),
    };
  }

  const cm = CHIME_TOKEN_RE.exec(trimmed);
  if (cm?.[1] && cm[2]) {
    if (!isValidChimeScale(cm[1]) || !isValidChimeMaterial(cm[2])) return null;
    return {
      kind: 'chime',
      scale: cm[1],
      material: cm[2],
      label: formatChimeLabel(cm[1], cm[2]),
    };
  }

  return null;
}
