import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAVE_SHOWCASE_SCENARIOS,
  createInitialShowcaseStates,
  SHOWCASE_TABS,
  type ShowcaseTabId,
  WEATHER_SHOWCASE_SCENARIOS,
} from '../workbench/m3-m6.ts';
import {
  A11Y_SETTINGS_EVENT,
  BUILDING_HUD_EVENT,
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  deriveCaveHazard,
  deriveStormSeverity,
  discoverPanels,
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  FLAG_HUB_EVENT,
  GEAR_HUD_EVENT,
  INVENTORY_HUD_EVENT,
  normalizeA11ySettingsDetail,
  normalizeBuildingHudDetail,
  normalizeCavesHudDetail,
  normalizeFaunaGuideDetail,
  normalizeFlagHubDetail,
  normalizeGearHudDetail,
  normalizeInventoryHudDetail,
  normalizeScriptDecoderDetail,
  normalizeSurvivalHudDetail,
  normalizeTransitRideDetail,
  normalizeUniverseChartDetail,
  normalizeWeatherHudDetail,
  SCRIPT_DECODER_EVENT,
  SURVIVAL_HUD_EVENT,
  TRANSIT_RIDE_EVENT,
  UNIVERSE_CHART_EVENT,
  WEATHER_PRECIP_HUD_ACTION_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
} from './index.ts';

const WORKBENCH_DIR = resolve(import.meta.dirname, '../workbench');

const EXPECTED_TAB_IDS: readonly ShowcaseTabId[] = [
  'flag-hub',
  'universe-chart',
  'transit',
  'script-decoder',
  'survival',
  'inventory',
  'gear',
  'building',
  'a11y-settings',
  'fauna-guide',
  'weather-hud',
  'caves-hud',
];

describe('@arcward/ui M3–M6 workbench completeness (12 showcase tabs)', () => {
  it('registers all 12 M3–M6 showcase tabs matching discovered UI panels', () => {
    expect(SHOWCASE_TABS).toHaveLength(12);
    expect(SHOWCASE_TABS.map((t) => t.id)).toEqual(EXPECTED_TAB_IDS);

    const uniqueIds = new Set(SHOWCASE_TABS.map((t) => t.id));
    const uniqueLabels = new Set(SHOWCASE_TABS.map((t) => t.label.trim()));
    const uniqueEvents = new Set(SHOWCASE_TABS.map((t) => t.eventName));
    expect(uniqueIds.size).toBe(12);
    expect(uniqueLabels.size).toBe(12);
    expect(uniqueEvents.size).toBe(12);

    const discoveredIds = new Set(discoverPanels().map((p) => p.id));
    for (const tab of SHOWCASE_TABS) {
      expect(tab.label.trim().length).toBeGreaterThan(0);
      expect(['modal', 'inline']).toContain(tab.kind);
      expect(discoveredIds.has(tab.panelId)).toBe(true);
    }

    const byId = new Map(SHOWCASE_TABS.map((t) => [t.id, t]));
    expect(byId.get('flag-hub')?.eventName).toBe(FLAG_HUB_EVENT);
    expect(byId.get('universe-chart')?.eventName).toBe(UNIVERSE_CHART_EVENT);
    expect(byId.get('transit')?.eventName).toBe(TRANSIT_RIDE_EVENT);
    expect(byId.get('script-decoder')?.eventName).toBe(SCRIPT_DECODER_EVENT);
    expect(byId.get('survival')?.eventName).toBe(SURVIVAL_HUD_EVENT);
    expect(byId.get('inventory')?.eventName).toBe(INVENTORY_HUD_EVENT);
    expect(byId.get('gear')?.eventName).toBe(GEAR_HUD_EVENT);
    expect(byId.get('building')?.eventName).toBe(BUILDING_HUD_EVENT);
    expect(byId.get('a11y-settings')?.eventName).toBe(A11Y_SETTINGS_EVENT);
    expect(byId.get('fauna-guide')?.eventName).toBe(FAUNA_GUIDE_EVENT);
    expect(byId.get('weather-hud')?.eventName).toBe(WEATHER_PRECIP_HUD_EVENT);
    expect(byId.get('caves-hud')?.eventName).toBe(CAVES_HUD_EVENT);

    expect(byId.get('fauna-guide')?.kind).toBe('modal');
    expect(byId.get('weather-hud')?.kind).toBe('inline');
    expect(byId.get('caves-hud')?.kind).toBe('inline');
  });

  it('normalizes showcase fixtures cleanly across all 12 tabs and scenarios', () => {
    const states = createInitialShowcaseStates();

    expect(normalizeFlagHubDetail(states.flagHub).activeFlags).toEqual(states.flagHub.activeFlags);
    expect(
      normalizeUniverseChartDetail(states.universeChart)?.systems.length ?? 0,
    ).toBeGreaterThanOrEqual(3);
    expect(
      normalizeTransitRideDetail(states.transit)?.stations?.length ?? 0,
    ).toBeGreaterThanOrEqual(3);
    expect(
      normalizeScriptDecoderDetail(states.scriptDecoder)?.glyphs?.length ?? 0,
    ).toBeGreaterThanOrEqual(2);
    expect(normalizeSurvivalHudDetail(states.survival)?.active).toBe(true);
    expect(normalizeInventoryHudDetail(states.inventory)?.slots.length ?? 0).toBeGreaterThanOrEqual(
      2,
    );
    expect(normalizeGearHudDetail(states.gear).activeLens).toBe('script-decoder');
    expect(normalizeBuildingHudDetail(states.building)?.selectedPart).toBe('stone-wall');
    expect(normalizeA11ySettingsDetail(states.a11ySettings)?.active).toBe(true);

    const fauna = normalizeFaunaGuideDetail(states.faunaGuide);
    expect(fauna.active).toBe(true);
    expect(fauna.species.length).toBeGreaterThanOrEqual(3);
    expect(fauna.discoveredCount).toBe(2);
    expect(fauna.scatterCount).toBe(1);

    const weather = normalizeWeatherHudDetail(states.weatherHud);
    expect(weather).not.toBeNull();
    expect(weather?.active).toBe(true);
    expect(weather?.visible).toBe(true);
    expect(WEATHER_SHOWCASE_SCENARIOS.length).toBeGreaterThanOrEqual(4);
    const severities = WEATHER_SHOWCASE_SCENARIOS.flatMap((s) => {
      const norm = normalizeWeatherHudDetail(s);
      return norm ? [deriveStormSeverity(norm)] : [];
    });
    expect(severities).toHaveLength(WEATHER_SHOWCASE_SCENARIOS.length);
    expect(severities).toContain('watch');
    expect(severities).toContain('warning');
    expect(severities).toContain('calm');

    const caves = normalizeCavesHudDetail(states.cavesHud);
    expect(caves).not.toBeNull();
    expect(caves?.active).toBe(true);
    expect(caves?.visible).toBe(true);
    expect(CAVE_SHOWCASE_SCENARIOS.length).toBeGreaterThanOrEqual(4);
    const hazards = CAVE_SHOWCASE_SCENARIOS.flatMap((s) => {
      const norm = normalizeCavesHudDetail(s);
      return norm ? [deriveCaveHazard(norm)] : [];
    });
    expect(hazards).toHaveLength(CAVE_SHOWCASE_SCENARIOS.length);
    expect(hazards).toContain('deep');
    expect(hazards).toContain('low-lamp');
    expect(hazards).toContain('flooded');
    expect(hazards).toContain('safe');
  });

  it('keeps workbench HTML, TS module, and Chromium verifier aligned with all 12 tabs', () => {
    const html = readFileSync(resolve(WORKBENCH_DIR, 'm3-m6.html'), 'utf8');
    const tsSource = readFileSync(resolve(WORKBENCH_DIR, 'm3-m6.ts'), 'utf8');
    const verifySource = readFileSync(resolve(WORKBENCH_DIR, 'verify-m3-m6.mjs'), 'utf8');

    for (const marker of [
      'id="game"',
      'id="m3-m6-bar"',
      'id="m3-m6-tabs"',
      'role="tablist"',
      'id="m3-m6-controls"',
      'id="wb-open-modal"',
      'id="wb-sky-toggle"',
      'id="m3-m6-status"',
      'id="ui"',
      'src="./m3-m6.ts"',
    ]) {
      expect(html).toContain(marker);
    }

    for (const actionEvent of [
      FAUNA_GUIDE_ACTION_EVENT,
      WEATHER_PRECIP_HUD_ACTION_EVENT,
      CAVES_HUD_ACTION_EVENT,
    ]) {
      expect(actionEvent).toMatch(/^arcward:/);
    }
    expect(tsSource).toContain('FAUNA_GUIDE_ACTION_EVENT');
    expect(tsSource).toContain('WEATHER_PRECIP_HUD_ACTION_EVENT');
    expect(tsSource).toContain('CAVES_HUD_ACTION_EVENT');

    expect(verifySource).toContain('assert.equal(tabs.length, 12');
    for (const tabId of ['fauna-guide', 'weather-hud', 'caves-hud']) {
      expect(verifySource).toContain(tabId);
    }

    expect(html).toContain(':focus-visible');
    expect(html).toContain('@media (prefers-reduced-motion: reduce)');
    expect(html).toContain('@media (forced-colors: active)');

    expect(tsSource).toContain('pagehide');
    expect(tsSource).toContain('pageshow');
    expect(tsSource).toContain('persisted');

    for (const src of [html, tsSource]) {
      expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }
  });
});
