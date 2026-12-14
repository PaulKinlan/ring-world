// Visible-consequence copy, evidence-backed cost guidance, forced-setting explanations,
// and per-option "return to automatic" helpers for Living Ring & visual Options (#5982).
// Pure module: zero DOM or heavy worker imports (`0 B` added to bare `/` cold boot).
import { LIVING_RING_OPTION_SET } from './packs.ts';
import {
  isLivingRingOptedOutByUmbrella,
  isOptionOptedOut,
  type OptionToggleDefinition,
} from './preferences.ts';
import { normalizeOptionsPreferences, type OptionsPreferences } from './storage.ts';

export type LivingRingAreaId =
  | 'wildlife-density'
  | 'cave-lighting'
  | 'vegetation-distance'
  | 'atmosphere'
  | 'weather'
  | 'water'
  | 'shadows';

type ControlSupportStatus = 'supported-live' | 'supported-reload' | 'tier-only';

type CostGuidanceRank = 'unranked' | 'low' | 'low-moderate' | 'moderate-cave' | 'high';

interface LivingRingAreaMapping {
  readonly id: LivingRingAreaId;
  readonly label: string;
  readonly controls: readonly string[];
  readonly owners: readonly string[];
  readonly support: ControlSupportStatus;
  readonly applyBehavior: string;
  readonly visibleChange: string;
  readonly costRank: CostGuidanceRank;
  readonly costLabel: string;
  readonly evidenceNote: string;
  readonly needsHardwareCheck: boolean;
  readonly followUpNote?: string;
}

export interface OptionVisualGuidance {
  readonly flag: string;
  readonly visibleChange: string;
  readonly costRank: CostGuidanceRank;
  readonly costLabel: string;
  readonly evidenceNote: string;
  readonly needsHardwareCheck: boolean;
}

interface LifeDensityStateInfo {
  readonly effectiveMode: 'minimal' | 'serene' | 'rich';
  readonly source: 'low-quality' | 'url' | 'custom' | 'auto';
  readonly visibleEffect: string;
  readonly costNote: string;
  readonly forcedReason?: string;
  readonly canReturnToAuto: boolean;
}

type OptionControlSource =
  | 'url-on'
  | 'url-off'
  | 'low-quality'
  | 'umbrella-off'
  | 'custom-on'
  | 'custom-off'
  | 'auto';

export interface OptionControlState {
  readonly effectiveEnabled: boolean;
  readonly automaticEnabled: boolean;
  readonly source: OptionControlSource;
  readonly sourceBadge: string;
  readonly hasCustomOverride: boolean;
  readonly hasUrlToken: boolean;
  readonly canResetToAuto: boolean;
  readonly forcedReason?: string;
}

export const LIVING_RING_CAVE_LAPTOP_TIP =
  'On a laptop: keeping Ring-Native Wildlife & Rain On while disabling Caves Lighting cuts subterranean pass work inside caves without changing outdoor terrain or fauna. Single-pass timings do not predict full laptop FPS; check results with Perf HUD (Alt+Shift+O).';

/** Complete audit mapping all 7 requested Living Ring & graphics areas to current shipped controls. */
export const LIVING_RING_CONTROL_MAP: readonly LivingRingAreaMapping[] = Object.freeze([
  Object.freeze({
    id: 'wildlife-density',
    label: 'Wildlife & Living Density',
    controls: Object.freeze([
      'Life Density (Minimal / Serene / Rich)',
      'Ring-Native Wildlife (fauna)',
    ]),
    owners: Object.freeze([
      'apps/web/src/options-drawer/life-density.ts',
      'apps/web/src/flags/fauna.ts',
    ]),
    support: 'supported-live',
    applyBehavior:
      'Life Density switches ambient ecology passes live; Fauna toggles boid herds (< 400 m) & spatial calls on Apply & Reload (auto-paused on ?q=low; Sky Flocks stays opt-in).',
    visibleChange:
      'Minimal pauses horizon cues and dynamic micro-ecology passes live; disabling Fauna removes nearby animal herds and calls while keeping terrain and weather.',
    costRank: 'unranked',
    costLabel: 'Cost: Unranked (pending dense GPU re-capture)',
    evidenceNote:
      'CPU ecology director < 0.05 ms; isolated FaunaPass measured 0.075–0.111 ms p50 @ 1080p/1440p Metal 3 (5ac3403a0, #5833) and Small Ring Fauna gpuSum p50 = 9.675 ms. Standalone dense whole-page fauna ON vs OFF delta & integrated laptop validation remain unmeasured.',
    needsHardwareCheck: true,
  }),
  Object.freeze({
    id: 'cave-lighting',
    label: 'Cave Lighting & Starwell Shafts',
    controls: Object.freeze(['Caves Lighting & Starwell Shafts (caves-lighting)']),
    owners: Object.freeze([
      'apps/web/src/flags/caves-lighting.ts',
      'packages/render/src/caves-lighting/',
    ]),
    support: 'supported-reload',
    applyBehavior:
      'Reloads worker passes (High default; auto-paused on ?q=low or ?flags=no-living-ring).',
    visibleChange:
      'Removes skylight/starwell shafts, subterranean bounce glow, and the Shift+C suit headlamp while keeping carved cave geometry intact.',
    costRank: 'moderate-cave',
    costLabel: 'Cost: Moderate GPU in caves · Negligible outdoors',
    evidenceNote:
      'Apple Metal 3 2560x1440 worst-case wall_mixed (4 lights + lamp + starwell): 0.493–0.497 ms coalesced / 0.330–0.332 ms half-res (#5957, -34% from 0.750 ms); sky_shafts 0.353 ms coalesced / 0.263 ms half-res (#5714). Integrated laptop cave FPS delta is unmeasured.',
    needsHardwareCheck: true,
  }),
  Object.freeze({
    id: 'vegetation-distance',
    label: 'Vegetation Distance (Grass & Trees)',
    controls: Object.freeze(['Quality preset (Low / Medium vs High / Ultra)']),
    owners: Object.freeze([
      'packages/core/src/quality.ts',
      'packages/render/src/groundcover/cell.ts',
      'packages/render/src/trees/pass.ts',
    ]),
    support: 'tier-only',
    applyBehavior:
      'Tied to Quality tier (plants: low vs high); no standalone distance slider in Options yet. Arch plants stay opt-in (?flags=overview-plants).',
    visibleChange:
      'Lower quality draws grass out to 30 m (from 90 m) and trees to 1.5 km (from 3 km). Nearby grass and nearby trees stay visible.',
    costRank: 'unranked',
    costLabel: 'Cost: Unranked standalone (follow-up)',
    evidenceNote:
      'Quality plants=low/high trims grass range 90 -> 30 m and tree residency 3 -> 1.5 km; Metal 3 gpu.trees measured 0.028–0.087 ms (#4722, #5640) with Hi-Z grass occlusion (#5376). Standalone distance slider delta unmeasured.',
    needsHardwareCheck: true,
    followUpNote:
      'Follow-up: expose a dedicated Vegetation Distance preset/slider if GPU profiles warrant splitting from Quality.',
  }),
  Object.freeze({
    id: 'atmosphere',
    label: 'Atmosphere & Clouds',
    controls: Object.freeze(['Quality preset & Hi-Fi Visual Stack (render-hifi)']),
    owners: Object.freeze([
      'apps/web/src/flags/atmo-hifi.ts',
      'packages/render/src/atmosphere-hifi/',
      'packages/render/src/clouds/',
    ]),
    support: 'tier-only',
    applyBehavior:
      'Grouped under Hi-Fi Visual Stack on reload & Quality tier (aerial slices & cloud steps vary by preset; no standalone atmo-hifi drawer toggle).',
    visibleChange:
      'Low quality reduces cloud raymarch steps and aerial slices (32 -> 16), softening distant haze while keeping sky colour and horizon cues.',
    costRank: 'low',
    costLabel: 'Cost: Low GPU on Metal 3 (~0.06 ms atmo + 0.25–0.36 ms clouds)',
    evidenceNote:
      'Apple Metal 3 1440p Retina p50: hifi-sky 0.027–0.028 ms, atmosphere-hifi 0.036–0.059 ms (#736), clouds 0.246–0.362 ms (#5293). Integrated GPU timing uncaptured.',
    needsHardwareCheck: false,
    followUpNote:
      'Follow-up: decide whether Atmosphere/Clouds should expose standalone reload switches separate from Quality.',
  }),
  Object.freeze({
    id: 'weather',
    label: 'Weather & Storm Precipitation',
    controls: Object.freeze([
      'Precipitation & Storm Barometer (weather-precip)',
      'Dynamic Coupled Weather (weather-coupled)',
    ]),
    owners: Object.freeze([
      'apps/web/src/flags/weather-precip.ts',
      'apps/web/src/flags/weather-coupled.ts',
    ]),
    support: 'supported-reload',
    applyBehavior:
      'Reloads worker passes (High defaults; auto-paused on ?q=low or ?flags=no-living-ring; Terminator Weather stays opt-in).',
    visibleChange:
      'Turning off Precipitation clears rain, snow, and dust sheets plus wet-surface sheen; terrain and wildlife remain active.',
    costRank: 'low',
    costLabel: 'Cost: Low GPU standalone (WeatherPass)',
    evidenceNote:
      'Isolated Metal 3 WeatherPass: 0.172 ms p50 @ 1440p and 0.198 ms p50 @ 1080p (#5581). Coupled storm front coordination cost kept unranked.',
    needsHardwareCheck: false,
  }),
  Object.freeze({
    id: 'water',
    label: 'Water & Reflections',
    controls: Object.freeze(['Quality preset & Hi-Fi Visual Stack (render-hifi)']),
    owners: Object.freeze(['packages/render/src/water/pass.ts', 'packages/core/src/quality.ts']),
    support: 'tier-only',
    applyBehavior:
      'Grouped under Hi-Fi Visual Stack & Quality preset (5 vs 2 wave octaves, SSR < 1.8 km & refraction < 260 m; no standalone water toggle yet).',
    visibleChange:
      'Lower quality simplifies wave motion and switches water reflections to sky/arch probes instead of screen-space refraction and local SSR.',
    costRank: 'low-moderate',
    costLabel: 'Cost: Low–Moderate GPU (~0.26–0.44 ms Metal 3)',
    evidenceNote:
      'Metal 3 1440p High gpu.water p50: 0.260–0.309 ms Meadow/Storm (#5581) and 0.343–0.442 ms Coastal/Ground (#5376).',
    needsHardwareCheck: false,
    followUpNote:
      'Follow-up: evaluate a standalone Reflections / Water Quality switch outside Quality preset.',
  }),
  Object.freeze({
    id: 'shadows',
    label: 'Sun & Terrain Shadows',
    controls: Object.freeze(['Sun & Terrain Shadows (render-shadows)']),
    owners: Object.freeze([
      'packages/render/src/shadows/pass.ts',
      'apps/web/src/skeleton/default-flags.ts',
    ]),
    support: 'supported-reload',
    applyBehavior:
      'Reloads worker passes (active on High and Low presets unless disabled; Quality lowers 4 cascades 2048 px -> 2 cascades 1024 px).',
    visibleChange:
      'Removes terrain self-shadowing and directional sun shadow cascades cast by ridges, trees, and structures.',
    costRank: 'low-moderate',
    costLabel: 'Cost: Low–Moderate GPU (~0.06–0.28 ms Metal 3)',
    evidenceNote:
      'Metal 3 gpu.shadows p50: 0.057–0.28 ms High (#4722, #5640) and 0.088–0.166 ms Low (p95 up to 0.98 ms in storm, #5838).',
    needsHardwareCheck: false,
  }),
]);

const OPTION_GUIDANCE_ENTRIES: readonly OptionVisualGuidance[] = Object.freeze([
  Object.freeze({
    flag: 'caves-lighting',
    visibleChange:
      'What changes: turns off starwell shafts, subterranean enclosure bounce glow, and the Shift+C lamp inside caves; cave tunnels and outdoor terrain stay unchanged.',
    costRank: 'moderate-cave',
    costLabel: 'Cost: Moderate GPU in caves · Negligible outdoors',
    evidenceNote:
      'Metal 3 1440p wall_mixed: 0.493–0.497 ms coalesced / 0.330–0.332 ms half-res (#5957); sky shafts 0.353 / 0.263 ms (#5714). Integrated laptop GPU cave capture pending.',
    needsHardwareCheck: true,
  }),
  Object.freeze({
    flag: 'render-shadows',
    visibleChange:
      'What changes: disables terrain heightfield self-shadowing and directional sun shadow cascades for trees, props, and structures.',
    costRank: 'low-moderate',
    costLabel: 'Cost: Low–Moderate GPU (0.06–0.28 ms Metal 3)',
    evidenceNote:
      'Metal 3 gpu.shadows p50: 0.057–0.28 ms High (#4722, #5640) and 0.088–0.166 ms Low (storm p95 up to 0.98 ms, #5838).',
    needsHardwareCheck: false,
  }),
  Object.freeze({
    flag: 'weather-precip',
    visibleChange:
      'What changes: clears rain, snow, and dust sheets plus wet-surface sheen while keeping terrain, wildlife, and sky clear.',
    costRank: 'low',
    costLabel: 'Cost: Low GPU standalone (~0.17–0.20 ms Metal 3)',
    evidenceNote:
      'Isolated Metal 3 WeatherPass: 0.172 ms p50 @ 1440p / 0.198 ms @ 1080p (#5581). Integrated laptop GPU capture not run.',
    needsHardwareCheck: false,
  }),
  Object.freeze({
    flag: 'weather-coupled',
    visibleChange:
      'What changes: unlinks storm-front cloud shifts, gusts, and barometer updates from surface weather while leaving manual controls intact.',
    costRank: 'unranked',
    costLabel: 'Cost: Unranked (lightweight simulation sync)',
    evidenceNote:
      'Isolated storm-front GPU delta was not separated from landmarks in whole-page #5581 captures; kept unranked.',
    needsHardwareCheck: false,
  }),
  Object.freeze({
    flag: 'fauna',
    visibleChange:
      'What changes: hides boid animal herds within 400 m and spatial wildlife calls; terrain and ambient micro-ecology stay.',
    costRank: 'unranked',
    costLabel: 'Cost: Unranked in dense scenes (pending GPU check)',
    evidenceNote:
      'Isolated FaunaPass measured 0.075–0.111 ms p50 @ 1080p/1440p Metal 3 (5ac3403a0, #5833, <= 0.45 ms budget) and 0.067 ms CPU; whole-page dense fauna ON vs OFF ABBA delta and integrated laptop GPU check remain unmeasured.',
    needsHardwareCheck: true,
  }),
  Object.freeze({
    flag: 'season-look',
    visibleChange:
      'What changes: freezes seasonal leaf, grass, ground, and snow tinting to the base biome look while keeping terrain and trees.',
    costRank: 'unranked',
    costLabel: 'Cost: Unranked (tint update; winter GPU check pending)',
    evidenceNote:
      'Updates seasonal palette uniforms at <= 1 Hz without dedicated geometry draws; paired winter run was confounded by pre-fix fauna pass (#5715, #5833).',
    needsHardwareCheck: true,
  }),
  Object.freeze({
    flag: 'render-hifi',
    visibleChange:
      'What changes: disables the 16-pass visual stack (high-res sky, shadows, water waves/SSR, grass, trees, clouds, AO, and TAA), keeping crisp baseline terrain and sky.',
    costRank: 'high',
    costLabel: 'Cost: High GPU overall (full 16-pass visual stack)',
    evidenceNote:
      'Disabling Hi-Fi reverts all 16 M1.5 visual passes at once; use individual toggles above (or Quality: Low) before turning off the whole stack.',
    needsHardwareCheck: false,
  }),
  Object.freeze({
    flag: 'four-tier-quality',
    visibleChange:
      'What changes: disables automatic downshift between Ultra/High/Medium/Low when frame budget runs heavy.',
    costRank: 'unranked',
    costLabel: 'Cost: Safeguard (prevents auto downshift)',
    evidenceNote:
      'Monitors render.tier-heavy signals with 3 s cooldown (#4603); manual ?q= or Quality choices always take precedence.',
    needsHardwareCheck: false,
  }),
  Object.freeze({
    flag: 'living-explore',
    visibleChange:
      'What changes: leaves base High defaults untouched; turning On opts into extra scenic spectacle layers on reload.',
    costRank: 'unranked',
    costLabel: 'Cost: Unranked opt-in bundle (extra passes)',
    evidenceNote:
      'Unapproved opt-in pack kept off by default (`2026-12-13-m3-living-ring-graduation`).',
    needsHardwareCheck: false,
  }),
]);

const GUIDANCE_BY_FLAG = new Map(OPTION_GUIDANCE_ENTRIES.map((g) => [g.flag, g]));

/** Returns visible consequence and evidence-backed cost metadata for `flag`, if visual/Living Ring. */
export function getOptionVisualGuidance(flag: string): OptionVisualGuidance | undefined {
  return GUIDANCE_BY_FLAG.get(flag);
}

/** Resolves effective state, visible change, and forced explanation for `Life Density` (`minimal`/`serene`/`rich`). */
export function resolveLifeDensityState(
  savedMode: 'minimal' | 'serene' | 'rich',
  lowStart: boolean,
  search: string,
): LifeDensityStateInfo {
  const urlVal = new URLSearchParams(search).get('lifeDensity');
  const validUrl = urlVal === 'minimal' || urlVal === 'serene' || urlVal === 'rich' ? urlVal : null;
  const effectiveMode = lowStart ? 'minimal' : (validUrl ?? savedMode);

  const effectByMode: Record<'minimal' | 'serene' | 'rich', string> = {
    minimal:
      'Minimal: pauses ambient micro-ecology passes and horizon vista cues live; terrain, fauna herds, and weather stay.',
    serene:
      'Serene (Auto): runs up to 2 contextual ambient ecology effects at 75% horizon-cue density when vistas suit them.',
    rich: 'Rich: raises concurrent ambient ecology pass limit from 2 to 3 at full cue density.',
  };
  const costNote =
    effectiveMode === 'minimal'
      ? 'Cost: Director off (~0 ms CPU; GPU delta unranked).'
      : 'Cost: CPU director < 0.05 ms; whole-page GPU impact unranked.';

  if (lowStart) {
    return {
      effectiveMode,
      source: 'low-quality',
      visibleEffect: effectByMode[effectiveMode],
      costNote,
      forcedReason:
        'Forced to Minimal automatically in Low quality (?q=low). Switch to High quality to return to Automatic (Serene).',
      canReturnToAuto: false,
    };
  }
  if (validUrl !== null) {
    return {
      effectiveMode,
      source: 'url',
      visibleEffect: effectByMode[effectiveMode],
      costNote,
      forcedReason: `Forced to ${validUrl[0]?.toUpperCase()}${validUrl.slice(1)} by URL (?lifeDensity=${validUrl}). Remove ?lifeDensity from the URL to return to Automatic (Serene).`,
      canReturnToAuto: false,
    };
  }
  if (savedMode !== 'serene') {
    return {
      effectiveMode,
      source: 'custom',
      visibleEffect: effectByMode[effectiveMode],
      costNote,
      canReturnToAuto: true,
    };
  }
  return {
    effectiveMode,
    source: 'auto',
    visibleEffect: effectByMode[effectiveMode],
    costNote,
    canReturnToAuto: false,
  };
}

/**
 * Computes source precedence (`url-on`, `url-off`, `low-quality`, `umbrella-off`, `custom-on/off`,
 * `auto`), forced explanations, and per-control "Use Auto" availability for any catalog option.
 */
export function describeOptionControlState(
  flag: string,
  prefs: OptionsPreferences,
  urlRequested: ReadonlySet<string>,
  activeAppFlags: ReadonlySet<string>,
  options?: {
    readonly lowStart?: boolean;
    readonly pendingReloadFlags?: ReadonlySet<string>;
    readonly catalogEntry?: OptionToggleDefinition;
    readonly effectiveEnabled?: boolean;
  },
): OptionControlState {
  const defaultOn = options?.catalogEntry?.defaultOn === true;
  const automaticEnabled =
    (defaultOn || activeAppFlags.has(flag)) &&
    !(
      (options?.lowStart === true || isLivingRingOptedOutByUmbrella(urlRequested, flag)) &&
      LIVING_RING_OPTION_SET.has(flag) &&
      !activeAppFlags.has(flag)
    );
  const hasCustomOverride = Object.hasOwn(prefs.flagOverrides, flag);

  let effectiveEnabled = options?.effectiveEnabled;
  if (effectiveEnabled === undefined) {
    if (urlRequested.has(flag)) effectiveEnabled = true;
    else if (isOptionOptedOut(urlRequested, flag)) effectiveEnabled = false;
    else if (
      (options?.lowStart === true || isLivingRingOptedOutByUmbrella(urlRequested, flag)) &&
      LIVING_RING_OPTION_SET.has(flag) &&
      !activeAppFlags.has(flag) &&
      !options?.pendingReloadFlags?.has(flag)
    ) {
      effectiveEnabled = false;
    } else if (hasCustomOverride) {
      effectiveEnabled = Boolean(prefs.flagOverrides[flag]);
    } else {
      effectiveEnabled = automaticEnabled;
    }
  }

  if (urlRequested.has(flag)) {
    return {
      effectiveEnabled,
      automaticEnabled: defaultOn,
      source: 'url-on',
      sourceBadge: 'URL On',
      hasCustomOverride,
      hasUrlToken: true,
      canResetToAuto: true,
      forcedReason: `Forced On by URL (?flags=${flag}). Remove from URL or click Use Auto to return to automatic selection (${defaultOn ? 'On' : 'Off'}).`,
    };
  }
  if (isOptionOptedOut(urlRequested, flag)) {
    return {
      effectiveEnabled,
      automaticEnabled: defaultOn,
      source: 'url-off',
      sourceBadge: 'URL Off',
      hasCustomOverride,
      hasUrlToken: true,
      canResetToAuto: true,
      forcedReason: `Forced Off by URL (?flags=no-${flag}). Toggle On or click Use Auto and Apply & Reload to return to automatic selection (${defaultOn ? 'On' : 'Off'}).`,
    };
  }
  if (
    options?.lowStart === true &&
    LIVING_RING_OPTION_SET.has(flag) &&
    !activeAppFlags.has(flag) &&
    !options?.pendingReloadFlags?.has(flag)
  ) {
    return {
      effectiveEnabled,
      automaticEnabled: false,
      source: 'low-quality',
      sourceBadge: 'Low Quality Pause',
      hasCustomOverride,
      hasUrlToken: false,
      canResetToAuto: hasCustomOverride,
      forcedReason:
        'Paused automatically in Low quality (?q=low) to preserve laptop budgets. Switch to High quality to return to automatic selection.',
    };
  }
  if (
    isLivingRingOptedOutByUmbrella(urlRequested, flag) &&
    !activeAppFlags.has(flag) &&
    !options?.pendingReloadFlags?.has(flag)
  ) {
    const umbrella = isOptionOptedOut(urlRequested, 'living-ring')
      ? 'no-living-ring'
      : 'no-render-hifi';
    return {
      effectiveEnabled,
      automaticEnabled: false,
      source: 'umbrella-off',
      sourceBadge: 'Umbrella Off',
      hasCustomOverride,
      hasUrlToken: false,
      canResetToAuto: hasCustomOverride,
      forcedReason: `Paused by URL umbrella (${umbrella}). Remove ${umbrella} from the URL or toggle explicitly on reload to override.`,
    };
  }
  if (hasCustomOverride) {
    const customOn = Boolean(prefs.flagOverrides[flag]);
    return {
      effectiveEnabled,
      automaticEnabled: defaultOn,
      source: customOn ? 'custom-on' : 'custom-off',
      sourceBadge: customOn ? 'Custom · On' : 'Custom · Off',
      hasCustomOverride: true,
      hasUrlToken: false,
      canResetToAuto: true,
    };
  }
  return {
    effectiveEnabled,
    automaticEnabled,
    source: 'auto',
    sourceBadge: effectiveEnabled ? 'Auto · On' : 'Auto · Off',
    hasCustomOverride: false,
    hasUrlToken: false,
    canResetToAuto: false,
  };
}

/** Removes only `flag` from `prefs.flagOverrides`, returning it to automatic selection without touching unrelated preferences. */
export function clearOptionOverride(prefs: OptionsPreferences, flag: string): OptionsPreferences {
  if (!Object.hasOwn(prefs.flagOverrides, flag)) return prefs;
  const nextOverrides: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(prefs.flagOverrides)) {
    if (k !== flag) nextOverrides[k] = v;
  }
  return normalizeOptionsPreferences({
    ...prefs,
    flagOverrides: nextOverrides,
  });
}
