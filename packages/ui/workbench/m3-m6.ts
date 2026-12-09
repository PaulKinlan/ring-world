// Interactive M3–M6 showcase workbench (`packages/ui/workbench/m3-m6.html`).
// Switches across Flag Hub, Universe Chart, Transit, Script Decoder, Survival, Inventory, Gear,
// Building, A11y Settings, Fauna Guide, Weather HUD, and Caves HUD against real `mountUi`.
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  type A11yPreferences,
  type A11ySettingsPanelDetail,
  BUILDING_ACTION_EVENT,
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  type BuildingActionDetail,
  type BuildingHudDetail,
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  type CavesHudActionDetail,
  type CavesHudDetail,
  DEFAULT_A11Y_PREFERENCES,
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  type FaunaGuideActionDetail,
  type FaunaGuideDetail,
  FLAG_HUB_APPLY_EVENT,
  FLAG_HUB_EVENT,
  type FlagHubApplyDetail,
  type FlagHubDetail,
  GEAR_ACTION_EVENT,
  GEAR_HUD_EVENT,
  type GearActionDetail,
  type GearHudDetail,
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  type InventoryActionDetail,
  type InventoryHudDetail,
  MAX_DEPLOYED_BEACONS,
  mountUi,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  type SuitGearTier,
  type SurveyLensId,
  type SurvivalActionDetail,
  type SurvivalHudDetail,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  type UniverseChartActionDetail,
  type UniverseChartPanelDetail,
  WEATHER_PRECIP_HUD_ACTION_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
  type WeatherHudActionDetail,
  type WeatherHudDetail,
} from '../src/index.ts';
import { fakeApi } from '../src/testing.ts';

export type ShowcaseTabId =
  | 'flag-hub'
  | 'universe-chart'
  | 'transit'
  | 'script-decoder'
  | 'survival'
  | 'inventory'
  | 'gear'
  | 'building'
  | 'a11y-settings'
  | 'fauna-guide'
  | 'weather-hud'
  | 'caves-hud';

export type ShowcaseTabKind = 'modal' | 'inline';

export interface ShowcaseTabMeta {
  readonly id: ShowcaseTabId;
  readonly panelId: string;
  readonly label: string;
  readonly kind: ShowcaseTabKind;
  readonly eventName: string;
}

export const SHOWCASE_TABS: readonly ShowcaseTabMeta[] = [
  {
    id: 'flag-hub',
    panelId: 'flag-hub',
    label: 'Flag Hub',
    kind: 'modal',
    eventName: FLAG_HUB_EVENT,
  },
  {
    id: 'universe-chart',
    panelId: 'universe-chart',
    label: 'Universe Chart',
    kind: 'modal',
    eventName: UNIVERSE_CHART_EVENT,
  },
  {
    id: 'transit',
    panelId: 'transit-ride',
    label: 'Transit',
    kind: 'modal',
    eventName: TRANSIT_RIDE_EVENT,
  },
  {
    id: 'script-decoder',
    panelId: 'script-decoder',
    label: 'Script Decoder',
    kind: 'modal',
    eventName: SCRIPT_DECODER_EVENT,
  },
  {
    id: 'survival',
    panelId: 'survival',
    label: 'Survival',
    kind: 'inline',
    eventName: SURVIVAL_HUD_EVENT,
  },
  {
    id: 'inventory',
    panelId: 'inventory',
    label: 'Inventory',
    kind: 'modal',
    eventName: INVENTORY_HUD_EVENT,
  },
  { id: 'gear', panelId: 'gear', label: 'Gear', kind: 'modal', eventName: GEAR_HUD_EVENT },
  {
    id: 'building',
    panelId: 'building',
    label: 'Building',
    kind: 'inline',
    eventName: BUILDING_HUD_EVENT,
  },
  {
    id: 'a11y-settings',
    panelId: 'a11y-settings',
    label: 'A11y Settings',
    kind: 'modal',
    eventName: A11Y_SETTINGS_EVENT,
  },
  {
    id: 'fauna-guide',
    panelId: 'fauna-guide',
    label: 'Fauna Guide',
    kind: 'modal',
    eventName: FAUNA_GUIDE_EVENT,
  },
  {
    id: 'weather-hud',
    panelId: 'weather-hud',
    label: 'Weather HUD',
    kind: 'inline',
    eventName: WEATHER_PRECIP_HUD_EVENT,
  },
  {
    id: 'caves-hud',
    panelId: 'caves-hud',
    label: 'Caves HUD',
    kind: 'inline',
    eventName: CAVES_HUD_EVENT,
  },
];

export const WEATHER_SHOWCASE_SCENARIOS: readonly [WeatherHudDetail, ...WeatherHudDetail[]] = [
  {
    active: true,
    visible: true,
    pressureHpa: 996.4,
    pressureTrend: 'falling',
    frontPhase: 'approaching',
    precipKind: 'rain',
    precipRate: 0.42,
    windSpeedMps: 16,
    windDirDeg: 225,
    cloudCover: 0.78,
    visibilityM: 3_400,
    stormCellDistM: 12_400,
    tempC: 11.2,
    airDensity: 1.04,
    alertsMuted: false,
    forecastSummary: 'Rain Front Near',
  },
  {
    active: true,
    visible: true,
    pressureHpa: 978.0,
    pressureTrend: 'falling',
    frontPhase: 'squall',
    precipKind: 'rain',
    precipRate: 0.86,
    windSpeedMps: 27,
    windDirDeg: 250,
    cloudCover: 0.96,
    visibilityM: 680,
    stormCellDistM: 4_200,
    tempC: 7.5,
    airDensity: 1.09,
    alertsMuted: false,
    forecastSummary: 'Rain Squall',
  },
  {
    active: true,
    visible: true,
    pressureHpa: 1008.5,
    pressureTrend: 'steady',
    frontPhase: 'approaching',
    precipKind: 'snow',
    precipRate: 0.55,
    windSpeedMps: 14,
    windDirDeg: 35,
    cloudCover: 0.84,
    visibilityM: 1_900,
    stormCellDistM: 18_500,
    tempC: -4.2,
    airDensity: 1.15,
    alertsMuted: false,
    forecastSummary: 'Snow Front Near',
  },
  {
    active: true,
    visible: true,
    pressureHpa: 1024.0,
    pressureTrend: 'rising',
    frontPhase: 'clearing',
    precipKind: 'none',
    precipRate: 0,
    windSpeedMps: 6,
    windDirDeg: 110,
    cloudCover: 0.34,
    visibilityM: 28_000,
    stormCellDistM: 48_000,
    tempC: 17.8,
    airDensity: 1.0,
    alertsMuted: false,
    forecastSummary: 'Front Clearing',
  },
];

export const CAVE_SHOWCASE_SCENARIOS: readonly [CavesHudDetail, ...CavesHudDetail[]] = [
  {
    active: true,
    visible: true,
    depthBelowM: 48,
    enclosure: 0.82,
    flooded: false,
    waterDepthM: 0,
    shaftKind: 'sinkhole',
    nearestShaftDistM: 185,
    shaftBearingDeg: 45,
    skylightLux: 0.14,
    headlampOn: true,
    headlampCharge: 0.88,
  },
  {
    active: true,
    visible: true,
    depthBelowM: 76,
    enclosure: 0.94,
    flooded: false,
    waterDepthM: 0,
    shaftKind: 'starwell',
    nearestShaftDistM: 1_320,
    shaftBearingDeg: 135,
    skylightLux: 0.02,
    headlampOn: false,
    headlampCharge: 0.74,
  },
  {
    active: true,
    visible: true,
    depthBelowM: 112,
    enclosure: 0.97,
    flooded: true,
    waterDepthM: 1.4,
    shaftKind: 'chamber',
    nearestShaftDistM: 640,
    shaftBearingDeg: 270,
    skylightLux: 0.01,
    headlampOn: true,
    headlampCharge: 0.56,
  },
  {
    active: true,
    visible: true,
    depthBelowM: 16,
    enclosure: 0.52,
    flooded: false,
    waterDepthM: 0,
    shaftKind: 'cavern-mouth',
    nearestShaftDistM: 62,
    shaftBearingDeg: 315,
    skylightLux: 0.46,
    headlampOn: false,
    headlampCharge: 0.98,
  },
];

export interface ShowcaseStates {
  flagHub: FlagHubDetail;
  universeChart: UniverseChartPanelDetail;
  transit: TransitRidePanelDetail;
  scriptDecoder: ScriptDecoderPanelDetail;
  survival: SurvivalHudDetail;
  inventory: InventoryHudDetail;
  gear: GearHudDetail;
  building: BuildingHudDetail;
  a11ySettings: A11ySettingsPanelDetail;
  faunaGuide: FaunaGuideDetail;
  weatherHud: WeatherHudDetail;
  cavesHud: CavesHudDetail;
}

/** Creates a fresh deterministic showcase payload snapshot for all 12 M3–M6 tabs. */
export function createInitialShowcaseStates(): ShowcaseStates {
  return {
    flagHub: {
      active: true,
      visible: false,
      activeFlags: [
        'flag-hub',
        'fauna',
        'weather-precip',
        'caves-lighting',
        'building',
        'system-space',
      ],
      urlPreview:
        '/r/amber-reach?flags=flag-hub,fauna,weather-precip,caves-lighting,building,system-space',
    },
    universeChart: {
      active: true,
      openDialog: false,
      mode: 'system-space',
      speedKms: 42.5,
      starRangeAu: 1.0,
      rimSpinKms: 1200,
      currentSystemId: 'sys-amber',
      currentSystemName: 'Amber Reach',
      hasJumpDrive: true,
      gateNearby: true,
      statusMessage: 'Builders Gate aligned for orbital transit',
      systems: [
        {
          id: 'sys-amber',
          name: 'Amber Reach',
          starClass: 'G2',
          ringClass: 'great',
          xNorm: 0.45,
          yNorm: 0.48,
          distanceLy: 0,
          gateLinked: true,
          discovered: true,
          address: 'R-AMB-1',
        },
        {
          id: 'sys-cobalt',
          name: 'Cobalt Arch',
          starClass: 'K1',
          ringClass: 'orbital',
          xNorm: 0.72,
          yNorm: 0.34,
          distanceLy: 14.2,
          gateLinked: true,
          discovered: true,
          address: 'R-COB-9',
        },
        {
          id: 'sys-sable',
          name: 'Sable Veil',
          starClass: 'M0',
          ringClass: 'bishop',
          xNorm: 0.24,
          yNorm: 0.67,
          distanceLy: 31.8,
          gateLinked: false,
          discovered: true,
          address: 'R-SAB-4',
        },
      ],
    },
    transit: {
      active: true,
      openDialog: false,
      reducedMotion: false,
      currentStationId: 'st-sunwall',
      currentStationName: 'Sunwall Hub',
      statusMessage: 'Sub-floor express capsule ready',
      stations: [
        {
          id: 'st-sunwall',
          name: 'Sunwall Hub',
          kind: 'surface-hub',
          lineIds: [1],
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 0,
          direction: 'spinward',
          segmentState: 'intact',
          estimatedRideS: 0,
          brokenHops: 0,
        },
        {
          id: 'st-vault',
          name: 'Deep Undercroft',
          kind: 'buried-undercroft',
          lineIds: [1],
          unlocked: true,
          accessibleFromSurface: false,
          distanceKm: 48.6,
          direction: 'spinward',
          segmentState: 'intact',
          estimatedRideS: 18,
          brokenHops: 0,
        },
        {
          id: 'st-rim',
          name: 'North Rim Terminal',
          kind: 'rim-terminal',
          lineIds: [2],
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 192.4,
          direction: 'antispin',
          segmentState: 'degraded',
          estimatedRideS: 44,
          brokenHops: 1,
        },
      ],
      routePreview: {
        fromId: 'st-sunwall',
        toId: 'st-vault',
        direction: 'spinward',
        distanceKm: 48.6,
        compressedRideS: 18,
        brokenHops: 0,
        rimTerminal: false,
        segmentStates: ['intact', 'intact'],
      },
      ride: null,
    },
    scriptDecoder: {
      active: true,
      openDialog: false,
      ringLabel: 'Amber Reach',
      styleFamily: 'lattice',
      ageBillionsY: 1.42,
      glyphs: [
        {
          concept: 'water',
          decoded: true,
          sightings: 4,
          strokes: [
            { kind: 'line', x1: -0.6, y1: -0.2, x2: 0.6, y2: -0.2 },
            { kind: 'arc', cx: 0, cy: 0.25, r: 0.45, startRad: 0.2, endRad: 2.9 },
          ],
        },
        {
          concept: 'gate',
          decoded: false,
          sightings: 1,
          strokes: [
            { kind: 'line', x1: -0.5, y1: 0.6, x2: -0.5, y2: -0.4 },
            { kind: 'line', x1: 0.5, y1: 0.6, x2: 0.5, y2: -0.4 },
            { kind: 'dot', cx: 0, cy: -0.65, r: 0.14 },
          ],
        },
      ],
      inscriptions: [
        {
          siteId: 'stele-alpha',
          bearing: 'spinward',
          distanceKm: 3.4,
          targetKind: 'Pump Vault',
          tokens: [
            { concept: 'water', decoded: true, label: 'Water' },
            { concept: 'gate', decoded: false, label: '???' },
          ],
          text: 'Water conduit feeds the lower gate.',
        },
      ],
      events: [
        {
          id: 'ev-1',
          yearsAgoB: 1.42,
          headline: 'Floor plate sea stabilisation',
          concept: 'water',
        },
      ],
    },
    survival: {
      active: true,
      visible: true,
      hydration: 68,
      nutrition: 74,
      warmth: 61,
      air: 96,
      health: 92,
      ambientTempC: 11.4,
      airDensity: 0.98,
      wetness: 0.12,
      sheltered: false,
      pressurized: false,
      alert: 'nominal',
      hazards: {
        dehydrated: false,
        hungry: false,
        chilled: false,
        hypoxia: false,
        overheated: false,
        fallImpact: false,
        sheltered: false,
        incapacitated: false,
      },
      needsRespawn: false,
      lastFallSpeedMps: 0,
      lastFallDamage: 0,
      respawnCount: 0,
    },
    inventory: {
      active: true,
      visible: true,
      openDialog: false,
      maxSlots: 16,
      usedSlots: 3,
      weightKg: 8.6,
      maxWeightKg: 24,
      overloaded: false,
      sheltered: true,
      harvestedCount: 5,
      craftedCount: 2,
      salvagedCount: 3,
      dropOnDeathPolicy: 'drop-shelter',
      statusMessage: 'Shelter craft table within reach',
      slots: [
        {
          itemId: 'builder-alloy',
          label: 'Builder Alloy',
          kind: 'salvage',
          count: 2,
          maxStack: 16,
          unitWeightKg: 1.5,
          totalWeightKg: 3.0,
        },
        {
          itemId: 'flora-nectar',
          label: 'Amber Nectar',
          kind: 'flora',
          count: 3,
          maxStack: 10,
          unitWeightKg: 0.4,
          totalWeightKg: 1.2,
        },
      ],
      recipes: [
        {
          id: 'shelter-beacon',
          label: 'Shelter Beacon',
          station: 'shelter',
          inputs: [{ itemId: 'builder-alloy', count: 1 }],
          outputItemId: 'shelter-beacon',
          outputLabel: 'Shelter Beacon',
          outputCount: 1,
          craftable: true,
        },
      ],
    },
    gear: {
      active: true,
      visible: false,
      activeLens: 'script-decoder',
      unlockedLensIds: ['standard', 'script-decoder'],
      equippedSuit: 'climbing-rig',
      unlockedSuitTiers: ['none', 'climbing-rig'],
      pressurized: false,
      climbGripFactor: 1.35,
      warmthProtection: 0.35,
      surveyRangeFactor: 1.5,
      scriptDecodeRangeM: 180,
      thermalRevealRangeM: 0,
      activeBeaconId: 'beacon-overlook',
      beacons: [
        {
          id: 'beacon-overlook',
          label: 'Overlook Shelter',
          ringKey: 'R1',
          radiusM: 28,
          deployedAtTimeS: 120,
        },
      ],
      repairedTransitCount: 1,
      repairedLightMask: 0b0001,
      repairedLightCount: 1,
    },
    building: {
      active: true,
      visible: true,
      selectedPart: 'stone-wall',
      yawDeg: 90,
      snapEnabled: true,
      count: 14,
      maxParts: BUILDING_MAX_PARTS,
      validPlacement: true,
      placementReason: 'Aligned to 2.0 m grid',
      enclosedShelter: { sheltered: true, wallCount: 8, roofCount: 6, radiusM: 12 },
      unlockedKinds: ['timber-beam', 'stone-wall', 'roof-slate', 'alloy-strut', 'shelter-beacon'],
      statusMessage: 'Shelter enclosure sealed',
    },
    a11ySettings: {
      active: true,
      openDialog: false,
      preferences: { ...DEFAULT_A11Y_PREFERENCES },
    },
    faunaGuide: {
      active: true,
      openDialog: false,
      ringLabel: 'Amber Reach',
      strangeness: 0.38,
      sunPhaseLabel: 'Spinward Dawn',
      quietObserve: false,
      selectedSpeciesId: 1,
      statusMessage: 'Quiet Observe reduces scatter radius near shy herds.',
      species: [
        {
          id: 1,
          name: 'Spire Strider',
          lineageLabel: 'Clade II',
          bodyPlan: 'grazer',
          diet: 'herbivore',
          activityCycle: 'diurnal',
          behavior: 'flee',
          herdCount: 3,
          creatureCount: 14,
          scattered: true,
          discovered: true,
          cruiseSpeedMps: 4.8,
          habitatHint: 'Steppe Meadow',
        },
        {
          id: 2,
          name: 'Thermal Kite',
          lineageLabel: 'Clade V',
          bodyPlan: 'glider',
          diet: 'omnivore',
          activityCycle: 'crepuscular',
          behavior: 'glide',
          herdCount: 2,
          creatureCount: 7,
          scattered: false,
          discovered: true,
          cruiseSpeedMps: 9.4,
          habitatHint: 'Sunwall Ridge',
        },
        {
          id: 3,
          name: 'Silt Lantern',
          lineageLabel: 'Clade VIII',
          bodyPlan: 'shoaler',
          diet: 'decomposer',
          activityCycle: 'nocturnal',
          behavior: 'swim',
          herdCount: 1,
          creatureCount: 9,
          scattered: false,
          discovered: false,
          cruiseSpeedMps: 2.2,
          habitatHint: 'Basalt Sea Shelf',
        },
      ],
    },
    weatherHud: { ...WEATHER_SHOWCASE_SCENARIOS[0] },
    cavesHud: { ...CAVE_SHOWCASE_SCENARIOS[0] },
  };
}

const LENS_STATS: Record<
  SurveyLensId,
  { surveyRangeFactor: number; scriptDecodeRangeM: number; thermalRevealRangeM: number }
> = {
  standard: { surveyRangeFactor: 1.0, scriptDecodeRangeM: 0, thermalRevealRangeM: 0 },
  'long-range': { surveyRangeFactor: 2.25, scriptDecodeRangeM: 25, thermalRevealRangeM: 0 },
  'script-decoder': { surveyRangeFactor: 1.5, scriptDecodeRangeM: 180, thermalRevealRangeM: 0 },
  'thermal-scanner': { surveyRangeFactor: 1.75, scriptDecodeRangeM: 0, thermalRevealRangeM: 1200 },
};

const SUIT_STATS: Record<
  SuitGearTier,
  { pressurized: boolean; warmthProtection: number; climbGripFactor: number }
> = {
  none: { pressurized: false, warmthProtection: 0, climbGripFactor: 1.0 },
  'climbing-rig': { pressurized: false, warmthProtection: 0.35, climbGripFactor: 1.35 },
  'pressurized-rim-suit': { pressurized: true, warmthProtection: 0.65, climbGripFactor: 1.5 },
};

let activeController: {
  selectTab: (id: ShowcaseTabId, opts?: { readonly openDialog?: boolean }) => void;
} | null = null;

export function selectShowcaseTab(
  id: ShowcaseTabId,
  opts: { readonly openDialog?: boolean } = {},
): void {
  activeController?.selectTab(id, opts);
}

/** Broadcasts the 12 M3–M6 showcase panel states onto `doc` cleanly (shared with `all-panels.ts`). */
export function emitShowcaseStates(
  doc: Document,
  states: ShowcaseStates,
  activeTab: ShowcaseTabId | null,
  openDialog: boolean,
): void {
  const dispatch = (type: string, detail: unknown): void => {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  };
  dispatch(FLAG_HUB_EVENT, {
    ...states.flagHub,
    active: activeTab === 'flag-hub',
    visible: activeTab === 'flag-hub' && openDialog,
  });
  dispatch(UNIVERSE_CHART_EVENT, {
    ...states.universeChart,
    active: activeTab === 'universe-chart',
    openDialog: activeTab === 'universe-chart' && openDialog,
  });
  dispatch(TRANSIT_RIDE_EVENT, {
    ...states.transit,
    active: activeTab === 'transit',
    openDialog: activeTab === 'transit' && openDialog,
  });
  dispatch(SCRIPT_DECODER_EVENT, {
    ...states.scriptDecoder,
    active: activeTab === 'script-decoder',
    openDialog: activeTab === 'script-decoder' && openDialog,
  });
  dispatch(SURVIVAL_HUD_EVENT, {
    ...states.survival,
    active: activeTab === 'survival',
    visible: activeTab === 'survival',
  });
  dispatch(INVENTORY_HUD_EVENT, {
    ...states.inventory,
    active: activeTab === 'inventory',
    visible: activeTab === 'inventory',
    openDialog: activeTab === 'inventory' && openDialog,
  });
  dispatch(GEAR_HUD_EVENT, {
    ...states.gear,
    active: activeTab === 'gear',
    visible: activeTab === 'gear' && openDialog,
  });
  dispatch(BUILDING_HUD_EVENT, {
    ...states.building,
    active: activeTab === 'building',
    visible: activeTab === 'building',
  });
  dispatch(A11Y_SETTINGS_EVENT, {
    ...states.a11ySettings,
    active: activeTab === 'a11y-settings',
    openDialog: activeTab === 'a11y-settings' && openDialog,
  });
  dispatch(FAUNA_GUIDE_EVENT, {
    ...states.faunaGuide,
    active: activeTab === 'fauna-guide',
    openDialog: activeTab === 'fauna-guide' && openDialog,
  });
  dispatch(WEATHER_PRECIP_HUD_EVENT, {
    ...states.weatherHud,
    active: activeTab === 'weather-hud',
    visible: activeTab === 'weather-hud',
  });
  dispatch(CAVES_HUD_EVENT, {
    ...states.cavesHud,
    active: activeTab === 'caves-hud',
    visible: activeTab === 'caves-hud',
  });
}

/** Mounts the interactive 12-tab M3–M6 showcase workbench into the provided `Document`. */
export function mountM3M6Showcase(doc: Document = document): void {
  const uiRootNode = doc.getElementById('ui');
  const tabsNode = doc.getElementById('m3-m6-tabs');
  const statusNode = doc.getElementById('m3-m6-status');
  const openModalBtn = doc.getElementById('wb-open-modal') as HTMLButtonElement | null;
  const skyToggleBtn = doc.getElementById('wb-sky-toggle') as HTMLButtonElement | null;
  const gameBackdropNode = doc.getElementById('game');
  if (
    !uiRootNode ||
    !tabsNode ||
    !statusNode ||
    !openModalBtn ||
    !skyToggleBtn ||
    !gameBackdropNode
  ) {
    return;
  }
  const uiRoot: HTMLElement = uiRootNode;
  const tabsContainer: HTMLElement = tabsNode;
  const statusEl: HTMLElement = statusNode;
  const gameBackdrop: HTMLElement = gameBackdropNode;

  const api = fakeApi({ dev: true });
  let ui: ReturnType<typeof mountUi>;
  try {
    ui = mountUi(uiRoot, api);
  } catch (err: unknown) {
    statusEl.textContent = `Failed to mount UI: ${String(err)}`;
    return;
  }

  const states = createInitialShowcaseStates();
  let activeTab: ShowcaseTabId = 'flag-hub';
  let modalPreferred = false;
  let lastActionSummary = 'Ready';
  let weatherScenarioIdx = 0;
  let caveScenarioIdx = 0;

  function closeOpenDialogs(): void {
    for (const dialog of doc.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
      try {
        dialog.close?.();
      } catch {
        // Synthetic DOM implementations without HTMLDialogElement.close().
      }
    }
  }

  function updateStatus(text: string): void {
    lastActionSummary = text;
    const label = SHOWCASE_TABS.find((t) => t.id === activeTab)?.label ?? activeTab;
    statusEl.textContent = `${label} · ${lastActionSummary}`;
  }

  function broadcastTabState(openDialog: boolean): void {
    closeOpenDialogs();
    emitShowcaseStates(doc, states, activeTab, openDialog);
  }

  function renderTabBar(): void {
    for (const btn of tabsContainer.querySelectorAll<HTMLButtonElement>('[data-wb-tab]')) {
      const selected = btn.dataset.wbTab === activeTab;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
  }

  function selectTab(id: ShowcaseTabId, opts: { readonly openDialog?: boolean } = {}): void {
    activeTab = id;
    if (typeof opts.openDialog === 'boolean') {
      modalPreferred = opts.openDialog;
    }
    renderTabBar();
    broadcastTabState(modalPreferred);
    updateStatus('Active');
  }

  tabsContainer.textContent = '';
  for (const tab of SHOWCASE_TABS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-wb-btn';
    btn.setAttribute('role', 'tab');
    btn.dataset.wbTab = tab.id;
    btn.textContent = tab.label;
    btn.addEventListener('click', () => selectTab(tab.id, { openDialog: false }));
    tabsContainer.appendChild(btn);
  }

  openModalBtn.addEventListener('click', () => {
    modalPreferred = true;
    broadcastTabState(true);
    const tabMeta = SHOWCASE_TABS.find((t) => t.id === activeTab);
    updateStatus(tabMeta?.kind === 'inline' ? 'Inline HUD active' : 'Modal opened');
  });

  skyToggleBtn.addEventListener('click', () => {
    const bright = gameBackdrop.classList.toggle('bright');
    skyToggleBtn.setAttribute('aria-pressed', bright ? 'true' : 'false');
    updateStatus(bright ? 'Bright sky backdrop' : 'Standard backdrop');
  });

  doc.addEventListener(FLAG_HUB_APPLY_EVENT, (ev) => {
    const detail = (ev as CustomEvent<FlagHubApplyDetail>).detail;
    if (!detail) return;
    states.flagHub = {
      ...states.flagHub,
      activeFlags: [...detail.flags],
      urlPreview: `/r/amber-reach?flags=${detail.flags.join(',')}`,
    };
    updateStatus(`Flags updated (${detail.flags.length})`);
  });

  doc.addEventListener(UNIVERSE_CHART_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<UniverseChartActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'select-system') {
      const match = states.universeChart.systems.find((s) => s.id === detail.systemId);
      if (match) {
        states.universeChart = {
          ...states.universeChart,
          currentSystemId: match.id,
          currentSystemName: match.name,
          statusMessage: `Target locked: ${match.name}`,
        };
        broadcastTabState(modalPreferred);
      }
    } else if (detail.action === 'launch-rim-port' || detail.action === 'return-rim-port') {
      states.universeChart = {
        ...states.universeChart,
        mode: detail.action === 'launch-rim-port' ? 'system-space' : 'on-ring',
      };
      broadcastTabState(modalPreferred);
    }
    updateStatus(`Universe ${detail.action}`);
  });

  doc.addEventListener(TRANSIT_RIDE_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<TransitRideActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'board-route') {
      states.transit = {
        ...states.transit,
        ride: {
          phase: 'tube-cruise',
          fromName: detail.fromId,
          toName: detail.toId,
          direction: detail.direction,
          progress: 0.45,
          remainingS: 10,
          totalDurationS: 18,
          speedKms: 2.7,
          effectiveG: 1.0,
          rimWeightless: false,
          shadowBandCount: 16,
          shadowFlickerPhase: 0.5,
          shadowFlickerHz: 1.4,
        },
      };
      broadcastTabState(modalPreferred);
    } else if (detail.action === 'abort-ride') {
      states.transit = { ...states.transit, ride: null };
      broadcastTabState(modalPreferred);
    }
    updateStatus(`Transit ${detail.action}`);
  });

  doc.addEventListener(SCRIPT_DECODER_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<ScriptDecoderActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'study-inscription') {
      states.scriptDecoder = {
        ...states.scriptDecoder,
        glyphs: states.scriptDecoder.glyphs?.map((g) => ({ ...g, decoded: true })),
      };
      broadcastTabState(modalPreferred);
    }
    updateStatus(`Script ${detail.action}`);
  });

  doc.addEventListener(SURVIVAL_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<SurvivalActionDetail>).detail;
    if (!detail) return;
    states.survival = {
      ...states.survival,
      hydration: detail.action === 'drink' ? 100 : states.survival.hydration,
      nutrition: detail.action === 'eat' ? 100 : states.survival.nutrition,
      warmth: detail.action === 'rest-warm' ? 100 : states.survival.warmth,
    };
    broadcastTabState(modalPreferred);
    updateStatus(`Survival ${detail.action}`);
  });

  doc.addEventListener(INVENTORY_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<InventoryActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'craft') {
      states.inventory = {
        ...states.inventory,
        craftedCount: states.inventory.craftedCount + 1,
      };
      broadcastTabState(modalPreferred);
    }
    updateStatus(`Inventory ${detail.action}`);
  });

  doc.addEventListener(BUILDING_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<BuildingActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'select-part') {
      states.building = { ...states.building, selectedPart: detail.partKind };
    } else if (detail.action === 'rotate-step') {
      states.building = {
        ...states.building,
        yawDeg: (states.building.yawDeg + detail.deltaDeg + 360) % 360,
      };
    } else if (detail.action === 'toggle-snap') {
      states.building = { ...states.building, snapEnabled: detail.snapEnabled };
    } else if (detail.action === 'place-part') {
      states.building = { ...states.building, count: states.building.count + 1 };
    } else if (detail.action === 'remove-nearest') {
      states.building = { ...states.building, count: Math.max(0, states.building.count - 1) };
    }
    broadcastTabState(modalPreferred);
    updateStatus(`Building ${detail.action}`);
  });

  doc.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, (ev) => {
    const prefs = (ev as CustomEvent<A11yPreferences>).detail;
    if (!prefs) return;
    states.a11ySettings = { ...states.a11ySettings, preferences: prefs };
    updateStatus(`A11y scale ${Math.round(prefs.uiScale * 100)}%`);
  });

  doc.addEventListener(GEAR_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<GearActionDetail>).detail;
    if (!detail) return;
    if ((detail.action === 'unlock-lens' || detail.action === 'select-lens') && detail.lensId) {
      const unlocked = states.gear.unlockedLensIds.includes(detail.lensId)
        ? states.gear.unlockedLensIds
        : [...states.gear.unlockedLensIds, detail.lensId];
      states.gear = {
        ...states.gear,
        unlockedLensIds: unlocked,
        activeLens: detail.lensId,
        ...LENS_STATS[detail.lensId],
      };
    } else if (
      (detail.action === 'unlock-suit' || detail.action === 'equip-suit') &&
      detail.suitTier
    ) {
      const unlocked = states.gear.unlockedSuitTiers.includes(detail.suitTier)
        ? states.gear.unlockedSuitTiers
        : [...states.gear.unlockedSuitTiers, detail.suitTier];
      states.gear = {
        ...states.gear,
        unlockedSuitTiers: unlocked,
        equippedSuit: detail.suitTier,
        ...SUIT_STATS[detail.suitTier],
      };
    } else if (
      detail.action === 'deploy-beacon' &&
      states.gear.beacons.length < MAX_DEPLOYED_BEACONS
    ) {
      const idx = states.gear.beacons.length + 1;
      const id = `beacon-${idx}`;
      states.gear = {
        ...states.gear,
        activeBeaconId: id,
        beacons: [
          ...states.gear.beacons,
          {
            id,
            label: detail.label ?? `Field Beacon #${idx}`,
            ringKey: 'R1',
            radiusM: 28,
            deployedAtTimeS: 120 + idx * 15,
          },
        ],
      };
    } else if (detail.action === 'activate-beacon' && detail.beaconId) {
      states.gear = { ...states.gear, activeBeaconId: detail.beaconId };
    } else if (
      detail.action === 'repair-light-relay' &&
      typeof detail.lightRelayIndex === 'number' &&
      detail.lightRelayIndex >= 0 &&
      detail.lightRelayIndex < 32
    ) {
      const bit = 1 << detail.lightRelayIndex;
      if ((states.gear.repairedLightMask & bit) === 0) {
        const nextMask = states.gear.repairedLightMask | bit;
        states.gear = {
          ...states.gear,
          repairedLightMask: nextMask,
          repairedLightCount: states.gear.repairedLightCount + 1,
        };
      }
    }
    broadcastTabState(modalPreferred);
    updateStatus(`Gear ${detail.action}`);
  });

  doc.addEventListener(FAUNA_GUIDE_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<FaunaGuideActionDetail>).detail;
    if (!detail) return;
    const dialogWasOpen = Boolean(doc.querySelector('dialog.aw-fguide-dialog[open]'));
    if (dialogWasOpen) modalPreferred = true;

    const currentSpecies = states.faunaGuide.species ?? [];
    if (detail.action === 'select-species') {
      const match = currentSpecies.find((s) => s.id === detail.speciesId);
      states.faunaGuide = {
        ...states.faunaGuide,
        selectedSpeciesId: detail.speciesId,
        statusMessage: match
          ? `Inspecting ${match.name} (${match.lineageLabel}).`
          : states.faunaGuide.statusMessage,
      };
    } else if (detail.action === 'track-herd') {
      const match = currentSpecies.find((s) => s.id === detail.speciesId);
      states.faunaGuide = {
        ...states.faunaGuide,
        selectedSpeciesId: detail.speciesId,
        statusMessage: match
          ? `Tracking ${match.name} (${match.herdCount} herds in ${match.habitatHint}).`
          : 'Tracking selected herd.',
      };
    } else if (detail.action === 'quiet-observe') {
      states.faunaGuide = {
        ...states.faunaGuide,
        quietObserve: detail.enabled,
        species: currentSpecies.map((s) =>
          detail.enabled
            ? { ...s, scattered: false, behavior: s.behavior === 'flee' ? 'graze' : s.behavior }
            : s,
        ),
        statusMessage: detail.enabled
          ? 'Quiet Observe active: local herds settling down.'
          : 'Quiet Observe paused: fast approaches may startle shy grazers.',
      };
    }
    broadcastTabState(modalPreferred);
    updateStatus(`Fauna ${detail.action}`);
  });

  doc.addEventListener(WEATHER_PRECIP_HUD_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<WeatherHudActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'scan-front') {
      weatherScenarioIdx = (weatherScenarioIdx + 1) % WEATHER_SHOWCASE_SCENARIOS.length;
      const next = WEATHER_SHOWCASE_SCENARIOS[weatherScenarioIdx] ?? WEATHER_SHOWCASE_SCENARIOS[0];
      states.weatherHud = {
        ...next,
        alertsMuted: states.weatherHud.alertsMuted,
      };
    } else if (detail.action === 'toggle-mute') {
      states.weatherHud = {
        ...states.weatherHud,
        alertsMuted: detail.muted,
      };
    }
    broadcastTabState(modalPreferred);
    updateStatus(`Weather ${detail.action}`);
  });

  doc.addEventListener(CAVES_HUD_ACTION_EVENT, (ev) => {
    const detail = (ev as CustomEvent<CavesHudActionDetail>).detail;
    if (!detail) return;
    if (detail.action === 'ping-shaft') {
      caveScenarioIdx = (caveScenarioIdx + 1) % CAVE_SHOWCASE_SCENARIOS.length;
      const next = CAVE_SHOWCASE_SCENARIOS[caveScenarioIdx] ?? CAVE_SHOWCASE_SCENARIOS[0];
      states.cavesHud = {
        ...next,
        headlampOn: detail.headlampOn,
      };
    } else if (detail.action === 'toggle-headlamp') {
      states.cavesHud = {
        ...states.cavesHud,
        headlampOn: detail.headlampOn,
      };
    }
    broadcastTabState(modalPreferred);
    updateStatus(`Caves ${detail.action}`);
  });

  activeController = { selectTab };

  const win = doc.defaultView as
    | (Window & {
        __awUiWorkbenchM3M6?: {
          tabs: readonly ShowcaseTabMeta[];
          selectTab: typeof selectShowcaseTab;
          getActiveTab: () => ShowcaseTabId;
          getLastStatus: () => string;
        };
      })
    | null;
  if (win) {
    win.__awUiWorkbenchM3M6 = {
      tabs: SHOWCASE_TABS,
      selectTab: selectShowcaseTab,
      getActiveTab: () => activeTab,
      getLastStatus: () => lastActionSummary,
    };
    win.addEventListener(
      'pagehide',
      () => {
        closeOpenDialogs();
        ui.destroy();
      },
      { once: true },
    );
    win.addEventListener('pageshow', (ev) => {
      if (ev.persisted) win.location.reload();
    });
  }

  selectTab('flag-hub', { openDialog: false });
}

if (typeof document !== 'undefined' && document.getElementById('m3-m6-tabs') !== null) {
  mountM3M6Showcase(document);
}
