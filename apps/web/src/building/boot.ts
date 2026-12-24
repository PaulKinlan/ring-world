// Lazy-loaded `?flags=building` modular shelter snap-grid, enclosed-shelter detector,
// SoA render-buffer packer, and per-ring storage bridge (docs/tasks/web-building-flag.md, #1382).
import type { RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import sidekickBuildFlag from '../flags/sidekick-build.ts';
import { flagsOn } from '../skeleton/flag-helpers.ts';
import { createBuildingAudioBridge } from './audio.ts';
import {
  BUILDING_BIOME_HINTS,
  BUILDING_HINT_GENERATORS,
  type BuildingBiomeMaterialHint,
  hasCuratedBuildingBiomeHint,
  resolveBuildingBiomeMaterialHint,
} from './biome-hints.ts';
import { createBuildingAimRenderHelpers } from './boot/aim-render.ts';
import { attachBuildingListeners } from './boot/events.ts';
import {
  type AttachBuildingOptions,
  BUILDING_HOWTO_HINT,
  type BuildingBridgeController,
  type BuildingBridgeState,
  type BuildingPanelKeyAction,
  emitEvent,
  partSummary,
  resolveBuildingPanelKeyAction,
  shouldCloseBuildingOnEscape,
  shouldIgnoreBuildingHotkey,
  snapBuildingPos,
} from './boot/helpers.ts';
import { createBuildingMutationActions } from './boot/mutations.ts';
import { attachSidekickParts } from './boot/sidekick.ts';
import {
  acquireBuildingV3Styles,
  BUILD_PLACED_FLASH_MS,
  BUILD_PLACED_PULSE_MS,
  BUILD_RETICLE_CLASS,
  BUILDING_V3_CSS,
  BUILDING_V3_STYLE_ID,
  createEmptyBuildingUiRefs,
  releaseBuildingV3Styles,
  removeBuildingHintStrip,
} from './boot/ui.ts';
import {
  BUILDING_ENCLOSURE_EVENT,
  type BuildingOptionBStripInfo,
  classifyBuildingOptionBStrip,
  evaluateBuildingEnclosure,
} from './enclosure.ts';
import { type BuildingRenderSender, createBuildingRenderSender } from './render-bridge.ts';
import { createBrowserBuildingStore } from './store.ts';
import {
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KINDS,
  BUILDING_RENDER_EVENT,
  createBuildingInstanceBuffer,
  type EnclosedShelterStatus,
} from './types.ts';

export {
  type AttachBuildingOptions,
  BUILD_PLACED_FLASH_MS,
  BUILD_PLACED_PULSE_MS,
  BUILD_RETICLE_CLASS,
  BUILDING_BIOME_HINTS,
  BUILDING_HINT_GENERATORS,
  BUILDING_HOWTO_HINT,
  BUILDING_V3_CSS,
  BUILDING_V3_STYLE_ID,
  type BuildingBiomeMaterialHint,
  type BuildingBridgeController,
  type BuildingOptionBStripInfo,
  type BuildingPanelKeyAction,
  classifyBuildingOptionBStrip,
  hasCuratedBuildingBiomeHint,
  resolveBuildingBiomeMaterialHint,
  resolveBuildingPanelKeyAction,
  shouldCloseBuildingOnEscape,
  shouldIgnoreBuildingHotkey,
  snapBuildingPos,
};

/** Attaches the `?flags=building` modular snap-grid bridge cleanly to `app`. */
export function attachBuildingBridge(
  app: App,
  opts: AttachBuildingOptions = {},
): BuildingBridgeController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  acquireBuildingV3Styles(doc);
  const store = opts.store ?? createBrowserBuildingStore();
  const audioBridge = createBuildingAudioBridge({
    doc,
    win,
    enableAudio: opts.enableAudio,
    createAudio: opts.createAudio,
    storage: opts.storage,
  });
  const renderSender: BuildingRenderSender | null = opts.renderPort
    ? createBuildingRenderSender(opts.renderPort)
    : null;

  const currentSpec: RingSpec | undefined = app.spec;
  const shelter: EnclosedShelterStatus = {
    sheltered: false,
    shelterCenter: null,
    radiusM: 0,
    wallCount: 0,
    roofCount: 0,
  };
  const flags = app.flags ?? ['building'];
  // Use the registered opt-in from #7249 without importing the entire page registry.
  const expanded =
    flags.includes('sidekick') &&
    flagsOn(flags, opts.registeredFlags ?? [sidekickBuildFlag]).some(
      (flag) => flag.name === sidekickBuildFlag.name,
    );
  const state: BuildingBridgeState = {
    choices: !flags.includes('building')
      ? []
      : expanded
        ? BUILDING_PART_KINDS
        : BUILDING_PART_KINDS.slice(0, 5),
    selectedMat: undefined,
    stopped: false,
    panelOpen: false,
    selectedPart: 'stone-wall',
    snapEnabled: true,
    yawDeg: 0,
    currentSpec,
    currentKey: '',
    parts: [],
    sidekickParts: [],
    nextPartId: 1,
    shelter,
    wasSheltered: false,
    statusMessage: '',
    buffer: createBuildingInstanceBuffer(BUILDING_MAX_PARTS),
    previewBuffer: new Uint8Array(BUILDING_MAX_PARTS),
    ownership: new Uint8Array(BUILDING_MAX_PARTS),
    packedViewer: null,
    lastHud: null,
    lastEnclosure: evaluateBuildingEnclosure([], shelter, currentSpec, '', undefined, false),
    lastBiomeHint: resolveBuildingBiomeMaterialHint(currentSpec),
    lastStripInfo: classifyBuildingOptionBStrip(currentSpec, undefined),
    lastAim: { state: 'unknown', pos: null, distM: null, ahead: false },
    held: null,
    lastMove: null,
    lastAimKey: '',
    aimRaf: null,
    flashTimer: null,
    flashText: '',
    pulsedPartId: 0,
    pulseTimer: null,
    renderSender,
    sharedSync: null,
  };
  const ui = createEmptyBuildingUiRefs();

  let actions: ReturnType<typeof createBuildingMutationActions>;
  const onPresetClick = (): void => {
    if (state.stopped) return;
    actions.applyBiomePreset();
  };
  const onUndoClick = (): void => {
    if (state.stopped) return;
    audioBridge.unlock();
    actions.undoLastPart();
  };

  const aimRender = createBuildingAimRenderHelpers({
    app,
    opts,
    doc,
    win,
    audioBridge,
    state,
    ui,
    onPresetClick,
    onUndoClick,
  });

  actions = createBuildingMutationActions({
    app,
    opts,
    doc,
    win,
    store,
    audioBridge,
    state,
    ui,
    aimRender,
  });

  const detachListeners = attachBuildingListeners({
    app,
    doc,
    win,
    audioBridge,
    state,
    ui,
    aimRender,
    actions,
    onPresetClick,
    onUndoClick,
  });

  actions.loadForRing(app.spec);
  const detachSidekick =
    expanded && renderSender
      ? attachSidekickParts(app, state, () => {
          aimRender.packNow();
          aimRender.sendRender();
        })
      : undefined;

  return {
    get panelOpen() {
      return state.panelOpen;
    },
    getState: aimRender.buildState,
    getEnclosure: () => state.lastEnclosure,
    getBiomeHint: () => state.lastBiomeHint,
    getStripInfo: () => state.lastStripInfo,
    placePartAt: actions.placePartAt,
    placeAtAim: actions.placeAtAim,
    getAim: () => state.lastAim,
    getAimedPart() {
      const rec = state.parts[aimRender.freshAimedIndex()];
      return rec ? partSummary(rec) : null;
    },
    getHeldPart: () => (state.held ? partSummary(state.held.rec) : null),
    pickUpAimed: actions.pickUpAimed,
    cancelMove: actions.cancelMove,
    rotateAimed: actions.rotateAimed,
    removeAimed: actions.removeAimed,
    undoLastPart: actions.undoLastPart,
    applyBiomePreset: actions.applyBiomePreset,
    packNow: aimRender.packNow,
    setPanelOpen: actions.setPanelOpen,
    stop() {
      if (state.stopped) return;
      actions.cancelMove();
      state.stopped = true;
      detachSidekick?.();
      state.aimRaf?.dispose();
      state.aimRaf = null;
      if (state.flashTimer !== null) clearTimeout(state.flashTimer);
      state.flashTimer = null;
      aimRender.clearPlacedPulse();
      ui.reticleEl?.remove();
      ui.reticleEl = null;
      ui.reticleMarkEl = null;
      ui.reticleLabelEl = null;
      removeBuildingHintStrip(ui, onPresetClick, onUndoClick);
      releaseBuildingV3Styles(doc);
      detachListeners();
      try {
        audioBridge.stop();
      } catch {}
      try {
        opts.onRenderSync?.(null);
      } catch {}
      renderSender?.clear(state.currentKey || undefined);
      renderSender?.close();
      state.lastHud = null;
      state.lastEnclosure = evaluateBuildingEnclosure(
        state.parts,
        state.shelter,
        state.currentSpec,
        state.currentKey,
        undefined,
        false,
      );
      if (doc) {
        emitEvent(doc, BUILDING_HUD_EVENT, {
          active: false,
          visible: false,
          selectedPart: state.selectedPart,
          yawDeg: state.yawDeg,
          snapEnabled: state.snapEnabled,
          count: 0,
          maxParts: BUILDING_MAX_PARTS,
          validPlacement: false,
          placementReason: 'Inactive',
          enclosedShelter: {
            sheltered: false,
            wallCount: 0,
            roofCount: 0,
            radiusM: 0,
          },
        });
        emitEvent(doc, BUILDING_ENCLOSURE_EVENT, state.lastEnclosure);
        emitEvent(doc, BUILDING_RENDER_EVENT, {
          active: false,
          ringKey: state.currentKey,
          count: 0,
          enclosedShelter: state.shelter,
          parts: createBuildingInstanceBuffer(BUILDING_MAX_PARTS),
        });
      }
    },
  };
}
