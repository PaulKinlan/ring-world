// Cold-boot gzip bundle budget ratchet (#5445).
// Checks emitted `apps/web/dist/index.html`, initial `<script>` / `<link>` preload assets, and
// lazy `onboarding-boot-*.js` against explicit gzip ceilings when `dist/` exists.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Explicit gzip ceilings ratcheted cleanly above the post-Wave 62-63 baseline (`70,587 B` bare `/`, `284,832 B` Frame-1 `default-passes`). */
export const COLD_BOOT_BUDGET_BYTES = {
  /** Gzip bytes for bare `/` `index.html` + initial `<script>` / `<link>` graph (`159,584 B -> 70,587 B` gz). */
  initialHtmlAndPreloadGz: 75_000,
  /** Gzip bytes for `assets/onboarding-boot-*.js` lazy chunk (baseline: 46,598 B). */
  onboardingBootGz: 90_000,
  /** Gzip bytes for Frame-1 `assets/default-passes-*.js` render chunk (`747,431 B gz9 -> 284,832 B` gz). */
  frame1DefaultPassesGz: 310_000,
} as const;

export interface BundleBudgetOptions {
  /** Fail instead of skipping cleanly when `apps/web/dist/index.html` has not been built. */
  readonly requireDist?: boolean;
  /** Override byte ceilings (primarily for unit tests). */
  readonly budgets?: {
    readonly initialHtmlAndPreloadGz: number;
    readonly onboardingBootGz: number;
    readonly frame1DefaultPassesGz?: number;
  };
}

interface ChunkSize {
  readonly name: string;
  readonly gz: number;
}

const ASSET_ATTR_RE =
  /<(?:script|link)\b[^>]*(?:src|href)="\/?(?:\.\/)?(assets\/[^"?#]+\.(?:js|mjs|css|wasm))"/gi;
const JS_CHUNK_REF_RE = /["'`](?:\.?\/|\/?assets\/)([A-Za-z0-9._-]+\.(?:m?js))["'`]/g;
const ONBOARDING_BOOT_CHUNK_RE = /^onboarding-boot-.*\.(?:m?js)$/;
const RENDER_BOOT_CHUNK_RE = /^render-boot-.*\.(?:m?js)$/;
const DEFAULT_PASSES_CHUNK_RE = /^default-passes-.*\.(?:m?js)$/;

function collectChunksByRefOrSingleDisk(
  assetsDir: string,
  seedChunks: readonly string[],
  targetRe: RegExp,
): string[] {
  const visited = new Set<string>();
  let frontier: string[] = [];
  const active = new Set<string>();

  for (const name of seedChunks) {
    if (targetRe.test(name)) active.add(name);
    if (!visited.has(name)) {
      visited.add(name);
      frontier.push(name);
    }
  }

  // Breadth-first by hop depth from the active seed chunks so stale leftover dist/assets
  // fragments from prior local builds are ignored (#5527).
  while (frontier.length > 0 && active.size === 0) {
    const nextFrontier: string[] = [];
    for (const chunkName of frontier) {
      const fullPath = join(assetsDir, chunkName);
      if (!existsSync(fullPath)) continue;
      const src = readFileSync(fullPath, 'utf8');
      for (const match of src.matchAll(JS_CHUNK_REF_RE)) {
        const dep = match[1];
        if (!dep || !existsSync(join(assetsDir, dep))) continue;
        if (targetRe.test(dep)) active.add(dep);
        if (!visited.has(dep)) {
          visited.add(dep);
          nextFrontier.push(dep);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (active.size > 0) return [...active].sort();

  const onDisk = readdirSync(assetsDir)
    .filter((f) => targetRe.test(f))
    .sort();
  return onDisk.length === 1 ? onDisk : [];
}

function formatTopChunks(chunks: readonly ChunkSize[]): string {
  return [...chunks]
    .sort((a, b) => b.gz - a.gz || (a.name < b.name ? -1 : 1))
    .slice(0, 6)
    .map((c) => `${c.name} (${c.gz} B gz)`)
    .join(', ');
}

/** Verifies cold-boot gzip byte budgets under `apps/web/dist` when present. */
export function checkBundleBudget(root: string, options: BundleBudgetOptions = {}): string[] {
  const budgets = options.budgets ?? COLD_BOOT_BUDGET_BYTES;
  const distDir = join(root, 'apps/web/dist');
  const htmlPath = join(distDir, 'index.html');

  if (!existsSync(htmlPath)) {
    return options.requireDist
      ? [
          'bundle-budget: apps/web/dist/index.html missing (run pnpm --filter @arcward/web build first)',
        ]
      : [];
  }

  const errors: string[] = [];
  const htmlBuf = readFileSync(htmlPath);
  const htmlText = htmlBuf.toString('utf8');
  const htmlGz = gzipSync(htmlBuf).length;

  const seenAssets = new Set<string>();
  const coldChunks: ChunkSize[] = [{ name: 'index.html', gz: htmlGz }];
  let totalColdGz = htmlGz;

  for (const match of htmlText.matchAll(ASSET_ATTR_RE)) {
    const assetRel = match[1];
    if (!assetRel || seenAssets.has(assetRel)) continue;
    seenAssets.add(assetRel);
    const full = join(distDir, assetRel);
    if (!existsSync(full)) {
      errors.push(`bundle-budget: apps/web/dist/index.html references missing asset ${assetRel}`);
      continue;
    }
    const gz = gzipSync(readFileSync(full)).length;
    totalColdGz += gz;
    coldChunks.push({ name: assetRel.replace(/^assets\//, ''), gz });
  }

  if (totalColdGz > budgets.initialHtmlAndPreloadGz) {
    errors.push(
      `bundle-budget: cold-boot HTML+preload graph is ${totalColdGz} B gz (budget ${budgets.initialHtmlAndPreloadGz} B gz; top: ${formatTopChunks(coldChunks)})`,
    );
  }

  const assetsDir = join(distDir, 'assets');
  if (existsSync(assetsDir)) {
    const measureChunks = (names: readonly string[]): ChunkSize[] =>
      names.map((f) => ({
        name: f,
        gz: gzipSync(readFileSync(join(assetsDir, f))).length,
      }));
    const initialJsChunks = [...seenAssets]
      .filter((rel) => rel.endsWith('.js') || rel.endsWith('.mjs'))
      .map((rel) => rel.replace(/^assets\//, ''));
    const obChunks = measureChunks(
      collectChunksByRefOrSingleDisk(assetsDir, initialJsChunks, ONBOARDING_BOOT_CHUNK_RE),
    );

    const obTotalGz = obChunks.reduce((sum, c) => sum + c.gz, 0);
    if (obTotalGz > budgets.onboardingBootGz) {
      errors.push(
        `bundle-budget: onboarding-boot chunk is ${obTotalGz} B gz (budget ${budgets.onboardingBootGz} B gz; chunks: ${formatTopChunks(obChunks)})`,
      );
    }

    const renderBootSeeds = readdirSync(assetsDir)
      .filter((f) => RENDER_BOOT_CHUNK_RE.test(f))
      .sort();
    const defaultPassesChunks = measureChunks(
      collectChunksByRefOrSingleDisk(assetsDir, renderBootSeeds, DEFAULT_PASSES_CHUNK_RE),
    );
    const frame1Budget =
      budgets.frame1DefaultPassesGz ?? COLD_BOOT_BUDGET_BYTES.frame1DefaultPassesGz;
    const defaultPassesTotalGz = defaultPassesChunks.reduce((sum, c) => sum + c.gz, 0);
    if (defaultPassesTotalGz > frame1Budget) {
      errors.push(
        `bundle-budget: Frame-1 default-passes chunk is ${defaultPassesTotalGz} B gz (budget ${frame1Budget} B gz; chunks: ${formatTopChunks(defaultPassesChunks)})`,
      );
    }
  }

  return errors;
}

const WEB_BUILD_TASK_RE = /^@arcward\/web:build:/m;
const WEB_BUILD_FAILED_RE = /@arcward\/web#build\b/;

function stripAnsi(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0x1b && text.charCodeAt(i + 1) === 0x5b) {
      i += 2;
      while (i < text.length && text.charCodeAt(i) !== 0x6d) i++;
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * True when Turbo Phase 2a executed (or cache-restored) `@arcward/web:build` without failing it.
 */
export function didWebBuildSucceed(turboOutput: string): boolean {
  const clean = stripAnsi(turboOutput);
  return WEB_BUILD_TASK_RE.test(clean) && !WEB_BUILD_FAILED_RE.test(clean);
}

/**
 * Evaluates `checkBundleBudget` with `requireDist: true` only after Phase 2a `@arcward/web:build`
 * has produced fresh `apps/web/dist` output, avoiding stale pre-build `dist/` false failures (#5477).
 */
export function runPostBuildBundleBudget(
  root: string,
  turboOutput: string,
  noBuild: boolean,
  options: Omit<BundleBudgetOptions, 'requireDist'> = {},
): boolean {
  if (noBuild || !didWebBuildSucceed(turboOutput)) return true;
  console.log('\n▶ bundle-budget ratchet (post-build)');
  const errors = checkBundleBudget(root, { ...options, requireDist: true });
  if (errors.length > 0) {
    for (const err of errors) console.error(`  ${err}`);
    console.error('  bundle-budget: FAILED');
    return false;
  }
  console.log('  bundle-budget: passed');
  return true;
}
