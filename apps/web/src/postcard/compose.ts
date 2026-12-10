// Pure caption/filename formatting and 2D canvas compositor for one-click postcard exports (#251).
// Formatting helpers are zero-DOM so they execute and are tested directly under Node.
import { formatAddress } from '@arcward/address';
import {
  floorMod,
  type RingClass,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { embedPostcardPngMetadata, type PostcardPngMetadata } from './png-meta.ts';

/** Maximum output width or height (px) when scaling exports to prevent canvas allocation OOM. */
export const MAX_POSTCARD_DIM_PX = 4096;
export const MAX_POSTCARD_OPTION_B_PAIRS = 12;

const MAX_DISPLAY_URL_CHARS = 96;

function stripPostcardControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

/** Overflow-safe wrapped absolute arc coordinate in `[0, circ)` (finite even at `ts0 = 1e305`). */
export function wrapPostcardAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const tsPart =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(ts0, tilesPerRing) * TILE_BASE_M
      : 0;
  const wrapped = floorMod(tsPart + floorMod(s, circumferenceM), circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

const RING_CLASS_LABELS: Record<RingClass, string> = {
  great: 'Great Ring',
  tuned: 'Tuned Ring',
  small: 'Small Ring',
  orbital: 'Orbital Ring',
  bishop: 'Bishop Ring',
};

/** Curated postcard biome labels across all 26 live `@arcward/worldgen` generators (plus 27+ fallback). */
const GENERATOR_POSTCARD_LABELS: Readonly<Record<string, string>> = {
  'ring-v1': 'Classic Ring',
  'oneill-habitat-v1': "O'Neill Cylinder",
  'topopolis-v1': 'Topopolis',
  'oneill-banded-v1': "O'Neill Banded",
  'volcanic-caldera-v1': 'Volcanic Caldera',
  'glacial-icecap-v1': 'Glacial Icecap',
  'alpine-fjord-v1': 'Alpine Fjord',
  'braided-delta-v1': 'Braided Delta',
  'coral-atoll-v1': 'Coral Atoll',
  'archipelago-v1': 'Archipelago',
  'karst-towers-v1': 'Karst Towers',
  'canyon-rift-v1': 'Canyon Rift',
  'cloud-forest-v1': 'Cloud Forest',
  'salt-flats-v1': 'Salt Flats',
  'desert-dunes-v1': 'Desert Dunes',
  'mesa-buttes-v1': 'Mesa Buttes',
  'basalt-columns-v1': 'Basalt Columns',
  'terraced-garden-v1': 'Terraced Garden',
  'fist-of-god-v1': 'Fist of God',
  'badlands-hoodoos-v1': 'Painted Badlands',
  'glacial-lagoons-v1': 'Glacial Lagoons',
  'sea-stacks-v1': 'Sea-Stack Headlands',
  'limestone-cenotes-v1': 'Limestone Cenotes',
  'mangrove-deltas-v1': 'Mangrove Deltas',
  'obsidian-steppes-v1': 'Obsidian Steppes',
  'bioluminescent-fjords-v1': 'Bioluminescent Fjords',
  'redwood-calderas-v1': 'Redwood Calderas',
};

/** Returns all curated generator IDs mapped in postcard biome labels (`26/26` live parity). */
export function listPostcardGeneratorIds(): readonly string[] {
  return Object.keys(GENERATOR_POSTCARD_LABELS);
}

/** Prototype-key-safe check for whether a world generator ID has a curated postcard biome label. */
export function hasCuratedPostcardGenerator(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const clean = id.trim().toLowerCase();
  return clean.length > 0 && Object.hasOwn(GENERATOR_POSTCARD_LABELS, clean);
}

/** Formats any built-in (`26/26`) or future (`27+`) world generator ID as a concise postcard biome label. */
export function formatPostcardGeneratorLabel(generator: string | null | undefined): string {
  if (typeof generator !== 'string') return '';
  const clean = generator.trim().toLowerCase();
  if (!clean) return '';
  if (Object.hasOwn(GENERATOR_POSTCARD_LABELS, clean)) {
    return GENERATOR_POSTCARD_LABELS[clean] as string;
  }
  const stripped = clean
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!stripped) return '';
  return stripped.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Normalizes O'Neill Option B land/window pair count (`even 6 -> 3`, `odd 3 -> 3`,
 * omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` -> `3`; explicit
 * `bands: 1` Option A or open `ends !== 'caps'` rings -> `0`).
 */
export function resolvePostcardOptionBBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const n = Math.floor(spec.bands);
    if (n < 2) return 0;
    const pairs = n % 2 === 0 ? Math.floor(n / 2) : n;
    return Math.min(MAX_POSTCARD_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Formats an O'Neill Option B strip label (`Land Strip k/N` or `Glass Window Strip k/N`), or `''` on non-Option-B worlds. */
export function resolvePostcardOptionBStripLabel(
  spec:
    | (Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> & { readonly generator?: string })
    | null
    | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
): string {
  const pairs = resolvePostcardOptionBBandPairs(spec);
  if (pairs <= 0 || !pos || typeof pos !== 'object' || Array.isArray(pos) || !spec) return '';
  const circ = spec.circumferenceM;
  if (typeof circ !== 'number' || !Number.isFinite(circ) || circ <= 0) return '';
  if (
    typeof pos.ts0 !== 'number' ||
    !Number.isFinite(pos.ts0) ||
    typeof pos.s !== 'number' ||
    !Number.isFinite(pos.s)
  ) {
    return '';
  }
  const wrappedS = wrapPostcardAbsS(pos, circ);
  const stripCount = pairs * 2;
  const stripIdx = Math.floor((wrappedS / circ) * stripCount) % stripCount;
  const isWindow = stripIdx % 2 === 1;
  const stripNum = Math.floor(stripIdx / 2) + 1;
  return isWindow ? `Glass Window Strip ${stripNum}/${pairs}` : `Land Strip ${stripNum}/${pairs}`;
}

export interface PostcardCaptionInput {
  readonly address: WorldAddress;
  readonly ringClass?: RingClass | string;
  readonly dayFraction?: number;
  readonly origin: string;
  /** Optional world generator ID (`26/26` curated + `27+` fallback; `'ring-v1'` omitted for brevity). */
  readonly generator?: string;
  /** Optional O'Neill Option B strip label (`Land Strip k/N` / `Glass Window Strip k/N`). */
  readonly optionBStrip?: string;
}

export interface PostcardCaption {
  readonly title: string;
  readonly subtitle: string;
  readonly fullUrl: string;
  readonly displayUrl: string;
  readonly clock: string;
  readonly line: string;
}

export interface PostcardSize {
  readonly width: number;
  readonly height: number;
  readonly appliedScale: number;
}

export interface ComposePostcardOptions {
  /** Requested scale multiplier (`1` = native canvas pixels, `2` = 2× export capped at 4096 px). */
  readonly scale?: 1 | 2;
  /** Optional caption stamped onto a subtle dark gradient bar along the bottom edge. */
  readonly caption?: PostcardCaption | null;
  /** Canonical world share URL embedded into PNG `tEXt` metadata even when `caption` is `null`. */
  readonly embedUrl?: string;
  /** Optional explicit PNG `tEXt` metadata fields overriding `embedUrl` / `caption`. */
  readonly metadata?: Partial<PostcardPngMetadata>;
}

/** Resolves normalized PNG `tEXt` metadata for a postcard export, or `null` when no URL is given. */
export function buildPostcardPngMetadata(
  options: Pick<ComposePostcardOptions, 'caption' | 'embedUrl' | 'metadata'> = {},
): PostcardPngMetadata | null {
  const url = options.metadata?.url ?? options.embedUrl ?? options.caption?.fullUrl;
  if (!url) return null;
  const source = options.metadata?.source ?? url;
  const software = options.metadata?.software ?? 'Arcward';
  const title = options.metadata?.title ?? options.caption?.title;
  const description = options.metadata?.description ?? options.caption?.subtitle;
  return {
    url,
    ...(source ? { source } : {}),
    ...(software ? { software } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
  };
}

/** Formats a ring day fraction in `[0, 1)` as `HH:MM` (wrapping out-of-range values cleanly). */
export function formatPostcardClock(dayFraction: number | undefined): string {
  if (dayFraction === undefined || !Number.isFinite(dayFraction)) return '';
  const wrapped = ((dayFraction % 1) + 1) % 1;
  const totalMinutes = Math.floor(wrapped * 24 * 60) % (24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** Human-readable ring class label matching Arcward's ring presets. */
export function formatRingClassLabel(ringClass: RingClass | string | undefined): string {
  if (typeof ringClass !== 'string') return '';
  const trimmed = ringClass.trim();
  if (!trimmed) return '';
  if (Object.hasOwn(RING_CLASS_LABELS, trimmed)) {
    const known = RING_CLASS_LABELS[trimmed as RingClass];
    if (known) return known;
  }
  const titled = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return titled.endsWith('Ring') ? titled : `${titled} Ring`;
}

/** Builds the canonical full share URL and a compact protocol-free caption display link. */
export function formatPostcardUrl(
  address: WorldAddress,
  origin: string,
): { fullUrl: string; displayUrl: string } {
  const rawPath = formatAddress(address);
  const path = rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : '/';
  let fullUrl = path;
  if (typeof origin === 'string' && origin.trim().length > 0 && origin.trim() !== 'null') {
    try {
      const parsedOrigin = new URL(origin.trim());
      if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
        fullUrl = new URL(path, parsedOrigin.origin).href;
      }
    } catch {
      // Opaque origins (`'null'` in sandboxed iframes or `file://`) cannot serve as a URL base.
      fullUrl = path;
    }
  }
  const stripped = fullUrl.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  const displayUrl =
    stripped.length > MAX_DISPLAY_URL_CHARS
      ? `${stripped.slice(0, MAX_DISPLAY_URL_CHARS - 1)}…`
      : stripped;
  return { fullUrl, displayUrl };
}

/** Builds structured and single-line postcard metadata for the active world address. */
export function formatPostcardCaption(input: PostcardCaptionInput): PostcardCaption {
  const title = stripPostcardControlChars(input.address.ring).trim() || 'arcward';
  const classLabel = stripPostcardControlChars(formatRingClassLabel(input.ringClass)).trim();
  const rawGen =
    typeof input.generator === 'string'
      ? stripPostcardControlChars(input.generator).trim().toLowerCase()
      : '';
  const biomeLabel = rawGen && rawGen !== 'ring-v1' ? formatPostcardGeneratorLabel(rawGen) : '';
  const stripLabel =
    typeof input.optionBStrip === 'string'
      ? stripPostcardControlChars(input.optionBStrip).trim()
      : '';
  const sector =
    typeof input.address.sector === 'string'
      ? stripPostcardControlChars(input.address.sector).trim()
      : '';
  const clock = formatPostcardClock(input.dayFraction ?? input.address.t);
  const { fullUrl, displayUrl } = formatPostcardUrl(input.address, input.origin);
  const metaParts = [classLabel, biomeLabel, stripLabel, sector, clock].filter(
    (part) => part.length > 0,
  );
  const subtitle = metaParts.join(' · ');
  const line = [title, ...metaParts, displayUrl].filter((part) => part.length > 0).join(' · ');
  return { title, subtitle, fullUrl, displayUrl, clock, line };
}

/** Produces a filesystem-safe download filename such as `arcward-amber-hollow-12-14.png`. */
export function postcardFilename(ringName: string, clock: string): string {
  const rawName = typeof ringName === 'string' ? ringName : '';
  const rawClock = typeof clock === 'string' ? clock : '';
  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
  const safeRing = slug || 'ring';
  const safeClock = rawClock.replace(/[^0-9]/g, '');
  if (safeClock.length === 4) {
    return `arcward-${safeRing}-${safeClock.slice(0, 2)}-${safeClock.slice(2, 4)}.png`;
  }
  return `arcward-${safeRing}.png`;
}

/** Computes output dimensions for a requested integer scale capped at `maxDimPx`. */
export function computePostcardSize(
  sourceWidth: number,
  sourceHeight: number,
  requestedScale: number = 1,
  maxDimPx: number = MAX_POSTCARD_DIM_PX,
): PostcardSize {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    !(sourceWidth > 0 && sourceHeight > 0)
  ) {
    throw new RangeError(
      `postcard source dimensions must be positive (${sourceWidth}×${sourceHeight})`,
    );
  }
  const safeScale = requestedScale > 0 && Number.isFinite(requestedScale) ? requestedScale : 1;
  const safeMax = Number.isFinite(maxDimPx) && maxDimPx >= 1 ? maxDimPx : MAX_POSTCARD_DIM_PX;
  const maxSource = Math.max(sourceWidth, sourceHeight);
  const clampedScale = Math.min(safeScale, safeMax / maxSource);
  const width = Math.max(1, Math.round(sourceWidth * clampedScale));
  const height = Math.max(1, Math.round(sourceHeight * clampedScale));
  return { width, height, appliedScale: clampedScale };
}

function fitTextEnd(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0 || !text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : '';
}

function drawCaptionStamp(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  caption: PostcardCaption,
): void {
  const unit = Math.max(11, Math.min(28, Math.round(Math.min(width, height) * 0.022)));
  const padX = Math.round(unit * 1.65);
  const padBottom = Math.round(unit * 1.25);
  const scrimHeight = Math.round(Math.max(unit * 6.2, height * 0.16));
  const scrimTop = height - scrimHeight;

  const grad = ctx.createLinearGradient(0, scrimTop, 0, height);
  grad.addColorStop(0, 'rgba(7, 10, 16, 0)');
  grad.addColorStop(0.55, 'rgba(7, 10, 16, 0.36)');
  grad.addColorStop(1, 'rgba(7, 10, 16, 0.78)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, scrimTop, width, scrimHeight);

  const innerW = Math.max(0, width - padX * 2);
  if (innerW < unit * 4) return;

  const ruleY = Math.round(height - padBottom - unit * 2.55) + 0.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = Math.max(1, Math.round(unit / 14));
  ctx.beginPath();
  ctx.moveTo(padX, ruleY);
  ctx.lineTo(width - padX, ruleY);
  ctx.stroke();

  // Warm amber accent notch tying the stamp to Arcward's overlay accent palette.
  ctx.fillStyle = 'rgba(232, 184, 109, 0.92)';
  ctx.fillRect(padX, ruleY - ctx.lineWidth, Math.round(unit * 1.8), ctx.lineWidth * 2);

  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = Math.round(unit * 0.35);

  const linkFontSize = Math.max(10, Math.round(unit * 0.78));
  const linkFont = `500 ${linkFontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  ctx.font = linkFont;
  const maxLinkW = width >= 640 ? innerW * 0.44 : 0;
  const fittedLink = maxLinkW > 0 ? fitTextEnd(ctx, caption.displayUrl, maxLinkW) : '';
  const linkW = fittedLink ? ctx.measureText(fittedLink).width : 0;
  const leftMaxW = fittedLink ? Math.max(unit * 4, innerW - linkW - unit * 1.4) : innerW;

  const titleFontSize = Math.round(unit * 1.18);
  const subFontSize = Math.max(10, Math.round(unit * 0.82));
  const baselineSub = height - padBottom;
  const baselineTitle = caption.subtitle ? baselineSub - Math.round(unit * 1.12) : baselineSub;

  ctx.font = `600 ${titleFontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  ctx.fillStyle = 'rgba(246, 248, 252, 0.96)';
  ctx.textAlign = 'left';
  ctx.fillText(fitTextEnd(ctx, caption.title, leftMaxW), padX, baselineTitle);

  if (caption.subtitle) {
    ctx.font = `400 ${subFontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillStyle = 'rgba(214, 222, 236, 0.84)';
    ctx.fillText(fitTextEnd(ctx, caption.subtitle, leftMaxW), padX, baselineSub);
  }

  if (fittedLink) {
    ctx.font = linkFont;
    ctx.fillStyle = 'rgba(214, 222, 236, 0.78)';
    ctx.textAlign = 'right';
    ctx.fillText(fittedLink, width - padX, baselineSub);
  }

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
}

/**
 * Composites a clean captured frame with optional scaling and atmospheric address stamp into a
 * lossless PNG `Blob`.
 */
export async function composePostcardBlob(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  options: ComposePostcardOptions = {},
): Promise<{ blob: Blob; width: number; height: number }> {
  const { width, height } = computePostcardSize(sourceWidth, sourceHeight, options.scale ?? 1);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable for postcard export');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);

    if (options.caption) {
      drawCaptionStamp(ctx, width, height, options.caption);
    }

    const rawBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error('Failed to encode postcard PNG'));
      }, 'image/png');
    });

    const pngMeta = buildPostcardPngMetadata(options);
    if (!pngMeta) return { blob: rawBlob, width, height };
    const encoded = embedPostcardPngMetadata(new Uint8Array(await rawBlob.arrayBuffer()), pngMeta);
    return {
      blob: new Blob([encoded.buffer as ArrayBuffer], { type: 'image/png' }),
      width,
      height,
    };
  } finally {
    // Release backing store eagerly even when drawImage or toBlob fails.
    canvas.width = 0;
    canvas.height = 0;
  }
}
