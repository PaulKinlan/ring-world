// Interactive M3–M6 showcase workbench (`packages/ui/workbench/m3-m6.html`).
// Switches across Flag Hub, Universe Chart, Transit, Script Decoder, Survival, Inventory, Gear,
// Building, and A11y Settings panels against real `mountUi` and responds to live events.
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
  DEFAULT_A11Y_PREFERENCES,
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
  | 'a11y-settings';

export interface ShowcaseTabMeta {
  readonly id: ShowcaseTabId;
  readonly label: string;
}

export const SHOWCASE_TABS: readonly ShowcaseTabMeta[] = [
  { id: 'flag-hub', label: 'Flag Hub' },
  { id: 'universe-chart', label: 'Universe Chart' },
  { id: 'transit', label: 'Transit' },
  { id: 'script-decoder', label: 'Script Decoder' },
  { id: 'survival', label: 'Survival' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'gear', label: 'Gear' },
  { id: 'building', label: 'Building' },
  { id: 'a11y-settings', label: 'A11y Settings' },
];

function emit(type: string, detail: unknown): void {
  document.dispatchEvent(new CustomEvent(type, { detail }));
}

function closeOpenDialogs(): void {
  for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
    dialog.close?.();
  }
}

const uiRoot = document.getElementById('ui') as HTMLElement;
const tabsContainer = document.getElementById('m3-m6-tabs') as HTMLElement;
const statusEl = document.getElementById('m3-m6-status') as HTMLElement;
const openModalBtn = document.getElementById('wb-open-modal') as HTMLButtonElement;
const skyToggleBtn = document.getElementById('wb-sky-toggle') as HTMLButtonElement;
const gameBackdrop = document.getElementById('game') as HTMLElement;

const api = fakeApi({ dev: true });
mountUi(uiRoot, api);

let activeTab: ShowcaseTabId = 'flag-hub';
let modalPreferred = false;
let lastActionSummary = 'Ready';

let flagState: FlagHubDetail = {
  active: true,
  visible: false,
  activeFlags: ['flag-hub', 'fauna', 'weather', 'building', 'system-space'],
  urlPreview: '/r/amber-reach?flags=flag-hub,fauna,weather,building,system-space',
};

let universeState: UniverseChartPanelDetail = {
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
};

let transitState: TransitRidePanelDetail = {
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
};

let scriptState: ScriptDecoderPanelDetail = {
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
    { id: 'ev-1', yearsAgoB: 1.42, headline: 'Floor plate sea stabilisation', concept: 'water' },
  ],
};

let survivalState: SurvivalHudDetail = {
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
};

let inventoryState: InventoryHudDetail = {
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
};

let gearState: GearHudDetail = {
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
};

let buildingState: BuildingHudDetail = {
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
};

let a11yState: A11ySettingsPanelDetail = {
  active: true,
  openDialog: false,
  preferences: { ...DEFAULT_A11Y_PREFERENCES },
};

function updateStatus(text: string): void {
  lastActionSummary = text;
  const label = SHOWCASE_TABS.find((t) => t.id === activeTab)?.label ?? activeTab;
  statusEl.textContent = `${label} · ${lastActionSummary}`;
}

function broadcastTabState(openDialog: boolean): void {
  closeOpenDialogs();
  emit(FLAG_HUB_EVENT, {
    ...flagState,
    active: activeTab === 'flag-hub',
    visible: activeTab === 'flag-hub' && openDialog,
  });
  emit(UNIVERSE_CHART_EVENT, {
    ...universeState,
    active: activeTab === 'universe-chart',
    openDialog: activeTab === 'universe-chart' && openDialog,
  });
  emit(TRANSIT_RIDE_EVENT, {
    ...transitState,
    active: activeTab === 'transit',
    openDialog: activeTab === 'transit' && openDialog,
  });
  emit(SCRIPT_DECODER_EVENT, {
    ...scriptState,
    active: activeTab === 'script-decoder',
    openDialog: activeTab === 'script-decoder' && openDialog,
  });
  emit(SURVIVAL_HUD_EVENT, {
    ...survivalState,
    active: activeTab === 'survival',
    visible: activeTab === 'survival',
  });
  emit(INVENTORY_HUD_EVENT, {
    ...inventoryState,
    active: activeTab === 'inventory',
    visible: activeTab === 'inventory',
    openDialog: activeTab === 'inventory' && openDialog,
  });
  emit(GEAR_HUD_EVENT, {
    ...gearState,
    active: activeTab === 'gear',
    visible: activeTab === 'gear' && openDialog,
  });
  emit(BUILDING_HUD_EVENT, {
    ...buildingState,
    active: activeTab === 'building',
    visible: activeTab === 'building',
  });
  emit(A11Y_SETTINGS_EVENT, {
    ...a11yState,
    active: activeTab === 'a11y-settings',
    openDialog: activeTab === 'a11y-settings' && openDialog,
  });
}

function renderTabBar(): void {
  for (const btn of tabsContainer.querySelectorAll<HTMLButtonElement>('[data-wb-tab]')) {
    const selected = btn.dataset.wbTab === activeTab;
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
  }
}

export function selectShowcaseTab(
  id: ShowcaseTabId,
  opts: { readonly openDialog?: boolean } = {},
): void {
  activeTab = id;
  if (typeof opts.openDialog === 'boolean') {
    modalPreferred = opts.openDialog;
  }
  renderTabBar();
  broadcastTabState(modalPreferred);
  updateStatus('Active');
}

for (const tab of SHOWCASE_TABS) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'aw-wb-btn';
  btn.setAttribute('role', 'tab');
  btn.dataset.wbTab = tab.id;
  btn.textContent = tab.label;
  btn.addEventListener('click', () => selectShowcaseTab(tab.id, { openDialog: false }));
  tabsContainer.appendChild(btn);
}

openModalBtn.addEventListener('click', () => {
  modalPreferred = true;
  broadcastTabState(true);
  updateStatus('Modal opened');
});

skyToggleBtn.addEventListener('click', () => {
  const bright = gameBackdrop.classList.toggle('bright');
  skyToggleBtn.setAttribute('aria-pressed', bright ? 'true' : 'false');
  updateStatus(bright ? 'Bright sky backdrop' : 'Standard backdrop');
});

// Interactive event loop listeners for every showcase panel
document.addEventListener(FLAG_HUB_APPLY_EVENT, (ev) => {
  const detail = (ev as CustomEvent<FlagHubApplyDetail>).detail;
  if (!detail) return;
  flagState = {
    ...flagState,
    activeFlags: [...detail.flags],
    urlPreview: `/r/amber-reach?flags=${detail.flags.join(',')}`,
  };
  updateStatus(`Flags updated (${detail.flags.length})`);
});

document.addEventListener(UNIVERSE_CHART_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<UniverseChartActionDetail>).detail;
  if (!detail) return;
  if (detail.action === 'select-system') {
    const match = universeState.systems.find((s) => s.id === detail.systemId);
    if (match) {
      universeState = {
        ...universeState,
        currentSystemId: match.id,
        currentSystemName: match.name,
        statusMessage: `Target locked: ${match.name}`,
      };
      broadcastTabState(modalPreferred);
    }
  } else if (detail.action === 'launch-rim-port' || detail.action === 'return-rim-port') {
    universeState = {
      ...universeState,
      mode: detail.action === 'launch-rim-port' ? 'system-space' : 'on-ring',
    };
    broadcastTabState(modalPreferred);
  }
  updateStatus(`Universe ${detail.action}`);
});

document.addEventListener(TRANSIT_RIDE_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<TransitRideActionDetail>).detail;
  if (!detail) return;
  if (detail.action === 'board-route') {
    transitState = {
      ...transitState,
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
    transitState = { ...transitState, ride: null };
    broadcastTabState(modalPreferred);
  }
  updateStatus(`Transit ${detail.action}`);
});

document.addEventListener(SCRIPT_DECODER_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<ScriptDecoderActionDetail>).detail;
  if (!detail) return;
  if (detail.action === 'study-inscription') {
    scriptState = {
      ...scriptState,
      glyphs: scriptState.glyphs?.map((g) => ({ ...g, decoded: true })),
    };
    broadcastTabState(modalPreferred);
  }
  updateStatus(`Script ${detail.action}`);
});

document.addEventListener(SURVIVAL_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<SurvivalActionDetail>).detail;
  if (!detail) return;
  survivalState = {
    ...survivalState,
    hydration: detail.action === 'drink' ? 100 : survivalState.hydration,
    nutrition: detail.action === 'eat' ? 100 : survivalState.nutrition,
    warmth: detail.action === 'rest-warm' ? 100 : survivalState.warmth,
  };
  broadcastTabState(modalPreferred);
  updateStatus(`Survival ${detail.action}`);
});

document.addEventListener(INVENTORY_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<InventoryActionDetail>).detail;
  if (!detail) return;
  if (detail.action === 'craft') {
    inventoryState = {
      ...inventoryState,
      craftedCount: inventoryState.craftedCount + 1,
    };
    broadcastTabState(modalPreferred);
  }
  updateStatus(`Inventory ${detail.action}`);
});

document.addEventListener(BUILDING_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<BuildingActionDetail>).detail;
  if (!detail) return;
  if (detail.action === 'select-part') {
    buildingState = { ...buildingState, selectedPart: detail.partKind };
  } else if (detail.action === 'rotate-step') {
    buildingState = {
      ...buildingState,
      yawDeg: (buildingState.yawDeg + detail.deltaDeg + 360) % 360,
    };
  } else if (detail.action === 'toggle-snap') {
    buildingState = { ...buildingState, snapEnabled: detail.snapEnabled };
  } else if (detail.action === 'place-part') {
    buildingState = { ...buildingState, count: buildingState.count + 1 };
  } else if (detail.action === 'remove-nearest') {
    buildingState = { ...buildingState, count: Math.max(0, buildingState.count - 1) };
  }
  broadcastTabState(modalPreferred);
  updateStatus(`Building ${detail.action}`);
});

document.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, (ev) => {
  const prefs = (ev as CustomEvent<A11yPreferences>).detail;
  if (!prefs) return;
  a11yState = { ...a11yState, preferences: prefs };
  updateStatus(`A11y scale ${Math.round(prefs.uiScale * 100)}%`);
});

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

document.addEventListener(GEAR_ACTION_EVENT, (ev) => {
  const detail = (ev as CustomEvent<GearActionDetail>).detail;
  if (!detail) return;
  if ((detail.action === 'unlock-lens' || detail.action === 'select-lens') && detail.lensId) {
    const unlocked = gearState.unlockedLensIds.includes(detail.lensId)
      ? gearState.unlockedLensIds
      : [...gearState.unlockedLensIds, detail.lensId];
    gearState = {
      ...gearState,
      unlockedLensIds: unlocked,
      activeLens: detail.lensId,
      ...LENS_STATS[detail.lensId],
    };
  } else if (
    (detail.action === 'unlock-suit' || detail.action === 'equip-suit') &&
    detail.suitTier
  ) {
    const unlocked = gearState.unlockedSuitTiers.includes(detail.suitTier)
      ? gearState.unlockedSuitTiers
      : [...gearState.unlockedSuitTiers, detail.suitTier];
    gearState = {
      ...gearState,
      unlockedSuitTiers: unlocked,
      equippedSuit: detail.suitTier,
      ...SUIT_STATS[detail.suitTier],
    };
  } else if (detail.action === 'deploy-beacon' && gearState.beacons.length < MAX_DEPLOYED_BEACONS) {
    const idx = gearState.beacons.length + 1;
    const id = `beacon-${idx}`;
    gearState = {
      ...gearState,
      activeBeaconId: id,
      beacons: [
        ...gearState.beacons,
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
    gearState = { ...gearState, activeBeaconId: detail.beaconId };
  } else if (
    detail.action === 'repair-light-relay' &&
    typeof detail.lightRelayIndex === 'number' &&
    detail.lightRelayIndex >= 0 &&
    detail.lightRelayIndex < 32
  ) {
    const bit = 1 << detail.lightRelayIndex;
    if ((gearState.repairedLightMask & bit) === 0) {
      const nextMask = gearState.repairedLightMask | bit;
      gearState = {
        ...gearState,
        repairedLightMask: nextMask,
        repairedLightCount: gearState.repairedLightCount + 1,
      };
    }
  }
  broadcastTabState(modalPreferred);
  updateStatus(`Gear ${detail.action}`);
});

declare global {
  interface Window {
    __awUiWorkbenchM3M6?: {
      tabs: readonly ShowcaseTabMeta[];
      selectTab: typeof selectShowcaseTab;
      getActiveTab: () => ShowcaseTabId;
      getLastStatus: () => string;
    };
  }
}

window.__awUiWorkbenchM3M6 = {
  tabs: SHOWCASE_TABS,
  selectTab: selectShowcaseTab,
  getActiveTab: () => activeTab,
  getLastStatus: () => lastActionSummary,
};

selectShowcaseTab('flag-hub', { openDialog: false });
