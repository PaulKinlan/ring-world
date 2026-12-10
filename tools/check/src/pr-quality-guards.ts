// Fast static PR quality guards (`Closes #3110`) catching recurring audit & merge blockers
// before PR review:
//   1. Unique `PASS_ORDER.clouds + N` pass orders across `packages/render/src/<feature>`.
//   2. Standalone `beginRenderPass(` block pairing with `applySharedColorViewport(`, plus zero raw
//      `performance.now()` inside `encode()` in `packages/render/src/<feature>/pass.ts`.
//   3. `ring.generator` instead of stale `ring.gen` / `ring?.gen` in `packages/render/src/**`.
//   4. Non-PoT coarse-LOD `ctx.tilesAround0` wrapping in `packages/worldgen/src/generators/*.ts`.
//   5. `@media (forced-colors: active)` button rules using `ButtonFace`/`ButtonText`, state-override
//      selector specificity (`:hover`, `[aria-pressed]`, `[data-active]`, `[data-enabled]`, `:disabled`),
//      and `:focus-visible` `Highlight` in `apps/web/src/**` and `packages/ui/src/**`.
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { stripNonCode } from './determinism.ts';
import { stripCommentsPreserveStrings } from './no-aw-ui-hidden.ts';
import { readSnapshotStrippedCode, readSnapshotText } from './snapshot.ts';
import { listTs } from './workspace.ts';

/** Legacy `PASS_ORDER.clouds + N` collisions on `origin/main` pending evacuation PRs. */
export const LEGACY_CLOUD_OFFSET_COLLISIONS: Readonly<Record<number, readonly string[]>> = {
  15: ['ecology', 'weather-terminator'],
  18: ['signal-cairns', 'transit-ride'],
  20: ['craft', 'weather'],
  38: ['chord-arc', 'sky-trails'],
  42: ['airglow-limb', 'space-tethers'],
  48: ['diamond-dust', 'warp-streaks'],
  53: ['cloud-lightning', 'sun-pillars'],
};

/** Pre-existing `packages/render/src/<feature>/pass.ts` standalone `beginRenderPass(` blocks lacking `applySharedColorViewport(`. */
export const LEGACY_MISSING_VIEWPORT_PASSES: Readonly<Record<string, number>> = {
  'packages/render/src/airglow-limb/pass.ts': 1,
  'packages/render/src/alpine-spindrift/pass.ts': 1,
  'packages/render/src/ambient/pass.ts': 1,
  'packages/render/src/anticrepuscular-rays/pass.ts': 1,
  'packages/render/src/arch-earthshine/pass.ts': 1,
  'packages/render/src/arch-optics/pass.ts': 1,
  'packages/render/src/arch-sunbeams/pass.ts': 1,
  'packages/render/src/atmosphere/pass.ts': 3,
  'packages/render/src/avatars/pass.ts': 1,
  'packages/render/src/axial-beams/pass.ts': 1,
  'packages/render/src/banner-clouds/pass.ts': 1,
  'packages/render/src/blossom-drift/pass.ts': 1,
  'packages/render/src/building/pass.ts': 1,
  'packages/render/src/caldera-glow/pass.ts': 1,
  'packages/render/src/canopy-mist/pass.ts': 1,
  'packages/render/src/canyon-swifts/pass.ts': 1,
  'packages/render/src/caves-lighting/pass.ts': 1,
  'packages/render/src/chord-arc/pass.ts': 1,
  'packages/render/src/circumzenithal-arc/pass.ts': 1,
  'packages/render/src/cirrus-wisps/pass.ts': 1,
  'packages/render/src/cliff-spray/pass.ts': 1,
  'packages/render/src/cloud-lightning/pass.ts': 1,
  'packages/render/src/cloud-virga/pass.ts': 1,
  'packages/render/src/clouds/pass.ts': 1,
  'packages/render/src/coastal-surf/pass.ts': 1,
  'packages/render/src/craft-boost-gates/pass.ts': 1,
  'packages/render/src/craft-ghost/pass.ts': 1,
  'packages/render/src/craft-slipstream/pass.ts': 1,
  'packages/render/src/craft-sonic-cone/pass.ts': 1,
  'packages/render/src/craft/pass.ts': 1,
  'packages/render/src/cylinder-cityglow/pass.ts': 1,
  'packages/render/src/debug/pass.ts': 1,
  'packages/render/src/diamond-dust/pass.ts': 1,
  'packages/render/src/digging/pass.ts': 1,
  'packages/render/src/dune-saltation/pass.ts': 1,
  'packages/render/src/echo-stones/pass.ts': 1,
  'packages/render/src/ecology/pass.ts': 1,
  'packages/render/src/endcap-veil/pass.ts': 1,
  'packages/render/src/fauna/pass.ts': 1,
  'packages/render/src/fog-bow/pass.ts': 1,
  'packages/render/src/galactic-rift/pass.ts': 1,
  'packages/render/src/geothermal-plumes/pass.ts': 1,
  'packages/render/src/glacier-calving/pass.ts': 1,
  'packages/render/src/green-flash/pass.ts': 1,
  'packages/render/src/groundcover/pass.ts': 1,
  'packages/render/src/habitat-lights/pass.ts': 1,
  'packages/render/src/halo-sundogs/pass.ts': 1,
  'packages/render/src/hero-landmarks/pass.ts': 1,
  'packages/render/src/horizon-skirt/pass.ts': 1,
  'packages/render/src/ice-halo/pass.ts': 1,
  'packages/render/src/iceberg-drift/pass.ts': 1,
  'packages/render/src/inscriptions/pass.ts': 1,
  'packages/render/src/kelp-forest/pass.ts': 1,
  'packages/render/src/lagoon-manta/pass.ts': 1,
  'packages/render/src/landing-beacons/pass.ts': 1,
  'packages/render/src/lenticular-caps/pass.ts': 1,
  'packages/render/src/lunar-moonbow/pass.ts': 1,
  'packages/render/src/meadow-butterflies/pass.ts': 1,
  'packages/render/src/meadow-fireflies/pass.ts': 1,
  'packages/render/src/meteor-shower/pass.ts': 1,
  'packages/render/src/micro-life/pass.ts': 1,
  'packages/render/src/models/pass.ts': 1,
  'packages/render/src/nacreous-clouds/pass.ts': 1,
  'packages/render/src/noctilucent-clouds/pass.ts': 1,
  'packages/render/src/noctilucent/pass.ts': 1,
  'packages/render/src/ocean-albatross/pass.ts': 1,
  'packages/render/src/ocean-dolphins/pass.ts': 1,
  'packages/render/src/ocean-spouts/pass.ts': 1,
  'packages/render/src/oneill-mirror-glint/pass.ts': 1,
  'packages/render/src/parhelic-circle/pass.ts': 1,
  'packages/render/src/prepass/pass.ts': 3,
  'packages/render/src/reef-shoals/pass.ts': 1,
  'packages/render/src/resolve/pass.ts': 1,
  'packages/render/src/rim-meteors/pass.ts': 1,
  'packages/render/src/rim-spires/pass.ts': 1,
  'packages/render/src/river-dragonflies/pass.ts': 1,
  'packages/render/src/river-rapids/pass.ts': 1,
  'packages/render/src/salt-mirage/pass.ts': 1,
  'packages/render/src/sand-devils/pass.ts': 1,
  'packages/render/src/sea-phosphor/pass.ts': 1,
  'packages/render/src/sea-traffic/pass.ts': 1,
  'packages/render/src/shader-debug/pass.ts': 1,
  'packages/render/src/shadow-squares/pass.ts': 1,
  'packages/render/src/shore-glow/pass.ts': 1,
  'packages/render/src/signal-cairns/pass.ts': 1,
  'packages/render/src/sky-delighters/pass.ts': 1,
  'packages/render/src/sky-flocks/pass.ts': 1,
  'packages/render/src/sky-living-artefact/pass.ts': 1,
  'packages/render/src/sky-rainbow/pass.ts': 1,
  'packages/render/src/sky-riders/pass.ts': 1,
  'packages/render/src/sky-trails/pass.ts': 1,
  'packages/render/src/sky/pass.ts': 1,
  'packages/render/src/snow-squalls/pass.ts': 1,
  'packages/render/src/solar-corona/pass.ts': 1,
  'packages/render/src/space-tethers/pass.ts': 1,
  'packages/render/src/starship-docks/pass.ts': 1,
  'packages/render/src/starwell-beams/pass.ts': 1,
  'packages/render/src/subsun-glint/pass.ts': 1,
  'packages/render/src/summit-alpenglow/pass.ts': 1,
  'packages/render/src/sun-glitter/pass.ts': 1,
  'packages/render/src/sun-pillars/pass.ts': 1,
  'packages/render/src/sun-shafts/pass.ts': 1,
  'packages/render/src/survey-lens/pass.ts': 1,
  'packages/render/src/system-space/pass.ts': 1,
  'packages/render/src/tangent-halo/pass.ts': 1,
  'packages/render/src/terrain/pass.ts': 1,
  'packages/render/src/thermal-eagles/pass.ts': 1,
  'packages/render/src/thermal-plumes/pass.ts': 1,
  'packages/render/src/transit-ride/pass.ts': 1,
  'packages/render/src/trees/pass.ts': 1,
  'packages/render/src/twilight-arch/pass.ts': 1,
  'packages/render/src/underground-caves/pass.ts': 1,
  'packages/render/src/valley-inversion/pass.ts': 1,
  'packages/render/src/valley-mist/pass.ts': 1,
  'packages/render/src/volcanic-embers/pass.ts': 1,
  'packages/render/src/warp-streaks/pass.ts': 1,
  'packages/render/src/water-caustics/pass.ts': 1,
  'packages/render/src/water/pass.ts': 2,
  'packages/render/src/waterfalls/pass.ts': 1,
  'packages/render/src/weather-terminator/pass.ts': 1,
  'packages/render/src/weather/pass.ts': 1,
  'packages/render/src/wind-ribbons/pass.ts': 1,
  'packages/render/src/wingtip-trails/pass.ts': 1,
  'packages/render/src/world-markings/pass.ts': 1,
  'packages/render/src/zodiacal-band/pass.ts': 1,
};

/** Pre-existing `performance.now()` calls inside `encode()` on `origin/main` (strictly capped). */
export const LEGACY_ENCODE_PERF_NOW_ALLOWLIST: Readonly<Record<string, number>> = {
  'packages/render/src/ambient/pass.ts': 5,
  'packages/render/src/anticrepuscular-rays/pass.ts': 6,
  'packages/render/src/arch-earthshine/pass.ts': 6,
  'packages/render/src/atmosphere-hifi/pass.ts': 4,
  'packages/render/src/atmosphere/pass.ts': 6,
  'packages/render/src/axial-beams/pass.ts': 6,
  'packages/render/src/banner-clouds/pass.ts': 5,
  'packages/render/src/caldera-glow/pass.ts': 6,
  'packages/render/src/circumzenithal-arc/pass.ts': 6,
  'packages/render/src/cirrus-wisps/pass.ts': 6,
  'packages/render/src/clouds/pass.ts': 3,
  'packages/render/src/cylinder-cityglow/pass.ts': 6,
  'packages/render/src/endcap-veil/pass.ts': 6,
  'packages/render/src/fog-bow/pass.ts': 6,
  'packages/render/src/galactic-rift/pass.ts': 6,
  'packages/render/src/green-flash/pass.ts': 6,
  'packages/render/src/groundcover/pass.ts': 3,
  'packages/render/src/lunar-moonbow/pass.ts': 6,
  'packages/render/src/oneill-mirror-glint/pass.ts': 6,
  'packages/render/src/shore-glow/pass.ts': 7,
  'packages/render/src/sky/pass.ts': 1,
  'packages/render/src/snow-squalls/pass.ts': 6,
  'packages/render/src/tangent-halo/pass.ts': 6,
  'packages/render/src/terrain/pass.ts': 3,
  'packages/render/src/trees/pass.ts': 3,
  'packages/render/src/valley-mist/pass.ts': 7,
  'packages/render/src/waterfalls/pass.ts': 8,
  'packages/render/src/zodiacal-band/pass.ts': 6,
};

/** Pre-existing `ring.gen` / `ring?.gen` references in `packages/render/src/**` (strictly capped). */
export const LEGACY_RING_GEN_ALLOWLIST: Readonly<Record<string, number>> = {
  'packages/render/src/atmosphere-hifi/workbench.ts': 1,
  'packages/render/src/atmosphere/workbench.ts': 1,
  'packages/render/src/clouds/workbench.ts': 1,
  'packages/render/src/craft/workbench.ts': 1,
  'packages/render/src/glacier-calving/placement.ts': 1,
  'packages/render/src/groundcover/workbench.ts': 1,
  'packages/render/src/reflections/workbench.ts': 1,
  'packages/render/src/salt-mirage/placement.ts': 1,
  'packages/render/src/shadows/workbench.ts': 1,
  'packages/render/src/sky-living-artefact/workbench.ts': 1,
  'packages/render/src/sky/overview.ts': 2,
  'packages/render/src/terrain/workbench.ts': 1,
  'packages/render/src/trees/workbench.ts': 1,
  'packages/render/src/valley-inversion/placement.ts': 1,
  'packages/render/src/waterfalls/workbench.ts': 1,
  'packages/render/src/weather-terminator/workbench.ts': 1,
};

/** Pre-existing unguarded `Math.floor(tilesAround0 / step)` files tracked in open `found` issues. */
export const LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST: Readonly<Record<string, number>> = {
  'packages/worldgen/src/generators/badlands-hoodoos-v1.ts': 1,
  'packages/worldgen/src/generators/basalt-columns-v1.ts': 1,
  'packages/worldgen/src/generators/braided-delta-v1.ts': 1,
  'packages/worldgen/src/generators/cloud-forest-v1.ts': 1,
  'packages/worldgen/src/generators/desert-dunes-v1.ts': 1,
  'packages/worldgen/src/generators/glacial-icecap-v1.ts': 1,
  'packages/worldgen/src/generators/glacial-lagoons-v1.ts': 1,
  'packages/worldgen/src/generators/karst-towers-v1.ts': 1,
  'packages/worldgen/src/generators/mesa-buttes-v1.ts': 1,
  'packages/worldgen/src/generators/oneill-habitat-v1.ts': 1,
  'packages/worldgen/src/generators/salt-flats-v1.ts': 1,
};

/** Pre-existing `@media (forced-colors: active)` button `Canvas`/`CanvasText` files (strictly capped). */
export const LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/web/src/agent-explorer/boot.ts': 1,
  'apps/web/src/audio-compass/boot.ts': 1,
  'apps/web/src/boost-router/ui.ts': 1,
  'apps/web/src/contextual-hud/boot.ts': 1,
  'apps/web/src/craft-ghost/boot.ts': 1,
  'apps/web/src/fallback/boot.ts': 1,
  'apps/web/src/fast-travel/boot.ts': 1,
  'apps/web/src/field-guide/boot.ts': 1,
  'apps/web/src/flight-autopilot/boot.ts': 1,
  'apps/web/src/flight-deck/ui.ts': 1,
  'apps/web/src/flight-trials/ui.ts': 1,
  'apps/web/src/habitat-telemetry/boot.ts': 1,
  'apps/web/src/live-presence/boot.ts': 1,
  'apps/web/src/mcp-connect/boot.ts': 1,
  'apps/web/src/oneill-cylinder/boot.ts': 1,
  'apps/web/src/perf-profiler/boot.ts': 1,
  'apps/web/src/rim-scanner/ui.ts': 1,
  'apps/web/src/ring-atlas/boot.ts': 1,
  'apps/web/src/scenic-tour/boot.ts': 1,
  'apps/web/src/shared-directory/boot.ts': 1,
  'apps/web/src/shared-edits/boot.ts': 1,
  'apps/web/src/soaring-hud/boot.ts': 1,
  'apps/web/src/sound-mixer/boot.ts': 1,
  'apps/web/src/spin-horizon/ui.ts': 1,
  'packages/ui/src/mobile-layout.ts': 1,
  'packages/ui/src/panels/artifacts/panel.ts': 1,
  'packages/ui/src/panels/audio-captions/panel.ts': 1,
  'packages/ui/src/panels/cairns/panel.ts': 1,
  'packages/ui/src/panels/echo-stones/panel.ts': 1,
  'packages/ui/src/panels/fauna-guide/panel.ts': 1,
  'packages/ui/src/panels/transit-ride/panel.ts': 1,
};

/** Pre-existing `@media (forced-colors: active)` specificity mismatches against state selectors (strictly capped). */
export const LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/web/src/agent-explorer/boot.ts': 6,
  'apps/web/src/audio-compass/boot.ts': 4,
  'apps/web/src/controls-guide/boot.ts': 6,
  'apps/web/src/expedition-journal/boot.ts': 5,
  'apps/web/src/expedition/boot.ts': 4,
  'apps/web/src/fallback/boot.ts': 2,
  'apps/web/src/fast-travel/boot.ts': 3,
  'apps/web/src/field-guide/boot.ts': 3,
  'apps/web/src/first-light/boot.ts': 1,
  'apps/web/src/flag-hub/search.ts': 2,
  'apps/web/src/flight-autopilot/boot.ts': 5,
  'apps/web/src/flight-deck/ui.ts': 1,
  'apps/web/src/habitat-telemetry/boot.ts': 2,
  'apps/web/src/live-presence/boot.ts': 1,
  'apps/web/src/mcp-connect/boot.ts': 3,
  'apps/web/src/oneill-cylinder/boot.ts': 6,
  'apps/web/src/perf-profiler/boot.ts': 2,
  'apps/web/src/photo-mode/ui.ts': 1,
  'apps/web/src/photo-studio/boot.ts': 7,
  'apps/web/src/ring-atlas/boot.ts': 4,
  'apps/web/src/scenic-tour/boot.ts': 5,
  'apps/web/src/shared-directory/boot.ts': 5,
  'apps/web/src/shared-edits/boot.ts': 4,
  'apps/web/src/soaring-hud/boot.ts': 4,
  'apps/web/src/sound-mixer/boot.ts': 4,
  'packages/ui/src/panels/a11y-settings/panel.ts': 5,
  'packages/ui/src/panels/artifacts/panel.ts': 1,
  'packages/ui/src/panels/atlas/panel.ts': 1,
  'packages/ui/src/panels/audio-captions/panel.ts': 1,
  'packages/ui/src/panels/building/panel.ts': 7,
  'packages/ui/src/panels/cairns/panel.ts': 1,
  'packages/ui/src/panels/caves-hud/panel.ts': 1,
  'packages/ui/src/panels/fauna-guide/panel.ts': 2,
  'packages/ui/src/panels/field-journal/panel.ts': 4,
  'packages/ui/src/panels/flag-hub/panel.ts': 2,
  'packages/ui/src/panels/gear/panel.ts': 3,
  'packages/ui/src/panels/inventory/panel.ts': 11,
  'packages/ui/src/panels/ring-picker/panel.ts': 1,
  'packages/ui/src/panels/script-decoder/panel.ts': 4,
  'packages/ui/src/panels/survival/panel.ts': 3,
  'packages/ui/src/panels/telemetry-notice/panel.ts': 1,
  'packages/ui/src/panels/tool-dock/panel.ts': 2,
  'packages/ui/src/panels/transit-ride/panel.ts': 7,
  'packages/ui/src/panels/universe-chart/panel.ts': 5,
  'packages/ui/src/panels/weather-hud/panel.ts': 1,
  'packages/ui/src/panels/world-lab/panel.ts': 2,
  'packages/ui/src/panels/world-markings/panel.ts': 6,
};

/** Pre-existing interactive `@media (forced-colors: active)` files lacking `:focus-visible` `Highlight` (strictly capped). */
export const LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST: Readonly<Record<string, number>> = {
  'apps/web/src/agent-explorer/boot.ts': 1,
  'apps/web/src/audio-compass/boot.ts': 1,
  'apps/web/src/contextual-hud/boot.ts': 1,
  'apps/web/src/expedition-journal/boot.ts': 1,
  'apps/web/src/expedition/boot.ts': 1,
  'apps/web/src/fallback/boot.ts': 1,
  'apps/web/src/field-guide/boot.ts': 1,
  'apps/web/src/first-light/boot.ts': 1,
  'apps/web/src/flight-autopilot/boot.ts': 1,
  'apps/web/src/habitat-telemetry/boot.ts': 1,
  'apps/web/src/living-explore/boot.ts': 1,
  'apps/web/src/mcp-connect/boot.ts': 1,
  'apps/web/src/oneill-cylinder/boot.ts': 1,
  'apps/web/src/perf-profiler/boot.ts': 1,
  'apps/web/src/photo-studio/boot.ts': 1,
  'apps/web/src/ring-atlas/boot.ts': 1,
  'apps/web/src/scenic-tour/boot.ts': 1,
  'apps/web/src/shared-directory/boot.ts': 1,
  'apps/web/src/shared-edits/boot.ts': 1,
  'apps/web/src/soaring-hud/boot.ts': 1,
  'apps/web/src/sound-mixer/boot.ts': 1,
  'packages/ui/src/mobile-layout.ts': 1,
  'packages/ui/src/panels/a11y-settings/panel.ts': 1,
  'packages/ui/src/panels/audio-captions/panel.ts': 1,
  'packages/ui/src/panels/telemetry-notice/panel.ts': 1,
  'packages/ui/src/panels/tool-dock/panel.ts': 1,
  'packages/ui/src/panels/touch-controls/panel.ts': 1,
  'packages/ui/src/panels/world-lab/panel.ts': 1,
};

export interface PrQualityGuardAllowlists {
  readonly cloudOffsets?: Readonly<Record<number, readonly string[]>>;
  readonly missingViewport?: ReadonlySet<string> | Readonly<Record<string, number>>;
  readonly perfNowInEncode?: Readonly<Record<string, number>>;
  readonly ringGen?: Readonly<Record<string, number>>;
  readonly worldgenNonPotWrap?: Readonly<Record<string, number>>;
  readonly forcedColorsButtons?: Readonly<Record<string, number>>;
  readonly forcedColorsSpecificity?: Readonly<Record<string, number>>;
  readonly forcedColorsFocus?: Readonly<Record<string, number>>;
}

const PASS_ORDER_CLOUD_OFFSET_RE = /(?:=|return|:)\s*PASS_ORDER\s*\.\s*clouds\s*\+\s*(\d+)/g;
const BEGIN_RENDER_PASS_RE = /\bbeginRenderPass\s*\(/g;
const APPLY_SHARED_VIEWPORT_RE = /\bapplySharedColorViewport\s*\(/;
const ENCODE_SIG_RE = /\bencode\s*\(/g;
const PERF_NOW_RE = /\bperformance\s*\.\s*now\s*\(/g;
const RING_GEN_RE = /\bring\s*\??\.\s*gen\b/g;
const FLOOR_TILES_AROUND_RE = /\bMath\s*\.\s*floor\s*\(\s*(?:ctx\s*\.\s*)?tilesAround0\s*\//g;
const FORCED_COLORS_MEDIA_HEADER_RE = /@media\s*\(\s*forced-colors\s*:\s*active\s*\)/;
const FORCED_COLORS_BTN_SELECTOR_RE =
  /\bbutton\.aw-[a-z0-9_-]+|\.aw-[a-z0-9_-]*(?:btn|button|pill|close|toggle|chip|tab|trigger)(?=$|[\s,.:>[~+])/i;
const FORCED_COLORS_CANVAS_RE = /\bCanvas(?:Text)?\b/;
const FORCED_COLORS_STATE_RE =
  /(:hover|:disabled|\[aria-pressed[^\]]*\]|\[data-active[^\]]*\]|\[data-enabled[^\]]*\])/;
const FORCED_COLORS_VISUAL_PROP_RE =
  /\b(?:background|background-color|color|border|border-color|outline|box-shadow|opacity|fill|stroke)\s*:/i;
const CSS_CLASS_TOKEN_RE = /\.[a-zA-Z_-][a-zA-Z0-9_-]*/g;
const INTERACTIVE_DOM_RE =
  /<(?:button|input|select)\b|createElement\s*\(\s*['"](?:button|input|select)['"]/i;
const INTERACTIVE_CSS_SELECTOR_RE =
  /(?:\b(?:button|input|select)\b|:focus(?:-visible)?\b|:hover\b|\[aria-pressed\b)/i;
const HIGHLIGHT_TOKEN_RE = /\bHighlight\b/;

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function lineAt(text: string, index: number): number {
  let lines = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function findEnclosingBlockEnd(text: string, pos: number): number {
  const stack: number[] = [];
  for (let i = 0; i < pos; i++) {
    const ch = text[i];
    if (ch === '{') stack.push(i);
    else if (ch === '}') stack.pop();
  }
  const open = stack.at(-1);
  if (open === undefined) return text.length;
  const close = findMatchingDelim(text, open, '{', '}');
  return close === -1 ? text.length : close + 1;
}

function findMatchingDelim(
  text: string,
  openIndex: number,
  openChar: string,
  closeChar: string,
): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function listRuntimeCssOrTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'fixtures') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...listRuntimeCssOrTsFiles(p));
    } else if (
      (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) ||
      e.name.endsWith('.css')
    ) {
      out.push(p);
    }
  }
  return out.sort();
}

function pushNewlinesOnly(chunks: string[], text: string, start: number, end: number): void {
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) === 10) chunks.push('\n');
    else chunks.push(' ');
  }
}

/**
 * Extracts CSS-bearing string literals from comment-stripped TypeScript (`isCss=false`),
 * replacing `${...}` template interpolations with `EXPR` while preserving newlines so nested JS
 * braces cannot break CSS rule parsing while line offsets stay exact.
 */
function flattenCssStringsPreserveLines(src: string, isCss: boolean): string {
  const cleaned = stripCommentsPreserveStrings(src, isCss);
  if (isCss) return cleaned;

  const chunks: string[] = [];
  let i = 0;
  const n = cleaned.length;
  const templates: number[] = [];
  let inTemplate = false;
  let copyStart = -1;

  while (i < n) {
    const c = cleaned[i] as string;
    const d = cleaned[i + 1];

    if (inTemplate) {
      if (copyStart === -1) copyStart = i;
      if (c === '\\' && i + 1 < n) {
        i += 2;
      } else if (c === '`') {
        if (copyStart < i) chunks.push(cleaned.slice(copyStart, i));
        chunks.push(' ');
        copyStart = -1;
        inTemplate = false;
        i++;
      } else if (c === '$' && d === '{') {
        if (copyStart < i) chunks.push(cleaned.slice(copyStart, i));
        chunks.push('EXPR');
        copyStart = -1;
        inTemplate = false;
        templates.push(0);
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (c === "'" || c === '"') {
      chunks.push(' ');
      i++;
      const strStart = i;
      while (i < n && cleaned[i] !== c && cleaned[i] !== '\n') {
        if (cleaned[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
      }
      if (strStart < i) chunks.push(cleaned.slice(strStart, i));
      if (i < n && cleaned[i] === c) {
        chunks.push(' ');
        i++;
      }
      continue;
    }

    if (c === '`') {
      chunks.push(' ');
      inTemplate = true;
      copyStart = i + 1;
      i++;
      continue;
    }

    if (templates.length > 0) {
      const top = templates.length - 1;
      const depth = templates[top] ?? 0;
      if (c === '{') {
        templates[top] = depth + 1;
        chunks.push(' ');
      } else if (c === '}') {
        if (depth === 0) {
          templates.pop();
          inTemplate = true;
          copyStart = i + 1;
          chunks.push(' ');
        } else {
          templates[top] = depth - 1;
          chunks.push(' ');
        }
      } else {
        chunks.push(c === '\n' ? '\n' : ' ');
      }
      i++;
      continue;
    }

    const gapStart = i;
    while (
      i < n &&
      cleaned[i] !== "'" &&
      cleaned[i] !== '"' &&
      cleaned[i] !== '`' &&
      !(templates.length > 0 && (cleaned[i] === '{' || cleaned[i] === '}'))
    ) {
      i++;
    }
    pushNewlinesOnly(chunks, cleaned, gapStart, i);
  }
  return chunks.join('');
}

interface RenderScanOptions {
  readonly passOrder: boolean;
  readonly renderHygiene: boolean;
  readonly ringGen: boolean;
}

function scanRenderDirectory(
  root: string,
  allowlists: PrQualityGuardAllowlists,
  opts: RenderScanOptions,
): string[] {
  const renderSrc = join(root, 'packages/render/src');
  if (!existsSync(renderSrc)) return [];

  const legacyOffsets = allowlists.cloudOffsets ?? LEGACY_CLOUD_OFFSET_COLLISIONS;
  const missingViewportAllow = allowlists.missingViewport ?? LEGACY_MISSING_VIEWPORT_PASSES;
  const perfAllow = allowlists.perfNowInEncode ?? LEGACY_ENCODE_PERF_NOW_ALLOWLIST;
  const ringGenAllow = allowlists.ringGen ?? LEGACY_RING_GEN_ALLOWLIST;

  const byOffset = new Map<number, Map<string, string>>();
  const errors: string[] = [];

  for (const file of listTs(renderSrc)) {
    if (file.endsWith('.test.ts') || file.endsWith('.d.ts')) continue;
    const rel = toPosix(relative(root, file));
    const afterRenderSrc = rel.slice('packages/render/src/'.length);
    const slashIdx = afterRenderSrc.indexOf('/');
    const feature = slashIdx > 0 ? afterRenderSrc.slice(0, slashIdx) : '';
    const isTopLevelPassTs = slashIdx > 0 && afterRenderSrc.slice(slashIdx + 1) === 'pass.ts';

    const wantsPassOrder = opts.passOrder && feature.length > 0;
    const wantsHygiene = opts.renderHygiene && isTopLevelPassTs;
    const wantsRingGen = opts.ringGen;
    if (!wantsPassOrder && !wantsHygiene && !wantsRingGen) continue;

    // Skip huge WASM byte bundles cleanly while scanning source files once.
    const raw = readSnapshotText(file);
    const mayPassOrder = wantsPassOrder && raw.includes('PASS_ORDER') && raw.includes('clouds');
    const mayBeginPass = wantsHygiene && raw.includes('beginRenderPass(');
    const mayPerfNow = wantsHygiene && raw.includes('performance.now');
    const mayRingGen = wantsRingGen && raw.includes('.gen');

    if (!mayPassOrder && !mayBeginPass && !mayPerfNow && !mayRingGen) continue;

    const code = readSnapshotStrippedCode(file, stripNonCode);

    if (mayPassOrder) {
      for (const m of code.matchAll(PASS_ORDER_CLOUD_OFFSET_RE)) {
        const offset = Number(m[1]);
        const line = lineAt(code, m.index ?? 0);
        let features = byOffset.get(offset);
        if (!features) {
          features = new Map<string, string>();
          byOffset.set(offset, features);
        }
        if (!features.has(feature)) {
          features.set(feature, `${rel}:${line}`);
        }
      }
    }

    if (mayBeginPass) {
      const missingLines: number[] = [];
      for (const bm of code.matchAll(BEGIN_RENDER_PASS_RE)) {
        const idx = bm.index ?? 0;
        const blockEnd = findEnclosingBlockEnd(code, idx);
        if (!APPLY_SHARED_VIEWPORT_RE.test(code.slice(idx, blockEnd))) {
          missingLines.push(lineAt(code, idx));
        }
      }
      if (missingLines.length > 0) {
        let allowed = 0;
        if (missingViewportAllow instanceof Set) {
          allowed = missingViewportAllow.has(rel) ? missingLines.length : 0;
        } else {
          const allowMap = missingViewportAllow as Readonly<Record<string, number>>;
          allowed = Object.hasOwn(allowMap, rel) ? (allowMap[rel] ?? 0) : 0;
        }
        for (const line of missingLines.slice(allowed)) {
          errors.push(
            `${rel}:${line}: standalone 'beginRenderPass(' must pair with 'applySharedColorViewport(' so scaled internal render targets draw to the right viewport`,
          );
        }
      }
    }

    if (mayPerfNow) {
      const perfLines: number[] = [];
      for (const m of code.matchAll(ENCODE_SIG_RE)) {
        const openParen = (m.index ?? 0) + m[0].length - 1;
        const closeParen = findMatchingDelim(code, openParen, '(', ')');
        if (closeParen === -1) continue;
        const brace = code.indexOf('{', closeParen + 1);
        if (brace === -1) continue;
        const headerGap = code.slice(closeParen + 1, brace);
        if (headerGap.includes(';')) continue;
        const closeBrace = findMatchingDelim(code, brace, '{', '}');
        const bodyEnd = closeBrace === -1 ? code.length : closeBrace + 1;
        const body = code.slice(brace, bodyEnd);
        for (const pm of body.matchAll(PERF_NOW_RE)) {
          perfLines.push(lineAt(code, brace + (pm.index ?? 0)));
        }
      }
      const allowed = Object.hasOwn(perfAllow, rel) ? (perfAllow[rel] ?? 0) : 0;
      for (const line of perfLines.slice(allowed)) {
        errors.push(
          `${rel}:${line}: raw 'performance.now()' inside encode() is forbidden; route frame timing via obs / measureBudget instead`,
        );
      }
    }

    if (mayRingGen) {
      const genLines: number[] = [];
      for (const m of code.matchAll(RING_GEN_RE)) {
        genLines.push(lineAt(code, m.index ?? 0));
      }
      const allowed = Object.hasOwn(ringGenAllow, rel) ? (ringGenAllow[rel] ?? 0) : 0;
      for (const line of genLines.slice(allowed)) {
        errors.push(`${rel}:${line}: replace non-existent 'ring.gen' with 'ring.generator'`);
      }
    }
  }

  if (opts.passOrder) {
    for (const [offset, features] of [...byOffset.entries()].sort((a, b) => a[0] - b[0])) {
      if (features.size <= 1) continue;
      const allowed = Object.hasOwn(legacyOffsets, offset) ? legacyOffsets[offset] : undefined;
      const allowedSet = allowed ? new Set(allowed) : null;
      const allAllowed =
        allowedSet !== null && [...features.keys()].every((feat) => allowedSet.has(feat));
      if (allAllowed) continue;

      const sites = [...features.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([feat, loc]) => `${feat} (${loc})`)
        .join(', ');
      for (const [feat, loc] of [...features.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (allowedSet?.has(feat)) continue;
        errors.push(
          `${loc}: duplicate PASS_ORDER.clouds + ${offset} (${310 + offset}) collides across render passes: ${sites}`,
        );
      }
    }
  }

  return errors;
}

/** Rule 1: Flag duplicate `PASS_ORDER.clouds + N` assignments across `packages/render/src/<feature>/*.ts`. */
export function checkPassOrderUniqueness(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] {
  return scanRenderDirectory(root, allowlists, {
    passOrder: true,
    renderHygiene: false,
    ringGen: false,
  });
}

/** Rule 2: Require `applySharedColorViewport` alongside `beginRenderPass(` and ban `performance.now()` in `encode()`. */
export function checkRenderPassHygiene(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] {
  return scanRenderDirectory(root, allowlists, {
    passOrder: false,
    renderHygiene: true,
    ringGen: false,
  });
}

/** Rule 3: Forbid legacy `ring.gen` / `ring?.gen` property access in `packages/render/src/**` (use `ring.generator`). */
export function checkRingGenProperty(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] {
  return scanRenderDirectory(root, allowlists, {
    passOrder: false,
    renderHygiene: false,
    ringGen: true,
  });
}

/** Rule 4: Flag `Math.floor(ctx.tilesAround0 / step)` inside `packages/worldgen/src/generators/*.ts`. */
export function checkWorldgenNonPotWrap(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] {
  const genDir = join(root, 'packages/worldgen/src/generators');
  if (!existsSync(genDir)) return [];
  const allow = allowlists.worldgenNonPotWrap ?? LEGACY_WORLDGEN_NON_POT_WRAP_ALLOWLIST;
  const errors: string[] = [];

  for (const entry of readdirSync(genDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
    const file = join(genDir, entry.name);
    const raw = readSnapshotText(file);
    if (!raw.includes('tilesAround0')) continue;
    const rel = toPosix(relative(root, file));
    const code = readSnapshotStrippedCode(file, stripNonCode);
    const lines: number[] = [];
    for (const m of code.matchAll(FLOOR_TILES_AROUND_RE)) {
      lines.push(lineAt(code, m.index ?? 0));
    }
    const allowed = Object.hasOwn(allow, rel) ? (allow[rel] ?? 0) : 0;
    for (const line of lines.slice(allowed)) {
      errors.push(
        `${rel}:${line}: unsafe non-PoT coarse-LOD wrap 'Math.floor(tilesAround0 / step)'; guard with 'ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts'`,
      );
    }
  }
  return errors;
}

type CssSpecificity = readonly [number, number, number];

interface ParsedCssRule {
  readonly isForced: boolean;
  readonly selectors: readonly string[];
  readonly decls: string;
  readonly line: number;
}

function splitCssSelectors(selText: string): string[] {
  const out: string[] = [];
  let paren = 0;
  let bracket = 0;
  let start = 0;
  for (let i = 0; i < selText.length; i++) {
    const ch = selText[i];
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === ',' && paren === 0 && bracket === 0) {
      const part = selText.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = selText.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function subjectCssCompound(sel: string): string {
  let paren = 0;
  let bracket = 0;
  let lastBreak = -1;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (
      paren === 0 &&
      bracket === 0 &&
      (ch === ' ' || ch === '\t' || ch === '\n' || ch === '>' || ch === '+' || ch === '~')
    ) {
      lastBreak = i;
    }
  }
  return sel.slice(lastBreak + 1);
}

function compareSpecificity(x: CssSpecificity, y: CssSpecificity): number {
  if (x[0] !== y[0]) return x[0] - y[0];
  if (x[1] !== y[1]) return x[1] - y[1];
  return x[2] - y[2];
}

function formatSpecificity(s: CssSpecificity): string {
  return `(${s[0]},${s[1]},${s[2]})`;
}

function stripPseudoWrapperArgs(
  sel: string,
  fnNames: readonly string[],
  onArgs: (argsText: string) => void,
): string {
  let out = '';
  let i = 0;
  while (i < sel.length) {
    let matchedName = '';
    for (const fn of fnNames) {
      if (sel.startsWith(fn, i)) {
        matchedName = fn;
        break;
      }
    }
    if (!matchedName) {
      out += sel[i];
      i++;
      continue;
    }
    const openParen = i + matchedName.length - 1;
    const closeParen = findMatchingDelim(sel, openParen, '(', ')');
    if (closeParen === -1) {
      out += sel[i];
      i++;
      continue;
    }
    onArgs(sel.slice(openParen + 1, closeParen));
    out += ' ';
    i = closeParen + 1;
  }
  return out;
}

function selectorSpecificity(sel: string): CssSpecificity {
  let a = 0;
  let b = 0;
  let c = 0;

  let s = stripPseudoWrapperArgs(sel, [':where('], () => {});
  s = stripPseudoWrapperArgs(s, [':is(', ':not(', ':has('], (argsText) => {
    let best: CssSpecificity = [0, 0, 0];
    for (const arg of splitCssSelectors(argsText)) {
      const argSpec = selectorSpecificity(arg);
      if (compareSpecificity(argSpec, best) > 0) best = argSpec;
    }
    a += best[0];
    b += best[1];
    c += best[2];
  });

  s = s.replace(/::[a-zA-Z_-][a-zA-Z0-9_-]*/g, () => {
    c++;
    return ' ';
  });
  s = s.replace(/\[[^\]]*\]/g, () => {
    b++;
    return ' ';
  });
  s = s.replace(/#[a-zA-Z_-][a-zA-Z0-9_-]*/g, () => {
    a++;
    return ' ';
  });
  s = s.replace(/\.[a-zA-Z_-][a-zA-Z0-9_-]*/g, () => {
    b++;
    return ' ';
  });
  s = s.replace(/:[a-zA-Z_-][a-zA-Z0-9_-]*/g, () => {
    b++;
    return ' ';
  });
  for (const tok of s.split(/[\s>+~]+/)) {
    if (!tok || tok === '*' || tok === 'EXPR') continue;
    if (/^[a-zA-Z][a-zA-Z0-9-]*$/.test(tok)) c++;
  }
  return [a, b, c];
}

function extractCssRules(
  blockText: string,
  blockOffset: number,
  fullCss: string,
  isForced: boolean,
  out: ParsedCssRule[],
  fcLines: number[],
): void {
  let pos = 0;
  while (pos < blockText.length) {
    const open = blockText.indexOf('{', pos);
    if (open === -1) break;
    const close = findMatchingDelim(blockText, open, '{', '}');
    if (close === -1) break;
    const header = blockText.slice(pos, open).trim();
    const body = blockText.slice(open + 1, close);
    const absOpen = blockOffset + open;
    if (header.startsWith('@')) {
      const innerForced = FORCED_COLORS_MEDIA_HEADER_RE.test(header);
      if (innerForced) fcLines.push(lineAt(fullCss, absOpen));
      if (!header.startsWith('@keyframes') && !header.startsWith('@-webkit-keyframes')) {
        extractCssRules(body, absOpen + 1, fullCss, isForced || innerForced, out, fcLines);
      }
    } else if (header.length > 0) {
      out.push({
        isForced,
        selectors: splitCssSelectors(header),
        decls: body,
        line: lineAt(fullCss, absOpen),
      });
    }
    pos = close + 1;
  }
}

interface ForcedColorsScanOptions {
  readonly buttons: boolean;
  readonly states: boolean;
}

function scanForcedColorsCss(
  root: string,
  allowlists: PrQualityGuardAllowlists,
  dirs: readonly string[],
  opts: ForcedColorsScanOptions,
): string[] {
  const btnAllow = allowlists.forcedColorsButtons ?? LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST;
  const specAllow =
    allowlists.forcedColorsSpecificity ?? LEGACY_FORCED_COLORS_SPECIFICITY_ALLOWLIST;
  const focusAllow = allowlists.forcedColorsFocus ?? LEGACY_FORCED_COLORS_FOCUS_ALLOWLIST;
  const errors: string[] = [];

  for (const dir of dirs) {
    for (const file of listRuntimeCssOrTsFiles(join(root, dir))) {
      const raw = readSnapshotText(file);
      if (!raw.includes('forced-colors')) continue;
      const rel = toPosix(relative(root, file));
      const cssText = flattenCssStringsPreserveLines(raw, file.endsWith('.css'));
      const rules: ParsedCssRule[] = [];
      const fcLines: number[] = [];
      extractCssRules(cssText, 0, cssText, false, rules, fcLines);
      const fcRules = rules.filter((r) => r.isForced);
      if (fcRules.length === 0) continue;

      if (opts.buttons) {
        const badLines: number[] = [];
        for (const r of fcRules) {
          const joined = r.selectors.join(', ');
          if (FORCED_COLORS_BTN_SELECTOR_RE.test(joined) && FORCED_COLORS_CANVAS_RE.test(r.decls)) {
            badLines.push(r.line);
          }
        }
        const allowed = Object.hasOwn(btnAllow, rel) ? (btnAllow[rel] ?? 0) : 0;
        for (const line of badLines.slice(allowed)) {
          errors.push(
            `${rel}:${line}: @media (forced-colors: active) button rule uses Canvas/CanvasText instead of ButtonFace/ButtonText`,
          );
        }
      }

      if (opts.states) {
        const nonFcRules = rules.filter((r) => !r.isForced);
        const specHits = new Map<string, string>();

        for (const rOut of nonFcRules) {
          if (!FORCED_COLORS_VISUAL_PROP_RE.test(rOut.decls)) continue;
          for (const sOut of rOut.selectors) {
            const subjOut = subjectCssCompound(sOut);
            const sm = FORCED_COLORS_STATE_RE.exec(subjOut);
            if (!sm) continue;
            const specOut = selectorSpecificity(sOut);
            if (specOut[0] === 0 && specOut[1] < 2) continue;
            const stateRaw = sm[1] ?? sm[0];
            const stateTok = stateRaw.startsWith('[')
              ? (stateRaw.split('=')[0]?.replace(/\]$/, '') ?? stateRaw)
              : stateRaw;
            const classes: readonly string[] = subjOut.match(CSS_CLASS_TOKEN_RE) ?? [];
            for (const cls of classes) {
              const fcLowRule = fcRules.find((rf) =>
                rf.selectors.some((sf) => {
                  const sCls: readonly string[] =
                    subjectCssCompound(sf).match(CSS_CLASS_TOKEN_RE) ?? [];
                  return (
                    sCls.includes(cls) && compareSpecificity(selectorSpecificity(sf), specOut) < 0
                  );
                }),
              );
              if (!fcLowRule) continue;

              const fcCovered = fcRules.some((rf) =>
                rf.selectors.some((sf) => {
                  const subjFc = subjectCssCompound(sf);
                  const sCls: readonly string[] = subjFc.match(CSS_CLASS_TOKEN_RE) ?? [];
                  if (!sCls.includes(cls) && !subjFc.includes(`button${stateTok}`)) return false;
                  const fcSpec = selectorSpecificity(sf);
                  return (
                    compareSpecificity(fcSpec, specOut) >= 0 &&
                    (sf.includes(stateTok) || compareSpecificity(fcSpec, specOut) > 0)
                  );
                }),
              );
              if (!fcCovered) {
                const key = `${cls}${stateTok}`;
                if (!specHits.has(key)) {
                  specHits.set(
                    key,
                    `${rel}:${fcLowRule.line}: @media (forced-colors: active) rule for '${cls}' (${formatSpecificity(selectorSpecificity(fcLowRule.selectors[0] ?? cls))}) is overridden by '${sOut}' (${formatSpecificity(specOut)}) at line ${rOut.line}; match state specificity inside @media (forced-colors: active)`,
                  );
                }
              }
            }
          }
        }

        const specAllowed = Object.hasOwn(specAllow, rel) ? (specAllow[rel] ?? 0) : 0;
        for (const msg of [...specHits.values()].slice(specAllowed)) {
          errors.push(msg);
        }

        const isInteractive =
          INTERACTIVE_DOM_RE.test(raw) ||
          rules.some((r) => r.selectors.some((s) => INTERACTIVE_CSS_SELECTOR_RE.test(s)));
        if (isInteractive) {
          const hasFocusHighlight = fcRules.some(
            (r) =>
              r.selectors.some((s) => s.includes(':focus-visible')) &&
              HIGHLIGHT_TOKEN_RE.test(r.decls),
          );
          if (!hasFocusHighlight) {
            const focusAllowed = Object.hasOwn(focusAllow, rel) ? (focusAllow[rel] ?? 0) : 0;
            if (focusAllowed < 1) {
              const focusLine = fcLines[0] ?? 1;
              errors.push(
                `${rel}:${focusLine}: interactive @media (forced-colors: active) styles lack a ':focus-visible' rule using 'Highlight'`,
              );
            }
          }
        }
      }
    }
  }

  return errors;
}

/** Rule 5a: Flag `@media (forced-colors: active)` button CSS rules using `Canvas`/`CanvasText`. */
export function checkForcedColorsButtons(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
  dirs: readonly string[] = ['apps/web/src', 'packages/ui/src'],
): string[] {
  return scanForcedColorsCss(root, allowlists, dirs, { buttons: true, states: false });
}

/** Rule 5b: Flag `@media (forced-colors: active)` specificity overrides and missing `:focus-visible` `Highlight`. */
export function checkForcedColorsStates(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
  dirs: readonly string[] = ['apps/web/src', 'packages/ui/src'],
): string[] {
  return scanForcedColorsCss(root, allowlists, dirs, { buttons: false, states: true });
}

/** Runs all 5 static PR quality guards across the repository (`Closes #3110`). */
export function checkPrQualityGuards(
  root: string,
  allowlists: PrQualityGuardAllowlists = {},
): string[] {
  return [
    ...scanRenderDirectory(root, allowlists, {
      passOrder: true,
      renderHygiene: true,
      ringGen: true,
    }),
    ...checkWorldgenNonPotWrap(root, allowlists),
    ...scanForcedColorsCss(root, allowlists, ['apps/web/src', 'packages/ui/src'], {
      buttons: true,
      states: true,
    }),
  ];
}
