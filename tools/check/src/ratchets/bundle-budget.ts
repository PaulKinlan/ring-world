// Cold-boot gzip bundle budget ratchet (#5445).
// Checks emitted `apps/web/dist/index.html`, initial `<script>` / `<link>` preload assets, and
// the lazy `onboarding-boot`, `boot-features`, `worldgen-boot` and Frame-1 `default-passes`
// chunks against explicit gzip ceilings when `dist/` exists.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * Explicit gzip ceilings above the `38ed70f1e` / `29035e80f` builds (#6869, #6870, #6872, #6873,
 * #6882, #6943): bare `/` `71,117 B` (`7` initial assets), `onboarding-boot` `46,415 B`,
 * `boot-features` `51,425 B`, `worldgen-boot` `7,348 B`, Frame-1 `default-passes` `180,300 B`.
 */
export const COLD_BOOT_BUDGET_BYTES = {
  /** Gzip bytes for bare `/` `index.html` + initial `<script>` / `<link>` graph (`71,117 B` gz on `29035e80f`). */
  initialHtmlAndPreloadGz: 72_500,
  /** Gzip bytes for `assets/onboarding-boot-*.js` lazy chunk (`46,415 B` gz on `29035e80f`). */
  onboardingBootGz: 48_000,
  /** Gzip bytes for `assets/boot-features-*.js`, imported by `boot-shell` (`51,425 B` gz on `29035e80f`). */
  bootFeaturesGz: 54_500,
  /** Gzip bytes for `assets/worldgen-boot-*.js` worker entry (`7,348 B` gz on `29035e80f`). */
  worldgenBootGz: 8_000,
  /**
   * Gzip bytes for Frame-1 `assets/default-passes-*.js` render chunk (`180,300 B` gz on `29035e80f`).
   * `188,100`: `@interpolate(flat, either)` for compatibility devices adds `27 B` gz (#7356;
   * `187,984 B` before, `188,011 B` after). `188,200`: scene depth read through the copy on
   * compatibility devices adds `136 B` gz (#7358; `188,011 B` before, `188,147 B` after; the
   * shader rewrite and the copy pass load only on such a device).
   */
  frame1DefaultPassesGz: 188_200,
} as const;

/** Maximum initial `<script>` / `<link>` asset references in cold-boot `index.html` (`7` on `29035e80f`). */
export const MAX_INITIAL_PRELOAD_ASSETS = 8;

export interface BundleBudgetOptions {
  /** Fail instead of skipping cleanly when `apps/web/dist/index.html` has not been built. */
  readonly requireDist?: boolean;
  /** Override byte/count ceilings (primarily for unit tests); omitted optional ceilings use defaults. */
  readonly budgets?: {
    readonly initialHtmlAndPreloadGz: number;
    readonly initialPreloadAssets?: number;
    readonly onboardingBootGz: number;
    readonly bootFeaturesGz?: number;
    readonly worldgenBootGz?: number;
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
const BOOT_FEATURES_CHUNK_RE = /^boot-features-.*\.(?:m?js)$/;
const WORLDGEN_BOOT_CHUNK_RE = /^worldgen-boot-.*\.(?:m?js)$/;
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

  const maxInitialPreloadAssets =
    options.budgets?.initialPreloadAssets ?? MAX_INITIAL_PRELOAD_ASSETS;
  if (seenAssets.size > maxInitialPreloadAssets) {
    errors.push(
      `bundle-budget: cold-boot HTML references ${seenAssets.size} initial preload items (budget ${maxInitialPreloadAssets}; top: ${formatTopChunks(coldChunks.slice(1))})`,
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
    const checkLazyChunk = (
      label: string,
      seeds: readonly string[],
      targetRe: RegExp,
      budget: number,
    ): void => {
      const chunks = measureChunks(collectChunksByRefOrSingleDisk(assetsDir, seeds, targetRe));
      const totalGz = chunks.reduce((sum, c) => sum + c.gz, 0);
      if (totalGz > budget) {
        errors.push(
          `bundle-budget: ${label} chunk is ${totalGz} B gz (budget ${budget} B gz; chunks: ${formatTopChunks(chunks)})`,
        );
      }
    };

    checkLazyChunk(
      'onboarding-boot',
      initialJsChunks,
      ONBOARDING_BOOT_CHUNK_RE,
      budgets.onboardingBootGz,
    );
    checkLazyChunk(
      'boot-features',
      initialJsChunks,
      BOOT_FEATURES_CHUNK_RE,
      budgets.bootFeaturesGz ?? COLD_BOOT_BUDGET_BYTES.bootFeaturesGz,
    );
    checkLazyChunk(
      'worldgen-boot',
      initialJsChunks,
      WORLDGEN_BOOT_CHUNK_RE,
      budgets.worldgenBootGz ?? COLD_BOOT_BUDGET_BYTES.worldgenBootGz,
    );

    const renderBootSeeds = readdirSync(assetsDir)
      .filter((f) => RENDER_BOOT_CHUNK_RE.test(f))
      .sort();
    checkLazyChunk(
      'Frame-1 default-passes',
      renderBootSeeds,
      DEFAULT_PASSES_CHUNK_RE,
      budgets.frame1DefaultPassesGz ?? COLD_BOOT_BUDGET_BYTES.frame1DefaultPassesGz,
    );
  }

  return errors;
}

// runStreaming forwards DAG failures to stderr without capturing them (#7355).
const WEB_BUILD_TASK_RE = /^@arcward\/web:build: (?:cache hit\b|task succeeded$)/m;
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
 * True when the DAG runner built `@arcward/web` or restored its build from cache in Phase 2a.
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
