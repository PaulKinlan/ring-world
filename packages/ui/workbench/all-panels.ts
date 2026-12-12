// Comprehensive UI workbench covering 100% of `@arcward/ui` panels (39/39):
// 16 M1/Core panels via `mountUi` + telemetry, 12 M3–M6 showcase tabs reused from `m3-m6.ts`,
// and all 11 extended M2–M6 HUD/modal panels wired through their real event contracts.
import {
  type CraftTier,
  gpuPassMetric,
  memMetric,
  type ObsRecord,
  renderPhaseMetric,
  tickMetric,
  tilesMetric,
  type ViewState,
} from '@arcward/core';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  type ChordDriveHudDetail,
  CORIOLIS_HOPS_EVENT,
  type CoriolisHopsHudDetail,
  discoverPanels,
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_EVENT,
  type EchoStonesPanelDetail,
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  type FieldJournalPanelDetail,
  FLIGHT_OVERDRIVE_EVENT,
  type FlightOverdriveHudDetail,
  HYDRO_SKIMMER_EVENT,
  type HydroSkimmerHudDetail,
  mountUi,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  type PhysicalArtifactsPanelDetail,
  RIM_ASCENDER_EVENT,
  RING_THERMALS_EVENT,
  type RimAscenderHudDetail,
  type RingThermalsHudDetail,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  type SignalCairnsPanelDetail,
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsPanelDetail,
  SURVEY_CALLOUTS_EVENT,
  type SurveyCalloutsDetail,
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_EVENT,
  type ToolDockDetail,
  type UiArtifactItem,
  type UiCraftState,
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_EVENT,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
  type WorldLabDetail,
  type WorldMarkingsPanelDetail,
} from '../src/index.ts';
import { fakeApi, fakeState } from '../src/testing.ts';
import {
  createInitialShowcaseStates,
  emitShowcaseStates,
  SHOWCASE_TABS,
  type ShowcaseTabId,
} from './m3-m6.ts';

/** Canonical M1 / core explore / mobile / telemetry panel IDs mounted by `mountUi`. */
export const M1_PANEL_IDS = [
  'atlas',
  'compass',
  'controls-hint',
  'discovery-toast',
  'errors',
  'help',
  'mobile-menu',
  'mode',
  'options',
  'perf-hud',
  'reticle',
  'ring-picker',
  'share',
  'survey-readout',
  'telemetry-notice',
  'time',
  'touch-controls',
  'waypoints',
] as const;

/** Maps M3–M6 showcase tab IDs to canonical `src/panels/<id>` panel IDs where they differ. */
export const SHOWCASE_TAB_PANEL_IDS: Readonly<Record<ShowcaseTabId, string>> = {
  'a11y-settings': 'a11y-settings',
  building: 'building',
  'caves-hud': 'caves-hud',
  'fauna-guide': 'fauna-guide',
  'flag-hub': 'flag-hub',
  gear: 'gear',
  inventory: 'inventory',
  'script-decoder': 'script-decoder',
  survival: 'survival',
  transit: 'transit-ride',
  'universe-chart': 'universe-chart',
  'weather-hud': 'weather-hud',
};

export type ExtendedPanelId =
  | 'artifacts'
  | 'audio-captions'
  | 'cairns'
  | 'chord-arc'
  | 'coriolis-hops'
  | 'craft'
  | 'echo-stones'
  | 'field-journal'
  | 'flight-overdrive'
  | 'hydro-skimmer'
  | 'presence'
  | 'rim-ascender'
  | 'survey-callouts'
  | 'thermals'
  | 'tool-dock'
  | 'world-lab'
  | 'world-markings';

export interface ExtendedPanelMeta {
  readonly id: ExtendedPanelId;
  readonly label: string;
  readonly kind: 'modal' | 'inline' | 'cue';
  readonly eventName: string;
}

export const EXTENDED_PANELS: readonly ExtendedPanelMeta[] = [
  {
    id: 'artifacts',
    label: 'Artifacts',
    kind: 'modal',
    eventName: PHYSICAL_ARTIFACTS_EVENT,
  },
  {
    id: 'audio-captions',
    label: 'Audio Captions',
    kind: 'cue',
    eventName: AUDIO_SOUNDSCAPE_CUE_EVENT,
  },
  {
    id: 'cairns',
    label: 'Cairns',
    kind: 'modal',
    eventName: SIGNAL_CAIRNS_EVENT,
  },
  {
    id: 'chord-arc',
    label: 'Chord Arc',
    kind: 'inline',
    eventName: CHORD_DRIVE_EVENT,
  },
  {
    id: 'coriolis-hops',
    label: 'Coriolis Hops',
    kind: 'inline',
    eventName: CORIOLIS_HOPS_EVENT,
  },
  {
    id: 'craft',
    label: 'Craft',
    kind: 'inline',
    eventName: 'arcward:workbench-craft',
  },
  {
    id: 'echo-stones',
    label: 'Echo Stones',
    kind: 'modal',
    eventName: ECHO_STONES_EVENT,
  },
  {
    id: 'field-journal',
    label: 'Field Journal',
    kind: 'modal',
    eventName: FIELD_JOURNAL_EVENT,
  },
  {
    id: 'flight-overdrive',
    label: 'Flight Overdrive',
    kind: 'inline',
    eventName: FLIGHT_OVERDRIVE_EVENT,
  },
  {
    id: 'hydro-skimmer',
    label: 'Hydro Skimmer',
    kind: 'inline',
    eventName: HYDRO_SKIMMER_EVENT,
  },
  {
    id: 'presence',
    label: 'Presence',
    kind: 'inline',
    eventName: SKY_ARCH_BEACONS_EVENT,
  },
  {
    id: 'rim-ascender',
    label: 'Rim Ascender',
    kind: 'inline',
    eventName: RIM_ASCENDER_EVENT,
  },
  {
    id: 'survey-callouts',
    label: 'Survey Callouts',
    kind: 'inline',
    eventName: SURVEY_CALLOUTS_EVENT,
  },
  {
    id: 'thermals',
    label: 'Thermals',
    kind: 'inline',
    eventName: RING_THERMALS_EVENT,
  },
  {
    id: 'tool-dock',
    label: 'Tool Dock',
    kind: 'modal',
    eventName: TOOL_DOCK_EVENT,
  },
  {
    id: 'world-lab',
    label: 'World Lab',
    kind: 'modal',
    eventName: WORLD_LAB_EVENT,
  },
  {
    id: 'world-markings',
    label: 'World Markings',
    kind: 'modal',
    eventName: WORLD_MARKINGS_EVENT,
  },
];

export const M3_M6_PANEL_IDS: readonly string[] = SHOWCASE_TABS.map(
  (t) => SHOWCASE_TAB_PANEL_IDS[t.id],
);

/** All 39 canonical `@arcward/ui` panel IDs covered by the complete workbench surface. */
export const WORKBENCH_COVERED_PANEL_IDS: readonly string[] = [
  ...M1_PANEL_IDS,
  ...M3_M6_PANEL_IDS,
  ...EXTENDED_PANELS.map((p) => p.id),
];

export interface ExtendedPanelPayloads {
  readonly artifacts: PhysicalArtifactsPanelDetail;
  readonly audioCaptionCue: AudioCaptionCue;
  readonly cairns: SignalCairnsPanelDetail;
  readonly chordArc: ChordDriveHudDetail;
  readonly coriolisHops: CoriolisHopsHudDetail;
  readonly craft: UiCraftState;
  readonly echoStones: EchoStonesPanelDetail;
  readonly fieldJournal: FieldJournalPanelDetail;
  readonly flightOverdrive: FlightOverdriveHudDetail;
  readonly hydroSkimmer: HydroSkimmerHudDetail;
  readonly presence: SkyArchBeaconsPanelDetail;
  readonly rimAscender: RimAscenderHudDetail;
  readonly surveyCallouts: SurveyCalloutsDetail;
  readonly thermals: RingThermalsHudDetail;
  readonly toolDock: ToolDockDetail;
  readonly worldLab: WorldLabDetail;
  readonly worldMarkings: WorldMarkingsPanelDetail;
}

const SAMPLE_POS = { ts0: 0, s: 1_240, u: -18, h: 12 };

function readSampleView(out: ViewState): boolean {
  out.tick = 120;
  out.timeS = 32;
  out.ts0 = 0;
  out.s = 1_200;
  out.u = 0;
  out.h = 12;
  out.prevTs0 = 0;
  out.prevS = 1_198;
  out.prevU = 0;
  out.prevH = 12;
  out.lookConsumedX = 0;
  out.lookConsumedY = 0;
  out.yaw = 0;
  out.pitch = 0.08;
  out.fovRad = Math.PI / 3;
  out.mode = 0;
  out.tickTimeMs = 1_700_000_000_000;
  return true;
}

/** Deterministic fixture payloads for every extended panel not in `m3-m6.ts`. */
export function createExtendedPanelPayloads(
  opts: {
    readonly nonce?: number;
    readonly openModal?: boolean;
    readonly canvas?: HTMLCanvasElement | null;
  } = {},
): ExtendedPanelPayloads {
  const nonce = opts.nonce ?? 1;
  const openModal = opts.openModal ?? false;
  const basePhrase = {
    direction: 'spinward',
    subject: 'overlook',
    distance: '200m',
    glyph: 'arch',
  } as const;

  const artifacts: readonly UiArtifactItem[] = [
    {
      id: 'art-chime-1',
      kind: 'chime',
      pos: { ts0: 0, s: 1_265, u: 12, h: 14 },
      label: 'Pentatonic · Brass Chime',
      stateLabel: 'Ringing in crosswind',
      distanceM: 68,
      patina: 0.14,
      author: 'explorer-1',
      audible: true,
    },
    {
      id: 'art-bottle-1',
      kind: 'bottle',
      pos: { ts0: 0, s: 1_310, u: -40, h: 4 },
      label: 'Spinward · Overlook · 200 m · [Arch]',
      bottleState: 'drifting',
      traveledM: 1_420,
      originLabel: 'kalo · upstream weir',
      distanceM: 118,
      patina: 0.38,
      author: 'explorer-2',
      waypointActive: true,
    },
  ];

  return {
    artifacts: {
      active: true,
      artifacts,
      counts: { bottle: 1, maxBottle: 6, chime: 1, maxChime: 4 },
      arrivalPreview: { kind: 'chime', label: 'Pentatonic · Brass Chime' },
      openComposerNonce: openModal ? nonce : 0,
      audibleChimeId: 'art-chime-1',
      muted: false,
      readView: readSampleView,
      status: { nonce, kind: 'info', text: '1 chime · 1 drifting bottle nearby' },
    },
    audioCaptionCue: {
      kind: 'chime',
      label: 'Pentatonic · Brass Chime',
      direction: 'right',
      pan: 0.48,
      intensity: 0.85,
      tsMs: 1_700_000_000_000 + nonce,
    },
    cairns: {
      active: true,
      openComposerNonce: openModal ? nonce : 0,
      cairns: [
        {
          id: 'cairn-1',
          kind: 'trail',
          pos: SAMPLE_POS,
          phrase: basePhrase,
          label: 'Spinward · Overlook · 200 m · [Arch]',
          patina: 0.12,
          distanceM: 46,
          permalink: 'https://arcward.test/?ring=brightwater&s=1240',
          author: 'trailblazer',
        },
      ],
      counts: { trail: 1, maxTrail: 8, beacon: 1, maxBeacon: 2 },
      arrivalPreview: { kind: 'trail', label: 'Spinward · Overlook · 200 m · [Arch]' },
      statusMessage: { kind: 'info', text: 'Trail cairn · 46 m ahead', nonce },
    },
    chordArc: {
      active: true,
      visible: true,
      phase: 'coast',
      aboveAirSlab: true,
      altitudeM: 320_000,
      airSlabTopM: 48_000,
      targetSector: 'solis',
      bearingDeg: 42,
      distanceM: 840_000,
      apexAltM: 410_000,
      etaS: 26,
      effectiveG: 0.04,
      peakMach: 18.4,
      progress: 0.42,
      previewPoints: [
        { x: 0.05, y: 0.82 },
        { x: 0.32, y: 0.34 },
        { x: 0.65, y: 0.18 },
        { x: 0.95, y: 0.78 },
      ],
    },
    coriolisHops: {
      active: true,
      effectiveG: 0.42,
      nominalG: 1.0,
      tangentialSpeedMps: -420,
      spinSpeedMps: 1200,
      airborne: true,
      hopProgress: 0.45,
      hopDirection: 'anti-spin',
      antiSpinHop: { apexM: 48.2, rangeM: 124 },
      spinwardHop: { apexM: 18.6, rangeM: 54.3 },
    },
    craft: {
      tier: 'flycycle',
      mounted: true,
      speedMps: 68.5,
      velS: 64,
      velU: 12,
      velH: 20,
      altAglM: 42,
      energy: 0.78,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 0.94,
      effectiveG: 1.08,
      rollRad: 0.14,
      reducedMotion: false,
    },
    echoStones: {
      active: true,
      openComposerNonce: openModal ? nonce : 0,
      stones: [
        {
          id: 'echo-1',
          pos: { ts0: 0, s: 1_235, u: -10, h: 13 },
          timbre: 'crystal',
          cadence: 'beacon',
          phrase: basePhrase,
          label: 'Crystal · Beacon · Spinward Overlook',
          patina: 0.08,
          distanceM: 38,
          direction: 'left',
          author: 'listener-1',
        },
      ],
      nearest: {
        id: 'echo-1',
        pos: { ts0: 0, s: 1_235, u: -10, h: 13 },
        timbre: 'crystal',
        cadence: 'beacon',
        phrase: basePhrase,
        label: 'Crystal · Beacon · Spinward Overlook',
        patina: 0.08,
        distanceM: 38,
        direction: 'left',
        author: 'listener-1',
      },
      totalCount: 1,
      maxCount: 12,
      playbackPolicy: 'manual',
      playback: {
        stoneId: 'echo-1',
        active: true,
        progress: 0.45,
        timbre: 'crystal',
        cadence: 'beacon',
        label: 'Crystal · Beacon',
        direction: 'left',
        patina: 0.08,
      },
      statusMessage: { kind: 'info', text: 'Crystal · Beacon resonating (38 m)', nonce },
      readView: readSampleView,
    },
    fieldJournal: {
      active: true,
      openDialog: openModal,
      entries: [
        {
          id: 'jrnl-1',
          seq: 1,
          kind: 'landmark',
          addressLabel: 'kalo · Ridge Overlook',
          provinceId: 3,
          sectorCode: 'kalo',
          elevationM: 642,
          distanceM: 1_240,
          tags: ['vista', 'arch-crossing'],
          glyph: 'passage',
          simTimeS: 412,
          pinned: true,
        },
      ],
      summary: {
        ringLabel: 'brightwater · Class B',
        totalEntries: 1,
        pinnedCount: 1,
        visitedProvinceCount: 2,
        decodedGlyphCount: 3,
        distanceTraveledM: 4_820,
        glyphSightings: {
          water: 1,
          station: 0,
          passage: 2,
          plates: 0,
          foundation: 0,
          shelter: 0,
          danger: 0,
          star: 1,
        },
      },
      status: { kind: 'ok', text: '1 field note recorded' },
    },
    flightOverdrive: {
      active: true,
      tier: 'ship',
      speedMps: 520,
      machRatio: 1.56,
      overdriveTier: 2,
      heat: 0.42,
      energy: 0.78,
      boostEffective: true,
      activeManeuver: 'thermal-slingshot',
      gLoad: 2.1,
      comboMultiplier: 4,
      comboScore: 4_850,
      bestScore: 9_200,
      comboTimerFrac: 0.74,
      lastComboEvent: 'boost-gate',
    },
    hydroSkimmer: {
      active: true,
      groundSpeedMps: 24.5,
      waterRelativeSpeedMps: 20.3,
      currentSpeedMps: 4.2,
      foilTakeoffSpeedMps: 7.4,
      cavitationSpeedMps: 38.0,
      foilFraction: 0.96,
      foilDragDropRatio: 0.18,
      rideHeightM: 0.92,
      waveHeightM: 0.24,
      gRatio: 0.82,
      coriolisBankG: 0.14,
      cascadeUpdraftMps: 6.5,
      gliderHandoffReady: true,
      direction: 'anti-spin',
    },
    presence: {
      active: true,
      overlayVisible: true,
      visibility: 'public',
      filter: 'all',
      totalExplorers: 14,
      readView: readSampleView,
      beacons: [
        {
          id: 'beacon-arch-1',
          sector: 'solis-arch',
          count: 5,
          repPos: { ts0: 0, s: 250_000, u: 0, h: 90_000 },
          phiRad: 0.42,
          chordDistanceM: 48_000_000,
          isOverheadArch: true,
          primaryActivity: 'gliding',
          hasRally: true,
          canJump: true,
        },
        {
          id: 'beacon-local-1',
          sector: 'kalo',
          count: 2,
          repPos: { ts0: 0, s: 1_450, u: 45, h: 18 },
          phiRad: -0.05,
          chordDistanceM: 256,
          isOverheadArch: false,
          primaryActivity: 'walking',
          hasRally: false,
          canJump: true,
        },
      ],
    },
    rimAscender: {
      active: true,
      phase: 'vacuum-cruise',
      altitudeM: 44_200,
      rimWallHeightM: 60_000,
      cabinPressurizationAltitudeM: 3_660,
      vacuumEntryAltitudeM: 39_140,
      densityRatio: 0.004,
      skyTrackSpeedMps: 2_400,
      comfortG: 0.92,
      coriolisGuidewayG: 0.14,
      vacuumSavingsPercent: 94.4,
      rimSide: 'north',
      direction: 'anti-spin',
      tripProgress: 0.52,
    },
    surveyCallouts: {
      enabled: true,
      visible: true,
      readView: readSampleView,
      canvas: opts.canvas ?? null,
      pins: [
        {
          id: 'pin-ridge-1',
          title: 'kalo · Ridge Escarpment',
          kindLabel: 'Basalt Ridge',
          material: 'basalt',
          scaleHint: '642 m elev',
          pos: { ts0: 0, s: 1_360, u: 30, h: 45 },
          isPrimary: true,
          isNew: true,
          isArch: false,
        },
      ],
    },
    thermals: {
      active: true,
      visible: true,
      liftMps: 4.8,
      climbMps: 3.1,
      source: 'terminator',
      terminatorPhase: 'dawn',
      intensity: 0.85,
      gliding: true,
      airspeedMps: 38,
      effectiveG: 0.99,
      airDensity: 0.92,
    },
    toolDock: {
      active: true,
      open: openModal,
      items: [
        {
          id: 'atlas',
          label: 'Ring Atlas',
          description: 'Explore visited sectors and saved overlooks',
          category: 'explore',
          shortcut: 'J',
          active: true,
        },
        {
          id: 'world-markings',
          label: 'World Markings',
          description: 'Stamp mineral pigment motifs on rock and sand',
          category: 'build',
          shortcut: 'X',
          flag: 'world-markings',
          active: false,
        },
      ],
    },
    worldLab: {
      active: true,
      open: openModal,
      currentHref: '/r/brightwater?flags=world-lab',
      selection: {
        preset: 'closed-cylinder',
        ends: 'caps',
        bands: 1,
        generator: 'oneill-habitat-v1',
      },
    },
    worldMarkings: {
      active: true,
      openDialogNonce: openModal ? nonce : 0,
      toggleDialogNonce: 0,
      counts: { ringCount: 4, maxRing: 64, cellCount: 1, maxCell: 16, nearbyCount: 1 },
      canEraseNearest: true,
      nearestLabel: 'Handprint · Ochre (Matte) · 0.55 m · 0°',
      statusMessage: { kind: 'info', text: 'Stencil ready · X toggles kit', nonce },
    },
  };
}

/** Mounts the complete 39-panel UI workbench into `doc`. */
export function mountAllPanelsWorkbench(doc: Document = document): void {
  const uiRoot = doc.getElementById('ui') as HTMLElement | null;
  const tabsRoot = doc.getElementById('all-panels-tabs') as HTMLElement | null;
  const statusEl = doc.getElementById('wb-status') as HTMLElement | null;
  const openModalBtn = doc.getElementById('wb-open-modal') as HTMLButtonElement | null;
  const skyToggleBtn = doc.getElementById('wb-sky-toggle') as HTMLButtonElement | null;
  const phoneToggleBtn = doc.getElementById('wb-phone-toggle') as HTMLButtonElement | null;
  const craftCycleBtn = doc.getElementById('wb-craft-cycle') as HTMLButtonElement | null;
  const gameCanvas = doc.getElementById('game') as HTMLCanvasElement | null;
  if (!uiRoot || !tabsRoot || !statusEl) return;

  const CRAFT_CYCLE: readonly CraftTier[] = ['none', 'suit', 'flycycle', 'ship'];
  let craftIndex = 2;
  let phoneMode = new URLSearchParams(doc.location?.search ?? '').get('phone') === '1';
  let nonce = 1;
  let activePanelId: string =
    new URLSearchParams(doc.location?.search ?? '').get('panel') ?? 'flag-hub';
  let openModal = false;

  const showcaseStates = createInitialShowcaseStates();
  const basePayloads = createExtendedPanelPayloads({ canvas: gameCanvas, nonce, openModal: false });

  function updateStatus(text: string): void {
    if (statusEl) statusEl.textContent = `${activePanelId} · ${text}`;
  }

  const baseState = fakeState({
    address: {
      ring: 'brightwater',
      sector: 'kalo',
      x: 1.5,
      y: -2,
      t: 0.25,
      look: [90, 5],
      overrides: {},
      flags: [
        'hud',
        'ui-atlas-and-waypoints',
        'survey-pointer',
        'audio-soundscape',
        'craft',
        'ui-survey-callouts',
        'sky-arch-beacons',
        'echo-stones',
        'signal-cairns',
        'physical-artifacts',
        'field-journal',
        'world-markings',
        'chord-drive',
        'ring-thermals',
      ],
    },
    altitudeM: 42,
    speedMps: 68.5,
    craft: basePayloads.craft,
    survey: { kind: 'ground', sector: 'kalo', material: 1, distanceM: 420 },
    atlas: {
      ringKey: 'brightwater',
      sectorsVisited: 4,
      visitedSectors: ['0/0', '1/0', '2/0', '2/1'],
      entries: [
        {
          ref: { i: 2, j: 0, id: 1 },
          kind: 'vista',
          nameSeed: 404,
          pos: SAMPLE_POS,
          atMs: 1_700_000_000_000,
          how: 'surveyed',
        },
      ],
      waypoints: [{ id: 1, pos: SAMPLE_POS, label: 'Kalo Overlook' }],
    },
    latestDiscovery: {
      ref: { i: 2, j: 0, id: 1 },
      kind: 'vista',
      nameSeed: 404,
      pos: SAMPLE_POS,
      atMs: 1_700_000_000_000,
      how: 'surveyed',
    },
  });

  const api = fakeApi({
    dev: true,
    initial: baseState,
    readViewSnapshot: readSampleView,
    setCraftTier: (tier) => {
      const idx = CRAFT_CYCLE.indexOf(tier);
      if (idx >= 0) craftIndex = idx;
      const nextCraft: UiCraftState = {
        ...basePayloads.craft,
        tier,
        mounted: tier === 'flycycle' || tier === 'ship',
        speedMps: tier === 'none' ? 6 : tier === 'suit' ? 18 : tier === 'flycycle' ? 68.5 : 420,
      };
      ui.update({ craft: nextCraft });
      if (craftCycleBtn) craftCycleBtn.textContent = `Craft: ${tier}`;
      updateStatus(`Craft tier -> ${tier}`);
    },
  });

  const makeHist = (th: ObsRecord['th'], n: string, p95: number): ObsRecord => ({
    k: 'hist',
    n,
    th,
    t: Date.now(),
    count: 60,
    p50: p95 * 0.6,
    p95,
    p99: p95 * 1.15,
    max: p95 * 1.35,
  });

  const ui = mountUi(uiRoot, api, { panels: discoverPanels() });
  ui.sink.write([
    makeHist('sim', tickMetric('sim'), 1.8),
    makeHist('render', gpuPassMetric('sky'), 0.9),
    makeHist('render', renderPhaseMetric('cull'), 0.3),
    { k: 'count', n: tilesMetric('queue'), th: 'render', t: Date.now(), v: 12 },
    { k: 'count', n: memMetric('ua.bytes'), th: 'main', t: Date.now(), v: 298e6 },
    { k: 'error', th: 'render', t: Date.now(), msg: 'Sample telemetry error (workbench)' },
  ]);

  function closeOpenDialogs(): void {
    for (const dialog of doc.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
      dialog.close?.();
    }
  }

  function dispatch(type: string, detail: unknown): void {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  }

  function broadcastActivePanel(focusModal: boolean): void {
    closeOpenDialogs();
    nonce += 1;
    const showcaseEntry = SHOWCASE_TABS.find(
      (t) => t.id === activePanelId || SHOWCASE_TAB_PANEL_IDS[t.id] === activePanelId,
    );
    emitShowcaseStates(
      doc,
      showcaseStates,
      showcaseEntry ? showcaseEntry.id : null,
      focusModal && Boolean(showcaseEntry),
    );

    const ext = createExtendedPanelPayloads({
      nonce,
      openModal: focusModal,
      canvas: gameCanvas,
    });
    const extendedDispatchTable: Readonly<Record<Exclude<ExtendedPanelId, 'craft'>, () => void>> = {
      artifacts: () => dispatch(PHYSICAL_ARTIFACTS_EVENT, { ...ext.artifacts }),
      'audio-captions': () => dispatch(AUDIO_SOUNDSCAPE_CUE_EVENT, ext.audioCaptionCue),
      cairns: () => dispatch(SIGNAL_CAIRNS_EVENT, { ...ext.cairns }),
      'chord-arc': () => dispatch(CHORD_DRIVE_EVENT, { ...ext.chordArc }),
      'coriolis-hops': () => dispatch(CORIOLIS_HOPS_EVENT, { ...ext.coriolisHops }),
      'echo-stones': () => dispatch(ECHO_STONES_EVENT, { ...ext.echoStones }),
      'field-journal': () => dispatch(FIELD_JOURNAL_EVENT, { ...ext.fieldJournal }),
      'flight-overdrive': () => dispatch(FLIGHT_OVERDRIVE_EVENT, { ...ext.flightOverdrive }),
      'hydro-skimmer': () => dispatch(HYDRO_SKIMMER_EVENT, { ...ext.hydroSkimmer }),
      presence: () => dispatch(SKY_ARCH_BEACONS_EVENT, { ...ext.presence }),
      'rim-ascender': () => dispatch(RIM_ASCENDER_EVENT, { ...ext.rimAscender }),
      'survey-callouts': () => dispatch(SURVEY_CALLOUTS_EVENT, { ...ext.surveyCallouts }),
      thermals: () => dispatch(RING_THERMALS_EVENT, { ...ext.thermals }),
      'tool-dock': () => dispatch(TOOL_DOCK_EVENT, { ...ext.toolDock }),
      'world-lab': () => dispatch(WORLD_LAB_EVENT, { ...ext.worldLab }),
      'world-markings': () => dispatch(WORLD_MARKINGS_EVENT, { ...ext.worldMarkings }),
    };

    for (const meta of EXTENDED_PANELS) {
      if (meta.id === 'craft') continue;
      if (meta.id === activePanelId || meta.kind === 'inline') {
        extendedDispatchTable[meta.id]();
      }
    }
    if (activePanelId === 'audio-captions') {
      extendedDispatchTable['audio-captions']();
    }
    if (activePanelId === 'craft') {
      ui.update({ craft: { ...ext.craft, tier: CRAFT_CYCLE[craftIndex] ?? 'flycycle' } });
    }
  }

  function selectPanel(id: string, opts: { readonly openDialog?: boolean } = {}): void {
    activePanelId = id;
    if (typeof opts.openDialog === 'boolean') openModal = opts.openDialog;
    for (const btn of tabsRoot?.querySelectorAll<HTMLButtonElement>('[data-wb-panel]') ?? []) {
      btn.setAttribute('aria-selected', btn.dataset.wbPanel === activePanelId ? 'true' : 'false');
    }
    broadcastActivePanel(openModal);
    updateStatus('Selected');
  }

  const actionEvents = [
    PHYSICAL_ARTIFACTS_ACTION_EVENT,
    SIGNAL_CAIRNS_ACTION_EVENT,
    CHORD_DRIVE_ACTION_EVENT,
    ECHO_STONES_ACTION_EVENT,
    FIELD_JOURNAL_ACTION_EVENT,
    SKY_ARCH_BEACONS_ACTION_EVENT,
    TOOL_DOCK_ACTION_EVENT,
    WORLD_LAB_APPLY_EVENT,
    WORLD_MARKINGS_ACTION_EVENT,
  ];
  for (const eventName of actionEvents) {
    doc.addEventListener(eventName, (ev) => {
      const detail = (ev as CustomEvent<{ type?: string }>).detail;
      updateStatus(`Action ${eventName}: ${detail?.type ?? 'ok'}`);
    });
  }

  const catalogGroups: readonly { group: string; ids: readonly string[] }[] = [
    { group: 'M1', ids: M1_PANEL_IDS },
    { group: 'M3-6', ids: M3_M6_PANEL_IDS },
    { group: 'Ext', ids: EXTENDED_PANELS.map((p) => p.id) },
  ];

  tabsRoot.textContent = '';
  for (const { group, ids } of catalogGroups) {
    for (const id of ids) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-wb-btn';
      btn.dataset.wbPanel = id;
      btn.dataset.wbGroup = group;
      btn.setAttribute('aria-selected', id === activePanelId ? 'true' : 'false');
      btn.textContent = id;
      btn.addEventListener('click', () => selectPanel(id, { openDialog: true }));
      tabsRoot.appendChild(btn);
    }
  }

  openModalBtn?.addEventListener('click', () => selectPanel(activePanelId, { openDialog: true }));

  const skies = ['day', 'dawn', 'night'] as const;
  let skyIdx = 0;
  skyToggleBtn?.addEventListener('click', () => {
    skyIdx = (skyIdx + 1) % skies.length;
    const sky = skies[skyIdx] ?? 'day';
    if (gameCanvas) gameCanvas.dataset.sky = sky;
    skyToggleBtn.textContent = `Sky: ${sky[0]?.toUpperCase() ?? ''}${sky.slice(1)}`;
    ui.update({ sceneLuminance: sky === 'day' ? 0.8 : sky === 'dawn' ? 0.45 : 0.12 });
    updateStatus(`Backdrop -> ${sky}`);
  });

  phoneToggleBtn?.addEventListener('click', () => {
    phoneMode = !phoneMode;
    doc.documentElement.dataset.awPhone = phoneMode ? '1' : '0';
    phoneToggleBtn.setAttribute('aria-pressed', phoneMode ? 'true' : 'false');
    phoneToggleBtn.textContent = `Phone: ${phoneMode ? 'On' : 'Off'}`;
    updateStatus(`Phone mode ${phoneMode ? 'on' : 'off'}`);
  });

  craftCycleBtn?.addEventListener('click', () => {
    craftIndex = (craftIndex + 1) % CRAFT_CYCLE.length;
    const tier = CRAFT_CYCLE[craftIndex] ?? 'none';
    ui.update({
      craft: {
        ...basePayloads.craft,
        tier,
        mounted: tier === 'flycycle' || tier === 'ship',
      },
    });
    craftCycleBtn.textContent = `Craft: ${tier}`;
    updateStatus(`Craft tier -> ${tier}`);
  });

  const win = doc.defaultView as
    | (Window & {
        __awUiWorkbenchAll?: {
          panelIds: readonly string[];
          selectPanel: typeof selectPanel;
          getActivePanel: () => string;
        };
      })
    | null;
  if (win) {
    win.__awUiWorkbenchAll = {
      panelIds: WORKBENCH_COVERED_PANEL_IDS,
      selectPanel,
      getActivePanel: () => activePanelId,
    };
  }

  selectPanel(activePanelId, { openDialog: false });
}

if (typeof document !== 'undefined' && document.getElementById('all-panels-tabs') !== null) {
  mountAllPanelsWorkbench(document);
}
