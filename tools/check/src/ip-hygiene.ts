// Permanent static guard enforcing `#8544` external IP hygiene across runtime non-test source
// files under `packages/` and `apps/` (`.ts`, `.tsx`, `.wgsl`, `.css`).
//
// Rejects external book, film, and game IP names so Arcward craft, habitats, biomes, mechanics,
// shaders, comments, and UI strings stay strictly in Arcward's own original hard-SF vocabulary.
// Open hard-SF physics terms (`O'Neill`, `Island Three`, `Bishop`, `McKendree`, `Stanford torus`),
// natural optics/terrain words (`halo`, `dune`, `banks`, `flood`), and the repository slug
// (`ring-world`) are intentionally unaffected.
//
// Pre-#8544 legacy occurrences on `origin/main` are strictly capped in `LEGACY_IP_HYGIENE_ALLOWLIST`.
// Zero occurrences are permitted in any other file, and adding even one extra match in a legacy file
// fails immediately; removing legacy matches passes automatically so cleanup PRs can shrink the table.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readSnapshotText } from './snapshot.ts';
import { listTs } from './workspace.ts';

export const IP_HYGIENE_DIRS = ['packages', 'apps'] as const;

/**
 * Single 1-char trie-factored word-boundary regex for `#8544` external IP terms.
 * Structuring alternatives by leading letter lets V8's Irregexp dispatch quickly across the full
 * workspace in < 100 ms while preserving exact word boundaries (`ring-world`, `panorama`, `enums`,
 * `unscaled`, `ice-halo`, `desert-dunes`, and `river banks` never match).
 */
export const IP_HYGIENE_RE =
  /\b(?:a(?:rrakis|rthur\s+c\.?\s+clarke)|c(?:at\s+people|hmeee|ortana|oruscant|ulture\s+orbital|ziltang)|e(?:lite\s+dangerous|ve\s+online)|f(?:actorio|ist[-\s]of[-\s]god|orerunner|remen)|g(?:eneral\s+systems\s+vehicle|undam)|h(?:aloverse|indmost|olodeck)|iain\s+(?:m\.?\s+)?banks|k(?:erbal|lingon|zin(?:ti)?)|l(?:ightsaber|ouis\s+wu)|m(?:aster\s+chief|inecraft)|n(?:essus|iven|ms|o\s+man'?s\s+sky)|outer\s+wilds|p(?:ak\s+protector|ierson|uppeteer)|r(?:ama|ingworld|ishathra|omulan)|s(?:crith|hai-hulud|peaker-to-animals|tar\s+(?:citizen|trek|wars)|tarfleet|tepping\s+dis[ck]|ubnautica)|t(?:anj|atooine|eela\s+brown|ricorder)|unsc)\b/gi;

/**
 * Strictly-capped pre-#8544 legacy counts remaining on `origin/main`.
 * Zero occurrences are allowed anywhere outside this map; removing legacy hits passes automatically.
 */
export const LEGACY_IP_HYGIENE_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/collector/src/mcp/catalog.ts': 9,
  'apps/collector/src/mcp/compare-brief.ts': 6,
  'apps/collector/src/mcp/profile.ts': 1,
  'apps/collector/src/mcp/resources-prompts.ts': 15,
  'apps/collector/src/mcp/scenic-circuit.ts': 4,
  'apps/collector/src/mcp/tools.ts': 4,
  'apps/collector/src/mcp/v9-orbital-shared-transit.ts': 8,
  'apps/collector/src/mcp/vista-profile.ts': 5,
  'apps/collector/src/mcp/world-session.ts': 3,
  'apps/collector/src/routes/shared-directory.ts': 3,
  'apps/web/src/agent-explorer/personas.ts': 3,
  'apps/web/src/arch-sunbeams/rays.ts': 1,
  'apps/web/src/audio-compass/radar.ts': 2,
  'apps/web/src/audio-compass/synth.ts': 2,
  'apps/web/src/audio-director/types.ts': 1,
  'apps/web/src/building/biome-hints.ts': 4,
  'apps/web/src/caves-lighting/mineralogy.ts': 4,
  'apps/web/src/controls-guide/bindings.ts': 1,
  'apps/web/src/digging/excavation-bridge.ts': 1,
  'apps/web/src/ecology/flavor.ts': 3,
  'apps/web/src/expedition-journal/boot.ts': 1,
  'apps/web/src/expedition-journal/live-hooks.ts': 1,
  'apps/web/src/expedition-journal/model.ts': 17,
  'apps/web/src/fallback/boot.ts': 5,
  'apps/web/src/fallback/canvas.ts': 3,
  'apps/web/src/fallback/horizon.ts': 5,
  'apps/web/src/fast-travel/model.ts': 7,
  'apps/web/src/fauna/habitat-flavor.ts': 4,
  'apps/web/src/field-guide/entries.ts': 16,
  'apps/web/src/field-guide/live-discoveries.ts': 1,
  'apps/web/src/flag-hub/presets.ts': 8,
  'apps/web/src/flags/ambient-mixer.ts': 2,
  'apps/web/src/flags/arch-lens.ts': 1,
  'apps/web/src/flags/arch-sunbeams.ts': 2,
  'apps/web/src/flags/chord-arc.ts': 1,
  'apps/web/src/flags/flight-deck.ts': 1,
  'apps/web/src/flags/flythrough-tours.ts': 1,
  'apps/web/src/flags/habitat-telemetry.ts': 2,
  'apps/web/src/flags/oneill-cylinder.ts': 2,
  'apps/web/src/flags/outpost-radio.ts': 2,
  'apps/web/src/flags/preview-fallback.ts': 3,
  'apps/web/src/flags/rim-aurora.ts': 2,
  'apps/web/src/flags/ring-atlas.ts': 4,
  'apps/web/src/flags/ring-minimap.ts': 2,
  'apps/web/src/flags/ring-thermals.ts': 2,
  'apps/web/src/flags/ringworld-flight.ts': 7,
  'apps/web/src/flags/spin-horizon.ts': 2,
  'apps/web/src/flags/star-compass.ts': 1,
  'apps/web/src/flags/terminator-weather.ts': 2,
  'apps/web/src/flags/thermal-radar.ts': 1,
  'apps/web/src/flags/world-lab.ts': 2,
  'apps/web/src/flight-autopilot/model.ts': 5,
  'apps/web/src/flight-deck/telemetry.ts': 1,
  'apps/web/src/flight-deck/ui.ts': 1,
  'apps/web/src/flight-trials/boot.ts': 1,
  'apps/web/src/flight-trials/ui.ts': 1,
  'apps/web/src/gear/biome-tuning.ts': 4,
  'apps/web/src/habitat-telemetry/boot.ts': 1,
  'apps/web/src/habitat-telemetry/model.ts': 5,
  'apps/web/src/living-explore/compose.ts': 6,
  'apps/web/src/living-explore/habitat.ts': 3,
  'apps/web/src/mcp-connect/model.ts': 7,
  'apps/web/src/meteor-shower/radiant.ts': 1,
  'apps/web/src/oneill-cylinder/boot.ts': 12,
  'apps/web/src/oneill-cylinder/model.ts': 7,
  'apps/web/src/photo-mode/flavor.ts': 4,
  'apps/web/src/photo-studio/boot.ts': 1,
  'apps/web/src/photo-studio/model.ts': 14,
  'apps/web/src/postcard/compose.ts': 2,
  'apps/web/src/rim-aurora/activity.ts': 2,
  'apps/web/src/rim-scanner/profiler.ts': 1,
  'apps/web/src/ring-atlas/boot.ts': 2,
  'apps/web/src/ring-atlas/types.ts': 9,
  'apps/web/src/ring-minimap/boot.ts': 4,
  'apps/web/src/ring-minimap/diagram.ts': 3,
  'apps/web/src/ringworld-flight/boot.ts': 7,
  'apps/web/src/ringworld-flight/compose.ts': 15,
  'apps/web/src/ringworld-flight/envelope.ts': 5,
  'apps/web/src/ringworld-flight/tools-dock.ts': 6,
  'apps/web/src/scale-guide/math.ts': 2,
  'apps/web/src/scenic-tour/routes.ts': 25,
  'apps/web/src/shared-directory/model.ts': 5,
  'apps/web/src/soaring-hud/biome-thermals.ts': 4,
  'apps/web/src/soaring-hud/model.ts': 1,
  'apps/web/src/sound-mixer/model.ts': 1,
  'apps/web/src/survival/progression.ts': 4,
  'apps/web/src/system-space/jump-sequence.ts': 1,
  'apps/web/src/transit/flavor.ts': 2,
  'apps/web/src/weather/boot.ts': 1,
  'apps/web/src/weather/profiles.ts': 1,
  'apps/web/src/webmcp/capabilities.ts': 5,
  'apps/web/src/webmcp/habitat.ts': 10,
  'apps/web/src/webmcp/navigation-v4.ts': 5,
  'apps/web/src/webmcp/tools.ts': 22,
  'apps/web/src/webmcp/types.ts': 2,
  'apps/web/src/world-markings/wayfinding.ts': 4,
  'packages/audio/src/alpine-glacier/types.ts': 1,
  'packages/audio/src/aurora-choir/types.ts': 1,
  'packages/audio/src/biome-ambience/types.ts': 1,
  'packages/audio/src/cylinder-resonance/types.ts': 2,
  'packages/audio/src/footsteps/voice.ts': 2,
  'packages/audio/src/habitat-acoustics/engine.ts': 1,
  'packages/audio/src/habitat-acoustics/public.ts': 1,
  'packages/audio/src/habitat-acoustics/types.ts': 2,
  'packages/core/src/ring-spec.ts': 2,
  'packages/render/src/arch-earthshine/model.ts': 1,
  'packages/render/src/arch-optics/arch-optics.wgsl': 1,
  'packages/render/src/arch-optics/model.ts': 2,
  'packages/render/src/arch-optics/pass.ts': 1,
  'packages/render/src/arch-sunbeams/pass.ts': 1,
  'packages/render/src/artifacts/types.ts': 1,
  'packages/render/src/builders-gate/model.ts': 1,
  'packages/render/src/canyon-swifts/placement.ts': 1,
  'packages/render/src/chord-arc/arc.ts': 1,
  'packages/render/src/chord-arc/chord-arc.wgsl': 1,
  'packages/render/src/chord-arc/pass.ts': 1,
  'packages/render/src/clouds/model.ts': 3,
  'packages/render/src/digging/digging.wgsl': 2,
  'packages/render/src/eclipse-corona/eclipse-corona.wgsl': 1,
  'packages/render/src/eclipse-corona/pass.ts': 1,
  'packages/render/src/eclipse-corona/types.ts': 1,
  'packages/render/src/galactic-band/galactic-band.wgsl': 2,
  'packages/render/src/galactic-band/model.ts': 1,
  'packages/render/src/habitat-lights/habitat-lights.wgsl': 1,
  'packages/render/src/hero-landmarks/landmarks.wgsl': 1,
  'packages/render/src/hero-landmarks/meshes.ts': 2,
  'packages/render/src/orbital-relays/model.ts': 1,
  'packages/render/src/post/workbench.ts': 1,
  'packages/render/src/reflections/workbench.ts': 2,
  'packages/render/src/rim-aurora/aurora.ts': 1,
  'packages/render/src/rim-aurora/aurora.wgsl': 1,
  'packages/render/src/rim-aurora/pass.ts': 1,
  'packages/render/src/rim-launch-plumes/model.ts': 1,
  'packages/render/src/river-dragonflies/placement.ts': 1,
  'packages/render/src/sky-flocks/sky-flocks.wgsl': 1,
  'packages/render/src/sky/oneill.ts': 5,
  'packages/render/src/sky/presets.ts': 1,
  'packages/render/src/space-tethers/placement.ts': 1,
  'packages/render/src/space-tethers/space-tethers.wgsl': 1,
  'packages/render/src/system-space/scene.ts': 1,
  'packages/render/src/terrain/select.ts': 1,
  'packages/render/src/thermal-eagles/placement.ts': 1,
  'packages/render/src/weather-terminator/config.ts': 1,
  'packages/render/src/weather-terminator/pass.ts': 1,
  'packages/render/src/weather-terminator/weather-terminator.wgsl': 1,
  'packages/render/src/weather/pass.ts': 1,
  'packages/render/src/weather/weather.wgsl': 1,
  'packages/render/src/world-markings/atlas.ts': 1,
  'packages/ringspec/src/constants.ts': 1,
  'packages/ringspec/src/presets.ts': 5,
  'packages/sim/src/cylinder-physics/physics.ts': 2,
  'packages/sim/src/inventory/catalog.ts': 2,
  'packages/sim/src/inventory/system.ts': 1,
  'packages/sim/src/thermals/field.ts': 1,
  'packages/sim/src/thermals/system.ts': 2,
  'packages/sim/src/thermals/tuning.ts': 1,
  'packages/sim/src/thermals/types.ts': 1,
  'packages/sim/src/transit/system.ts': 1,
  'packages/sim/src/weather-terminator/field.ts': 3,
  'packages/sim/src/weather-terminator/system.ts': 1,
  'packages/sim/src/weather-terminator/types.ts': 2,
  'packages/sim/src/weather-terminator/wasm/index.ts': 1,
  'packages/ui/src/panels/help/panel.ts': 1,
  'packages/ui/src/panels/ring-picker/orrery.ts': 1,
  'packages/ui/src/panels/thermals/panel.ts': 1,
  'packages/ui/src/panels/world-lab/panel.ts': 7,
  'packages/ui/src/panels/world-lab/types.ts': 20,
  'packages/worldgen/src/caves/profiles.ts': 2,
  'packages/worldgen/src/climate/profiles.ts': 3,
  'packages/worldgen/src/ecology/profiles.ts': 2,
  'packages/worldgen/src/fauna/profiles.ts': 2,
  'packages/worldgen/src/features/profiles.ts': 2,
  'packages/worldgen/src/generators/fist-of-god-v1.ts': 17,
  'packages/worldgen/src/generators/fist-of-god-wasm/build.ts': 13,
  'packages/worldgen/src/generators/fist-of-god-wasm/bytes.ts': 4,
  'packages/worldgen/src/generators/fist-of-god-wasm/runtime.ts': 3,
  'packages/worldgen/src/generators/oneill-habitat-v1.ts': 1,
  'packages/worldgen/src/generators/public.ts': 1,
  'packages/worldgen/src/generators/registry.ts': 1,
  'packages/worldgen/src/generators/ring-v1.ts': 3,
  'packages/worldgen/src/life/placement/profiles.ts': 2,
  'packages/worldgen/src/life/tree-of-life/profiles.ts': 2,
  'packages/worldgen/src/lore/profiles.ts': 2,
  'packages/worldgen/src/lore/types.ts': 1,
  'packages/worldgen/src/models/option-b.ts': 3,
  'packages/worldgen/src/overview/profiles.ts': 2,
  'packages/worldgen/src/transit/profiles.ts': 2,
  'packages/worldgen/src/volume/profiles.ts': 2,
  'packages/worldgen/src/water/profiles.ts': 2,
  'packages/worldgen/src/weather/profiles.ts': 3,
};

export interface IpHygieneViolation {
  readonly line: number;
  readonly term: string;
}

export interface IpHygieneOptions {
  readonly dirs?: readonly string[];
  readonly legacyAllowlist?: Readonly<Record<string, number>>;
}

const SKIPPED_DIRS = new Set([
  'node_modules',
  'dist',
  'fixtures',
  '.git',
  '.turbo',
  '.wrangler',
  '.vite',
]);

const EXCLUDED_SEGMENT_RE =
  /(?:^|[\\/])(?:node_modules|dist|fixtures|\.git|\.turbo|\.wrangler|\.vite)(?:[\\/]|$)/;

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function isRuntimeTsFile(file: string, rootPrefixLen: number): boolean {
  if (
    !file.endsWith('.ts') ||
    file.endsWith('.test.ts') ||
    file.endsWith('.spec.ts') ||
    file.endsWith('.d.ts')
  ) {
    return false;
  }
  return !EXCLUDED_SEGMENT_RE.test(file.slice(rootPrefixLen));
}

function isNonTsRuntimeName(name: string): boolean {
  return (
    name.endsWith('.wgsl') ||
    name.endsWith('.css') ||
    (name.endsWith('.tsx') && !name.endsWith('.test.tsx') && !name.endsWith('.spec.tsx'))
  );
}

function walkNonTsRuntimeFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      walkNonTsRuntimeFiles(p, out);
    } else if (isNonTsRuntimeName(e.name)) {
      out.push(p);
    }
  }
}

/**
 * Walks `.wgsl` / `.css` / `.tsx` files under a workspace group (`packages/` or `apps/`),
 * descending directly into `<pkg>/src` when present so non-runtime directories (`assets/`,
 * `public/`, `workbench/`, `docs/`) are skipped cleanly.
 */
function walkGroupNonTsRuntimeFiles(groupDir: string, out: string[]): void {
  if (!existsSync(groupDir)) return;
  for (const e of readdirSync(groupDir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(e.name)) continue;
    const p = join(groupDir, e.name);
    if (e.isDirectory()) {
      const srcDir = join(p, 'src');
      if (existsSync(srcDir)) walkNonTsRuntimeFiles(srcDir, out);
      else walkNonTsRuntimeFiles(p, out);
    } else if (isNonTsRuntimeName(e.name)) {
      out.push(p);
    }
  }
}

/**
 * Scans `source` once for `#8544` external IP terms, returning 1-based line numbers and matched
 * snippets in source order. Uses an incremental newline counter for O(N) performance.
 */
export function findIpHygieneMatches(source: string): IpHygieneViolation[] {
  IP_HYGIENE_RE.lastIndex = 0;
  let match = IP_HYGIENE_RE.exec(source);
  if (match === null) return [];

  const out: IpHygieneViolation[] = [];
  let line = 1;
  let cursor = 0;
  while (match !== null) {
    const idx = match.index;
    for (let i = cursor; i < idx; i++) {
      if (source.charCodeAt(i) === 10) line++;
    }
    cursor = idx;
    out.push({ line, term: match[0] });
    match = IP_HYGIENE_RE.exec(source);
  }
  return out;
}

/**
 * Checks runtime non-test source files (`.ts`, `.tsx`, `.wgsl`, `.css`) under `dirs`
 * (`packages/`, `apps/` by default) for `#8544` external IP terms.
 */
export function checkIpHygiene(root: string, opts: IpHygieneOptions = {}): string[] {
  const dirs = opts.dirs ?? IP_HYGIENE_DIRS;
  const legacyAllowlist = opts.legacyAllowlist ?? LEGACY_IP_HYGIENE_ALLOWLIST;
  const rootPrefixLen = root.length;
  const errors: string[] = [];

  for (const dir of dirs) {
    const absDir = join(root, dir);
    if (!existsSync(absDir)) continue;

    const files: string[] = [];
    for (const file of listTs(absDir)) {
      if (isRuntimeTsFile(file, rootPrefixLen)) files.push(file);
    }
    const extra: string[] = [];
    walkGroupNonTsRuntimeFiles(absDir, extra);
    if (extra.length > 1) extra.sort();
    for (const file of extra) files.push(file);

    for (const file of files) {
      const source = readSnapshotText(file);
      const violations = findIpHygieneMatches(source);
      if (violations.length === 0) continue;

      const rel = toPosix(relative(root, file));
      const allowed = Object.hasOwn(legacyAllowlist, rel) ? (legacyAllowlist[rel] ?? 0) : 0;
      for (const v of violations.slice(allowed)) {
        errors.push(
          `${rel}:${v.line}: external IP term '${v.term}' is forbidden (#8544); describe Arcward concepts in original hard-SF terms`,
        );
      }
    }
  }

  return errors;
}
