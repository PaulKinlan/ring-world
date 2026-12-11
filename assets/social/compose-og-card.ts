// Reproducible 1200x630 Open Graph / Twitter Card compositor for Arcward (Refs #4823).
// Renders crisp vector typography, the star-in-ring emblem (matching apps/web/public/icon.svg),
// subtle lower-left dark gradient scrims, and frosted-glass habitat badges over bespoke hero
// artwork or real-engine WebGPU captures using headless Chromium, with zero external npm deps.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const OG_CARD_WIDTH = 1200;
export const OG_CARD_HEIGHT = 630;
export const OG_TARGET_MAX_BYTES = 145_000;
export const OG_DEFAULT_QUALITY = 90;

export type OgCardKind = 'home' | 'world';

export interface OgCardSpec {
  readonly id: string;
  readonly filename: `${string}.jpg`;
  readonly kind: OgCardKind;
  readonly eyebrow: string;
  readonly title: string;
  readonly subtitle: string;
  readonly domain?: string;
  /** CSS `object-position` applied to the full-bleed background plate. */
  readonly objectPosition?: string;
}

export interface WorldCaptureSpec extends OgCardSpec {
  readonly kind: 'world';
  readonly address: string;
  readonly flags?: readonly string[];
  readonly settleMs?: number;
}

export const HOME_CARD_SPEC: OgCardSpec = {
  id: 'home',
  filename: 'home.jpg',
  kind: 'home',
  eyebrow: 'REAL-TIME WEBGPU · PROCEDURAL MEGASTRUCTURES',
  title: 'ARCWARD',
  subtitle: 'Explore Procedural Orbital Worlds in WebGPU',
  domain: 'arcward.app',
  objectPosition: '58% 42%',
};

export const WORLD_CARD_SPECS: readonly WorldCaptureSpec[] = [
  {
    id: 'world-small',
    filename: 'world-small.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · OPEN RING',
    title: 'Small Ring',
    subtitle: '5,000 km radius · 320 km wide · 1 g spin',
    domain: 'arcward.app',
    address: '/r/amber-hollow?class=small&t=0.31&alt=240&look=0,14',
    settleMs: 3500,
  },
  {
    id: 'world-tuned',
    filename: 'world-tuned.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · OPEN RING',
    title: 'Tuned Ring',
    subtitle: '100,000 km radius · 20,000 km wide · 1 g spin',
    domain: 'arcward.app',
    address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.285&alt=180&look=6,11',
    settleMs: 3500,
  },
  {
    id: 'world-bishop',
    filename: 'world-bishop.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · OPEN RING',
    title: 'Bishop Ring',
    subtitle: '1,000 km radius · 500 km wide · 1 g spin',
    domain: 'arcward.app',
    address: '/r/bishop-vista?class=bishop&t=0.38&alt=620&look=0,18',
    settleMs: 3500,
  },
  {
    id: 'world-orbital',
    filename: 'world-orbital.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · OPEN RING',
    title: 'Orbital Ring',
    subtitle: '1.86M km radius · 6,000 km wide · 1 g spin',
    domain: 'arcward.app',
    address: '/r/amber-hollow?class=orbital&t=0.725&alt=220&look=8,10',
    settleMs: 3500,
  },
  {
    id: 'world-great',
    filename: 'world-great.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · OPEN RING',
    title: 'Great Ring',
    subtitle: '153M km radius · 1.6M km wide · 1 g spin',
    domain: 'arcward.app',
    address: '/r/amber-hollow/basne-gen/158.72,457.728?class=great&t=0.38&alt=650&look=8,9',
    settleMs: 3500,
  },
  {
    id: 'world-island-three',
    filename: 'world-island-three.jpg',
    kind: 'world',
    eyebrow: "ARCWARD · O'NEILL CYLINDER",
    title: 'Island Three',
    subtitle: '3.2 km radius · 32 km long · 360° terrain barrel',
    domain: 'arcward.app',
    address: '/r/amber-hollow?cylinder=island-three&t=0.44&alt=420&look=90,14',
    flags: ['oneill-cylinder'],
    settleMs: 4000,
  },
  {
    id: 'world-island-three-banded',
    filename: 'world-island-three-banded.jpg',
    kind: 'world',
    eyebrow: "ARCWARD · O'NEILL CYLINDER",
    title: 'Island Three · Banded',
    subtitle: '3.2 km radius · 32 km long · 3 land + 3 glass',
    domain: 'arcward.app',
    address: '/r/amber-hollow?cylinder=island-three-banded&t=0.46',
    flags: ['oneill-cylinder'],
    settleMs: 4000,
  },
  {
    id: 'world-topopolis',
    filename: 'world-topopolis.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · CLOSED HABITAT',
    title: 'Topopolis',
    subtitle: '88.7 km radius · 500 km long · four rivers',
    domain: 'arcward.app',
    address: '/r/amber-hollow?cylinder=topopolis&t=0.42&alt=1800&look=90,10',
    flags: ['oneill-cylinder'],
    settleMs: 4000,
  },
  {
    id: 'world-dusk',
    filename: 'world-dusk.jpg',
    kind: 'world',
    eyebrow: 'ARCWARD · TWILIGHT ARCH',
    title: 'Shadow-Square Dusk',
    subtitle: 'Land in twilight shadow · sunlit arch overhead',
    domain: 'arcward.app',
    address: '/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.762&alt=160&look=180,18',
    settleMs: 3500,
  },
];

export const ALL_OG_CARD_SPECS: readonly OgCardSpec[] = [HOME_CARD_SPEC, ...WORLD_CARD_SPECS];

/** Escapes text for safe interpolation into HTML text nodes and double-quoted attributes. */
export function escapeHtml(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code < 0x20) || code === 0x7f) continue;
    const ch = raw[i] ?? '';
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else if (ch === "'") out += '&#39;';
    else out += ch;
  }
  return out;
}

/** Crisp vector star-in-ring emblem matching `apps/web/public/icon.svg` geometry. */
export function buildStarInRingSvg(sizePx: number): string {
  const s = Math.max(16, Math.round(sizePx));
  return `<svg width="${s}" height="${s}" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <radialGradient id="aw-star-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffe2a8" stop-opacity="0.95"/>
        <stop offset="45%" stop-color="#ffc872" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="#ffc872" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect x="8" y="8" width="496" height="496" rx="112" fill="#0a0d14" fill-opacity="0.86" stroke="#f3f6fb" stroke-opacity="0.22" stroke-width="14"/>
    <circle cx="256" cy="256" r="108" fill="url(#aw-star-glow)"/>
    <circle cx="256" cy="256" r="36" fill="#ffc872"/>
    <ellipse cx="256" cy="256" rx="170" ry="64" stroke="#f3f6fb" stroke-width="24" transform="rotate(-18 256 256)"/>
  </svg>`;
}

/** Builds a self-contained `1200×630` HTML document compositing the card artwork and vector overlay. */
export function buildOgCardHtml(spec: OgCardSpec, imageDataUri: string): string {
  const eyebrow = escapeHtml(spec.eyebrow);
  const title = escapeHtml(spec.title);
  const subtitle = escapeHtml(spec.subtitle);
  const domain = escapeHtml(spec.domain ?? 'arcward.app');
  const safeSrc = escapeHtml(imageDataUri);
  const objPos = escapeHtml(spec.objectPosition ?? '50% 50%');

  if (spec.kind === 'home') {
    const emblem = buildStarInRingSvg(62);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${OG_CARD_WIDTH}px;
    height: ${OG_CARD_HEIGHT}px;
    overflow: hidden;
    background: #0a0d14;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }
  .card {
    position: relative;
    width: ${OG_CARD_WIDTH}px;
    height: ${OG_CARD_HEIGHT}px;
    overflow: hidden;
  }
  .plate {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: ${objPos};
    display: block;
  }
  .scrim {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(ellipse 76% 68% at 14% 94%, rgba(7, 11, 20, 0.88) 0%, rgba(7, 11, 20, 0.62) 48%, rgba(7, 11, 20, 0.0) 82%),
      linear-gradient(12deg, rgba(7, 11, 20, 0.84) 0%, rgba(7, 11, 20, 0.42) 38%, rgba(7, 11, 20, 0.0) 68%),
      linear-gradient(to top, rgba(7, 11, 20, 0.48) 0%, rgba(7, 11, 20, 0.0) 26%);
  }
  .frame {
    position: absolute;
    inset: 18px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 16px;
    pointer-events: none;
  }
  .hero-copy {
    position: absolute;
    left: 52px;
    bottom: 48px;
    max-width: 720px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    width: fit-content;
    padding: 6px 14px;
    border-radius: 999px;
    background: rgba(10, 14, 24, 0.66);
    border: 1px solid rgba(255, 200, 114, 0.36);
    backdrop-filter: blur(12px);
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: 0.16em;
    color: rgba(246, 248, 252, 0.92);
    text-transform: uppercase;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: #ffc872;
    box-shadow: 0 0 10px rgba(255, 200, 114, 0.85);
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .emblem {
    flex: 0 0 auto;
    display: flex;
    filter: drop-shadow(0 8px 20px rgba(0, 0, 0, 0.48));
  }
  .wordmark {
    font-size: 74px;
    line-height: 0.96;
    font-weight: 700;
    letter-spacing: 0.15em;
    color: #f8fafc;
    text-shadow: 0 4px 24px rgba(5, 8, 16, 0.65);
  }
  .accent {
    width: 68px;
    height: 3px;
    border-radius: 999px;
    background: linear-gradient(90deg, #ffc872 0%, rgba(255, 200, 114, 0.18) 100%);
  }
  .subtitle {
    font-size: 24px;
    line-height: 1.3;
    font-weight: 450;
    letter-spacing: 0.01em;
    color: rgba(238, 243, 251, 0.94);
    text-shadow: 0 2px 14px rgba(5, 8, 16, 0.72);
  }
  .domain {
    position: absolute;
    right: 52px;
    bottom: 48px;
    padding: 8px 16px;
    border-radius: 999px;
    background: rgba(10, 14, 24, 0.54);
    border: 1px solid rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(12px);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.09em;
    color: rgba(243, 246, 251, 0.88);
  }
</style>
</head>
<body>
  <div class="card">
    <img class="plate" src="${safeSrc}" alt="" />
    <div class="scrim"></div>
    <div class="frame"></div>
    <div class="hero-copy">
      <div class="eyebrow"><span class="dot"></span>${eyebrow}</div>
      <div class="brand-row">
        <div class="emblem">${emblem}</div>
        <div class="wordmark">${title}</div>
      </div>
      <div class="accent"></div>
      <div class="subtitle">${subtitle}</div>
    </div>
    <div class="domain">${domain}</div>
  </div>
</body>
</html>`;
  }

  const emblem = buildStarInRingSvg(50);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${OG_CARD_WIDTH}px;
    height: ${OG_CARD_HEIGHT}px;
    overflow: hidden;
    background: #0a0d14;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }
  .card {
    position: relative;
    width: ${OG_CARD_WIDTH}px;
    height: ${OG_CARD_HEIGHT}px;
    overflow: hidden;
  }
  .plate {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: ${objPos};
    display: block;
  }
  .scrim {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(ellipse 68% 58% at 18% 92%, rgba(7, 11, 20, 0.62) 0%, rgba(7, 11, 20, 0.0) 74%),
      linear-gradient(to top, rgba(7, 11, 20, 0.44) 0%, rgba(7, 11, 20, 0.0) 32%);
  }
  .frame {
    position: absolute;
    inset: 16px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 14px;
    pointer-events: none;
  }
  .badge {
    position: absolute;
    left: 46px;
    bottom: 42px;
    max-width: 680px;
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 18px 26px 18px 20px;
    border-radius: 18px;
    background: linear-gradient(135deg, rgba(10, 14, 24, 0.78) 0%, rgba(12, 18, 30, 0.64) 100%);
    border: 1px solid rgba(255, 255, 255, 0.20);
    box-shadow:
      0 14px 36px rgba(4, 7, 14, 0.52),
      inset 0 1px 0 rgba(255, 255, 255, 0.16);
    backdrop-filter: blur(18px) saturate(1.35);
  }
  .emblem {
    flex: 0 0 auto;
    display: flex;
  }
  .meta {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .eyebrow {
    font-size: 12.5px;
    font-weight: 700;
    letter-spacing: 0.17em;
    color: #ffc872;
    text-transform: uppercase;
  }
  .title {
    font-size: 34px;
    line-height: 1.1;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: #f8fafc;
  }
  .scale {
    font-size: 16px;
    line-height: 1.3;
    font-weight: 450;
    font-variant-numeric: tabular-nums;
    color: rgba(228, 236, 248, 0.90);
  }
  .domain {
    position: absolute;
    right: 46px;
    bottom: 42px;
    padding: 8px 15px;
    border-radius: 999px;
    background: rgba(10, 14, 24, 0.62);
    border: 1px solid rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(14px);
    font-size: 13.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: rgba(243, 246, 251, 0.88);
  }
</style>
</head>
<body>
  <div class="card">
    <img class="plate" src="${safeSrc}" alt="" />
    <div class="scrim"></div>
    <div class="frame"></div>
    <div class="badge">
      <div class="emblem">${emblem}</div>
      <div class="meta">
        <div class="eyebrow">${eyebrow}</div>
        <div class="title">${title}</div>
        <div class="scale">${subtitle}</div>
      </div>
    </div>
    <div class="domain">${domain}</div>
  </div>
</body>
</html>`;
}

/** Parses width and height from a JPEG byte stream (SOF0/SOF1/SOF2 marker). */
export function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('Invalid JPEG header (missing SOI 0xFFD8)');
  }
  let i = 2;
  while (i + 3 < bytes.length) {
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length) break;
    const marker = bytes[i] as number;
    i += 1;
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (i + 1 >= bytes.length) break;
    const segLen = ((bytes[i] as number) << 8) | (bytes[i + 1] as number);
    if (segLen < 2 || i + segLen > bytes.length) break;
    // SOF0 (0xC0), SOF1 (0xC1), SOF2 (0xC2)
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (segLen < 7) throw new Error('Truncated JPEG SOF segment');
      const height = ((bytes[i + 3] as number) << 8) | (bytes[i + 4] as number);
      const width = ((bytes[i + 5] as number) << 8) | (bytes[i + 6] as number);
      return { width, height };
    }
    i += segLen;
  }
  throw new Error('JPEG SOF dimension marker not found');
}

export interface ComposePageLike {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  setContent(html: string, opts?: { waitUntil?: 'load' | 'domcontentloaded' }): Promise<void>;
  screenshot(opts: { type: 'jpeg'; quality: number }): Promise<Buffer>;
}

/** Infers MIME type from filename extension for data-URI embedding. */
export function mimeForImagePath(filePath: string): 'image/jpeg' | 'image/png' | 'image/webp' {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

/**
 * Composites `inputPath` (PNG/JPEG/WebP) with `spec`'s vector overlay into a `1200×630` JPEG
 * at `outputPath`, stepping JPEG quality within `[82, 90]` so each card stays crisp and compact.
 */
export async function composeOgCardWithPage(
  page: ComposePageLike,
  spec: OgCardSpec,
  inputBytes: Uint8Array,
  inputMime: 'image/jpeg' | 'image/png' | 'image/webp',
  outputPath: string,
  opts?: { maxBytes?: number; qualities?: readonly number[] },
): Promise<{ width: number; height: number; bytes: number; quality: number }> {
  const dataUri = `data:${inputMime};base64,${Buffer.from(inputBytes).toString('base64')}`;
  const html = buildOgCardHtml(spec, dataUri);
  await page.setViewportSize({ width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT });
  await page.setContent(html, { waitUntil: 'load' });

  const qualities = opts?.qualities ?? [OG_DEFAULT_QUALITY, 86, 82];
  const maxBytes = opts?.maxBytes ?? OG_TARGET_MAX_BYTES;
  let chosen: Buffer | null = null;
  let chosenQuality = qualities[qualities.length - 1] ?? 82;

  for (const q of qualities) {
    const buf = await page.screenshot({ type: 'jpeg', quality: q });
    chosen = buf;
    chosenQuality = q;
    if (buf.length <= maxBytes) break;
  }
  if (!chosen) throw new Error(`Failed to render JPEG for ${spec.id}`);
  const dims = parseJpegDimensions(chosen);
  if (dims.width !== OG_CARD_WIDTH || dims.height !== OG_CARD_HEIGHT) {
    throw new Error(
      `Expected ${OG_CARD_WIDTH}x${OG_CARD_HEIGHT} JPEG for ${spec.id}, got ${dims.width}x${dims.height}`,
    );
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, chosen);
  return { width: dims.width, height: dims.height, bytes: chosen.length, quality: chosenQuality };
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(thisDir, '../..');
  const defaultInput = resolve(thisDir, 'sources/og-hero-v1-dawn.jpg');
  const defaultOut = resolve(repoRoot, 'apps/web/public/og/home.jpg');

  let inputPath = defaultInput;
  let outputPath = defaultOut;
  let cardId = 'home';
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--input' && args[i + 1]) {
      inputPath = resolve(args[++i] as string);
    } else if (a === '--output' && args[i + 1]) {
      outputPath = resolve(args[++i] as string);
    } else if (a === '--card' && args[i + 1]) {
      cardId = args[++i] as string;
    } else if (a === '--home') {
      cardId = 'home';
    }
  }

  const spec = ALL_OG_CARD_SPECS.find((c) => c.id === cardId);
  if (!spec) {
    throw new Error(
      `Unknown --card "${cardId}". Valid IDs: ${ALL_OG_CARD_SPECS.map((c) => c.id).join(', ')}`,
    );
  }

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: OG_CARD_WIDTH, height: OG_CARD_HEIGHT },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const raw = await readFile(inputPath);
    const res = await composeOgCardWithPage(
      page,
      spec,
      raw,
      mimeForImagePath(inputPath),
      outputPath,
    );
    console.log(
      `composited ${spec.id} -> ${outputPath} (${res.width}x${res.height}, ${(res.bytes / 1024).toFixed(1)} kB, q=${res.quality})`,
    );
  } finally {
    await browser.close();
  }
}

const isEntry =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntry) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
