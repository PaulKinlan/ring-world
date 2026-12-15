// Production-only Vite plugin consolidating bare `/` default-on lazy dynamic imports into one
// virtual barrel chunk (`#5607`), eliminating ~45 90-byte Rolldown ESM namespace facade files
// while keeping `index.html` preloads (`#5560`) and all opt-in features strictly untouched.
import { dirname, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';

export const DEFAULT_BOOT_BARREL_ID = 'virtual:arcward-default-boot-barrel';
const RESOLVED_DEFAULT_BOOT_BARREL_ID = `\0${DEFAULT_BOOT_BARREL_ID}`;

export const WORLD_BOOT_BARREL_ID = 'virtual:arcward-world-boot-barrel';
const RESOLVED_WORLD_BOOT_BARREL_ID = `\0${WORLD_BOOT_BARREL_ID}`;

/**
 * Core bare `/` dynamic-import targets (canonical paths relative to `apps/web/`) bundled
 * behind `virtual:arcward-default-boot-barrel` during `vite build` (`#5607`, `#6443`).
 *
 * Strictly excludes `dropOnLowStart` world modules (`WORLD_BOOT_BARREL_MODULES`),
 * `onboarding-boot.ts`, `integration/start-view.ts`, `world-lab/boot.ts`,
 * `ring-minimap/boot.ts`, `audio-director/*`, `audio/ambience-boot.ts` (skipped on bare `/`
 * whenever `audio-soundscape` + `audio-director` are both active), `flag-hub/boot.ts` and
 * `panels/flag-hub/panel.ts` (deferred behind `flag-hub/stub.ts`, `#6564`), all opt-in
 * features, and all workers.
 */
export const DEFAULT_BOOT_BARREL_MODULES: readonly string[] = [
  'src/atlas-store/boot.ts',
  'src/audio/soundscape-boot.ts',
  'src/audio/stings-boot.ts',
  'src/compat-request/watch.ts',
  'src/contextual-hud/boot.ts',
  'src/controls-guide/stub.ts',
  'src/crash-replay/boot.ts',
  'src/first-lap/boot.ts',
  'src/first-light/boot.ts',
  'src/flag-hub/stub.ts',
  'src/glass-hud/options-toggle.ts',
  'src/live-presence/stub.ts',
  'src/mobile/quality/apply-tier.ts',
  'src/options-drawer/bindings-editor.ts',
  'src/perf-offer/offer.ts',
  'src/photo-mode/stub.ts',
  'src/pressure/record.ts',
  'src/save-registry/persistence-ui.ts',
  'src/skeleton/bare-launchers.ts',
  'src/tool-dock/boot.ts',
  'src/vista-hunts/boot.ts',
];

/**
 * Desktop-only `dropOnLowStart` dynamic-import targets (`#6443`) isolated into
 * `virtual:arcward-world-boot-barrel` so mobile / `?q=low` never fetches or parses
 * `world-features` or `world-worldgen`.
 */
export const WORLD_BOOT_BARREL_MODULES: readonly string[] = [
  'src/a11y-settings/boot.ts',
  'src/caves-lighting/boot.ts',
  'src/echo-stones/boot.ts',
  'src/echo-stones/render-relay.ts',
  'src/ecology/boot.ts',
  'src/fauna/boot.ts',
  'src/models/boot.ts',
  'src/season-look/boot.ts',
  'src/underground-caves/boot.ts',
  'src/weather-coupled/boot.ts',
  'src/weather/boot.ts',
  'src/weather/hud.ts',
  'src/world-screens/boot.ts',
  '../../packages/ui/src/panels/a11y-settings/panel.ts',
  '../../packages/ui/src/panels/caves-hud/panel.ts',
  '../../packages/ui/src/panels/echo-stones/panel.ts',
  '../../packages/ui/src/panels/fauna-guide/panel.ts',
];

const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g;

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, '/');
}

/** Generates a virtual barrel source statically re-exporting all modules in `modules`. */
export function buildDefaultBootBarrelSource(
  webRoot: string,
  modules: readonly string[] = DEFAULT_BOOT_BARREL_MODULES,
): string {
  const imports: string[] = [];
  const entries: string[] = [];
  modules.forEach((rel, idx) => {
    const abs = normalizeSlashes(resolve(webRoot, rel));
    imports.push(`import * as m${idx} from ${JSON.stringify(abs)};`);
    entries.push(`  ${JSON.stringify(rel)}: m${idx},`);
  });
  return [
    ...imports,
    'export const DEFAULT_BOOT_MODULES = {',
    ...entries,
    '};',
    'export default DEFAULT_BOOT_MODULES;',
  ].join('\n');
}

/**
 * Rewrites literal dynamic `import('<rel>')` calls inside `source` whose resolved target is in
 * `targetToBarrel` into `import('<barrelId>').then((__b) => __b.default[key])`.
 */
export function rewriteBootBarrelImports(
  code: string,
  importerId: string,
  webRoot: string,
  targetToBarrel: ReadonlyMap<string, string>,
): string | null {
  if (!code.includes('import(')) return null;
  const cleanId = importerId.split('?')[0] ?? importerId;
  if (cleanId.startsWith('\0') || !cleanId.endsWith('.ts')) return null;
  // Never rewrite inside worker entries or test files.
  const relImporter = normalizeSlashes(relative(webRoot, cleanId));
  if (
    relImporter.startsWith('src/workers/') ||
    relImporter.endsWith('.worker.ts') ||
    relImporter.endsWith('.test.ts')
  ) {
    return null;
  }

  let changed = false;
  const importerDir = dirname(cleanId);
  const rewritten = code.replace(DYNAMIC_IMPORT_RE, (full, _quote: string, spec: string) => {
    if (!spec.startsWith('./') && !spec.startsWith('../')) return full;
    const resolvedAbs = resolve(importerDir, spec);
    const key = normalizeSlashes(relative(webRoot, resolvedAbs));
    const barrelId = targetToBarrel.get(key);
    if (!barrelId) return full;
    changed = true;
    return `(import(${JSON.stringify(barrelId)}).then((__b) => __b.default[${JSON.stringify(key)}]))`;
  });
  return changed ? rewritten : null;
}

/**
 * Rewrites literal dynamic `import('<rel>')` calls inside `source` whose resolved target is in
 * `barrelSet` into `import('virtual:arcward-default-boot-barrel').then((m) => m.default[key])`.
 */
export function rewriteDefaultBootImports(
  code: string,
  importerId: string,
  webRoot: string,
  barrelSet: ReadonlySet<string>,
): string | null {
  const targetToBarrel = new Map<string, string>();
  for (const key of barrelSet) targetToBarrel.set(key, DEFAULT_BOOT_BARREL_ID);
  return rewriteBootBarrelImports(code, importerId, webRoot, targetToBarrel);
}

/** Production Vite plugin replacing ~42 per-module bare `/` facade chunks with core & world lazy barrels. */
export function defaultBootBarrelPlugin(
  webRoot: string,
  modules: readonly string[] = DEFAULT_BOOT_BARREL_MODULES,
  worldModules: readonly string[] = WORLD_BOOT_BARREL_MODULES,
): Plugin {
  const targetToBarrel = new Map<string, string>();
  for (const key of modules) targetToBarrel.set(key, DEFAULT_BOOT_BARREL_ID);
  for (const key of worldModules) targetToBarrel.set(key, WORLD_BOOT_BARREL_ID);

  return {
    name: 'arcward-default-boot-barrel',
    apply: 'build',
    resolveId(id) {
      if (id === DEFAULT_BOOT_BARREL_ID) return RESOLVED_DEFAULT_BOOT_BARREL_ID;
      if (id === WORLD_BOOT_BARREL_ID) return RESOLVED_WORLD_BOOT_BARREL_ID;
      return null;
    },
    load(id) {
      if (id === RESOLVED_DEFAULT_BOOT_BARREL_ID) {
        return buildDefaultBootBarrelSource(webRoot, modules);
      }
      if (id === RESOLVED_WORLD_BOOT_BARREL_ID) {
        return buildDefaultBootBarrelSource(webRoot, worldModules);
      }
      return null;
    },
    transform(code, id) {
      const next = rewriteBootBarrelImports(code, id, webRoot, targetToBarrel);
      return next === null ? null : { code: next, map: null };
    },
  };
}
