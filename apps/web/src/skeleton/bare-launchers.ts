// Bare-`/` lazy feature launchers (Items #3 Autopilot, #6 Flying Craft, #7 Dig/Draw/Build):
// Enhances the existing `@arcward/ui` Movement/Fly bar (`.aw-panel.aw-p-mode`) and Tool Dock
// (`.aw-panel.aw-p-tool-dock`) on bare `/` with crisp 1-click launchers that dynamically
// `import(...)` heavy feature modules ONLY on click — keeping cold-boot bundle diet (`bundle-diet.test.ts`),
// 0-px HUD overlap (`1440×900` + mobile), 4-selector Clean View, and forced-colors hygiene intact.
import { type CraftTier, PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RadioGroupHandle, wireRadioGroup } from '@arcward/ui';
import type { App } from '../app.ts';
import type { BuildingBridgeController } from '../building/boot.ts';
import type { CraftAudioBridgeHandle } from '../craft/audio.ts';
import type { CraftController } from '../craft/controller.ts';
import type { CraftModelsController } from '../craft/craft-models.ts';
import type { DiggingController } from '../digging/boot.ts';
import { shouldIgnoreDiggingHotkey } from '../digging/hotkey.ts';
import type { FlightAutopilotController } from '../flight-autopilot/boot.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { WorldMarkingsController } from '../world-markings/boot.ts';
import {
  BARE_ROOT_LAZY_WORKER_FLAGS,
  type BareAutopilotQuickMode,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
} from './bare-launcher-flags.ts';
import { reportLazyImportError } from './stale-chunk.ts';

const NO_ACTIVE_DOC = {} as Document;

export {
  BARE_ROOT_LAZY_WORKER_FLAGS,
  type BareAutopilotQuickMode,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
};

export const BARE_LAUNCHER_STYLE_ID = 'aw-bare-launchers-style';

/** Concise 1-line inline usage hints shown when each bare-`/` lazy tool is activated. */
export const BARE_TOOL_HINTS: Readonly<Record<BareLauncherId, string>> = {
  'flight-autopilot':
    'Autopilot ready · pick Cruise, Tour, Terrain-Follow, or Orbital Climb · press WASD anytime to take over',
  craft:
    'Personal Craft active · WASD steer · Space/C altitude · Shift boost · choose Suit, Flycycle, Ship, or Foot',
  digging:
    'Dig active · press Q to carve terrain at gaze · Shift+Q toggles brush size, fill/smooth & undo',
  'world-markings':
    'Draw active · choose a motif & mineral pigment, press X to stamp onto ring rock or sand',
  building:
    'Build active · press Shift+B for shelter parts · click or press B to place, R to rotate',
};

export const BARE_LAUNCHER_CSS = `
.aw-panel.aw-p-tool-dock:has(.aw-bare-dock-strip) {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 5px;
  max-width: min(360px, calc(100vw - 24px));
}
.aw-bare-dock-strip {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.aw-bare-dock-hint {
  flex: 1 0 100%;
  box-sizing: border-box;
  margin: 2px 0 0;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid #486285;
  background: rgba(13, 19, 32, 0.92);
  color: #e6f0ff;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  text-align: end;
  overflow-wrap: anywhere;
}
.aw-bare-craft-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(147, 229, 255, 0.34);
  background: rgba(11, 18, 32, 0.9);
  color: #f0f6fc;
}
.aw-bare-craft-row,
.aw-bare-pilot-radios {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.aw-bare-craft-meta {
  font: 500 11.5px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #c2d4ea;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-bare-craft-hint,
.aw-bare-pilot-hint {
  margin: 0;
  font: 500 11.5px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #c9daf0;
  overflow-wrap: anywhere;
}
.aw-ui button.aw-bare-btn,
button.aw-bare-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.45);
  background: #101828;
  color: #f4f7fc;
  font: 600 12.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ui button.aw-bare-btn:hover:not(:disabled),
button.aw-bare-btn:hover:not(:disabled) {
  background: #1a2740;
  border-color: #93e5ff;
}
.aw-ui button.aw-bare-btn[aria-pressed="true"],
button.aw-bare-btn[aria-pressed="true"],
.aw-ui button.aw-bare-btn[aria-checked="true"],
button.aw-bare-btn[aria-checked="true"] {
  /* The same amber as every other selected or switched-on control (#4828). */
  background: rgb(255 200 114 / 0.24);
  border-color: #ffc872;
  color: #f8fafc;
}
.aw-ui button.aw-bare-btn:disabled,
button.aw-bare-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.aw-ui button.aw-bare-btn:focus-visible,
button.aw-bare-btn:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-bare-dock-strip[hidden],
.aw-bare-dock-hint[hidden],
.aw-bare-craft-bar[hidden],
.aw-bare-pilot-hint[hidden],
html.aw-clean .aw-bare-dock-strip,
body.aw-clean .aw-bare-dock-strip,
body:has(.aw-ui.aw-clean) .aw-bare-dock-strip,
.aw-ui.aw-clean .aw-bare-dock-strip,
.aw-clean .aw-bare-dock-strip,
html.aw-clean .aw-bare-dock-hint,
body.aw-clean .aw-bare-dock-hint,
body:has(.aw-ui.aw-clean) .aw-bare-dock-hint,
.aw-ui.aw-clean .aw-bare-dock-hint,
.aw-clean .aw-bare-dock-hint,
html.aw-clean .aw-bare-craft-bar,
body.aw-clean .aw-bare-craft-bar,
body:has(.aw-ui.aw-clean) .aw-bare-craft-bar,
.aw-ui.aw-clean .aw-bare-craft-bar,
.aw-clean .aw-bare-craft-bar,
html.aw-clean .aw-bare-autopilot-group,
body.aw-clean .aw-bare-autopilot-group,
body:has(.aw-ui.aw-clean) .aw-bare-autopilot-group,
.aw-ui.aw-clean .aw-bare-autopilot-group,
.aw-clean .aw-bare-autopilot-group {
  display: none;
}
@media (max-width: 600px) {
  .aw-ui button.aw-bare-btn,
  button.aw-bare-btn {
    min-height: 36px;
  }
}
@media (pointer: coarse) {
  .aw-ui button.aw-bare-btn,
  button.aw-bare-btn {
    min-height: 44px;
    min-width: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-bare-btn,
  .aw-bare-craft-bar,
  .aw-bare-dock-hint {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-bare-craft-bar,
  .aw-bare-dock-hint {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-bare-craft-meta,
  .aw-bare-craft-hint,
  .aw-bare-pilot-hint {
    color: CanvasText;
  }
  .aw-ui button.aw-bare-btn,
  .aw-ui button.aw-bare-btn:hover:not(:disabled),
  button.aw-bare-btn,
  button.aw-bare-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-bare-btn[aria-pressed="true"],
  .aw-ui button.aw-bare-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-bare-btn[aria-pressed="true"],
  button.aw-bare-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-bare-btn[aria-checked="true"],
  .aw-ui button.aw-bare-btn[aria-checked="true"]:hover:not(:disabled),
  button.aw-bare-btn[aria-checked="true"],
  button.aw-bare-btn[aria-checked="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border: 2px solid Highlight;
  }
  .aw-ui button.aw-bare-btn:disabled,
  button.aw-bare-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-bare-btn:focus-visible,
  button.aw-bare-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireBareLauncherStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(BARE_LAUNCHER_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = BARE_LAUNCHER_STYLE_ID;
  style.textContent = BARE_LAUNCHER_CSS;
  host.append(style);
}

function releaseBareLauncherStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(BARE_LAUNCHER_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

interface CraftRuntimeHandles {
  readonly ctrl: CraftController;
  readonly stop: () => void;
}

export interface BareLauncherLoaders {
  loadFlightAutopilot?(app: App): Promise<FlightAutopilotController>;
  loadCraft?(
    app: App,
    onTelemetry: (telemetry: {
      readonly tier: CraftTier;
      readonly speedMps: number;
      readonly altAglM: number;
      readonly energy: number;
    }) => void,
  ): Promise<CraftRuntimeHandles>;
  loadDigging?(
    app: App,
    renderPort: MessagePort | null,
    simPort?: MessagePort | null,
  ): Promise<DiggingController>;
  loadWorldMarkings?(app: App, renderPort: MessagePort | null): Promise<WorldMarkingsController>;
  loadBuilding?(app: App, renderPort: MessagePort | null): Promise<BuildingBridgeController>;
}

export interface AttachBareRootLaunchersOptions {
  /** Creates and transfers a dedicated MessagePort to the live render worker on demand. */
  readonly openRenderPort?: (token: BareRenderPortToken) => MessagePort | null;
  /** Creates and transfers a dedicated MessagePort to the live sim worker on demand. */
  readonly openSimPort?: (token: BareSimPortToken) => MessagePort | null;
  /** Feature flags already activated via `?flags=...` so clicking toggles existing UI instead of duplicating controllers. */
  readonly activeFlagNames?: ReadonlySet<string>;
  /** Mounts bare launcher pill strips into `.aw-bottom-right` / `.aw-top-left` when explicitly requested (defaults to `false` on bare `/`). */
  readonly injectDomUi?: boolean;
  readonly doc?: Document;
  readonly win?: Window;
  readonly loaders?: BareLauncherLoaders;
  readonly onStateChange?: (id: BareLauncherId, loaded: boolean) => void;
}

export interface LaunchOptions {
  readonly autopilotMode?: BareAutopilotQuickMode;
  readonly craftTier?: CraftTier;
  /** When launching `digging` directly via unshifted `Q`, immediately carve at gaze once mounted. */
  readonly digImmediately?: boolean;
}

export interface BareLaunchersController {
  readonly loaded: ReadonlySet<BareLauncherId>;
  launch(id: BareLauncherId, opts?: LaunchOptions): Promise<boolean>;
  isLoaded(id: BareLauncherId): boolean;
  getActiveHint(): string;
  stop(): void;
}

const CRAFT_TIER_LIST: readonly { readonly tier: CraftTier; readonly label: string }[] = [
  { tier: 'none', label: 'Foot' },
  { tier: 'suit', label: 'Suit' },
  { tier: 'flycycle', label: 'Flycycle' },
  { tier: 'ship', label: 'Ship' },
];

const AUTOPILOT_QUICK_MODES: readonly {
  readonly mode: Exclude<BareAutopilotQuickMode, 'panel'>;
  readonly label: string;
  readonly title: string;
}[] = [
  { mode: 'cruise', label: 'Cruise', title: 'Scenic horizon cruise autopilot (lazy-loaded)' },
  { mode: 'tour', label: 'Tour', title: 'Guided ring scenic circuit tour (lazy-loaded)' },
  {
    mode: 'terrain-follow',
    label: 'Terrain-Follow',
    title: 'Low-altitude contour-following flight (lazy-loaded)',
  },
  {
    mode: 'orbital-climb',
    label: 'Orbital Climb',
    title: 'Ascend smoothly toward orbital handoff altitude (lazy-loaded)',
  },
];

const DOCK_TOOLS: readonly {
  readonly id: 'digging' | 'world-markings' | 'building';
  readonly label: string;
  readonly title: string;
}[] = [
  {
    id: 'digging',
    label: 'Dig',
    title: 'Dig terrain — press Q to carve at gaze, Shift+Q for brush HUD (lazy-loaded)',
  },
  {
    id: 'world-markings',
    label: 'Draw',
    title: 'Draw world markings — press X for Stamp & Stencil Kit (lazy-loaded)',
  },
  {
    id: 'building',
    label: 'Build',
    title: 'Build modular shelters — press Shift+B for build kit (lazy-loaded)',
  },
];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

async function defaultLoadFlightAutopilot(app: App): Promise<FlightAutopilotController> {
  const { attachFlightAutopilot } = await import('../flight-autopilot/boot.ts');
  return attachFlightAutopilot(app);
}

async function defaultLoadCraft(
  app: App,
  onTelemetry: (telemetry: {
    readonly tier: CraftTier;
    readonly speedMps: number;
    readonly altAglM: number;
    readonly energy: number;
  }) => void,
  modelsPort: MessagePort | null = null,
): Promise<CraftRuntimeHandles> {
  const [
    { createCraftController },
    { registerCraftBridge, subscribeCraftTelemetry },
    audioMod,
    craftModelsMod,
  ] = await Promise.all([
    import('../craft/controller.ts'),
    import('../craft/bridge.ts'),
    import('../craft/audio.ts'),
    modelsPort ? import('../craft/craft-models.ts') : Promise.resolve(null),
  ]);
  const ctrl = createCraftController(app);
  const unregister = registerCraftBridge(app, {
    setCraftTier(tier) {
      ctrl.setCraftTier(tier);
    },
    setCraftReducedMotion(reducedMotion) {
      ctrl.setCraftReducedMotion(reducedMotion);
    },
  });
  const unsub = subscribeCraftTelemetry(app, (t) => {
    onTelemetry({
      tier: t.tier,
      speedMps: t.speedMps,
      altAglM: t.altAglM,
      energy: t.energy,
    });
  });
  let craftModels: CraftModelsController | undefined;
  if (modelsPort && craftModelsMod) {
    try {
      craftModels = craftModelsMod.attachCraftModels(app, { renderPort: modelsPort });
    } catch (err) {
      closePortQuietly(modelsPort);
      obs.error(err, { kind: 'bare-launcher.craft-models' });
    }
  }
  let audio: CraftAudioBridgeHandle | undefined;
  try {
    audio = audioMod.attachCraftAudio(app);
  } catch (err) {
    obs.error(err, { kind: 'bare-launcher.craft-audio' });
  }
  return {
    ctrl,
    stop() {
      try {
        unsub();
      } catch {
        // Isolate listener cleanup errors.
      }
      try {
        unregister();
      } catch {
        // Isolate bridge cleanup errors.
      }
      try {
        craftModels?.stop();
      } catch {
        // Isolate craft-models cleanup errors.
      }
      try {
        audio?.stop();
      } catch {
        // Isolate audio cleanup errors.
      }
      try {
        ctrl.stop();
      } catch {
        // Isolate controller cleanup errors.
      }
    },
  };
}

async function defaultLoadDigging(
  app: App,
  renderPort: MessagePort | null,
  simPort: MessagePort | null = null,
): Promise<DiggingController> {
  const { attachDiggingBridge } = await import('../digging/boot.ts');
  return attachDiggingBridge(app, { renderPort, simPort });
}

async function defaultLoadWorldMarkings(
  app: App,
  renderPort: MessagePort | null,
): Promise<WorldMarkingsController> {
  const { attachWorldMarkings } = await import('../world-markings/boot.ts');
  return attachWorldMarkings(app, { renderPort });
}

async function defaultLoadBuilding(
  app: App,
  renderPort: MessagePort | null,
): Promise<BuildingBridgeController> {
  const { attachBuildingBridge } = await import('../building/boot.ts');
  return attachBuildingBridge(app, { renderPort });
}

function sendFlyModeIfNeeded(app: App): void {
  try {
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
  } catch {
    // Isolate closed sim channels in tests.
  }
}

/**
 * Attaches bare-`/` lazy launchers into the live `@arcward/ui` Movement/Fly panel and Tool Dock.
 * Loads zero heavy feature modules until the user clicks a launcher or invokes `launch(id)`.
 */
function safeObsEvent(name: string, data: Record<string, unknown>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from interactive launcher clicks.
  }
}

function safeObsError(err: unknown, data: Record<string, unknown>): void {
  const source = typeof data.kind === 'string' ? data.kind : 'bare-launcher';
  reportLazyImportError(err, source, data);
}

export function attachBareRootLaunchers(
  app: App,
  opts: AttachBareRootLaunchersOptions = {},
): BareLaunchersController {
  const safeOpts: AttachBareRootLaunchersOptions = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const activeFlagNames = safeOpts.activeFlagNames ?? new Set<string>();
  const loaders = safeOpts.loaders ?? {};

  let stopped = false;
  let styleAcquired = false;
  const loaded = new Set<BareLauncherId>();
  const inflight = new Map<BareLauncherId, Promise<boolean>>();

  let autopilotCtrl: FlightAutopilotController | null = null;
  let craftHandles: CraftRuntimeHandles | null = null;
  let diggingCtrl: DiggingController | null = null;
  let markingsCtrl: WorldMarkingsController | null = null;
  let buildingCtrl: BuildingBridgeController | null = null;

  let currentCraftTier: CraftTier = 'none';
  let craftBarOpen = false;
  let activeAutopilotMode: BareAutopilotQuickMode | null = null;
  let activeDockHint = '';
  let activeDockTool: 'digging' | 'world-markings' | 'building' | null = null;

  // DOM references owned exclusively by this controller (removed cleanly in `stop()`).
  let craftToggleBtn: HTMLButtonElement | null = null;
  let craftBarEl: HTMLDivElement | null = null;
  let craftMetaEl: HTMLSpanElement | null = null;
  const craftTierBtns = new Map<CraftTier, HTMLButtonElement>();
  let craftTierRg: RadioGroupHandle<HTMLButtonElement> | null = null;
  let autopilotGroupEl: HTMLDivElement | null = null;
  let autopilotToggleBtn: HTMLButtonElement | null = null;
  let pilotHintEl: HTMLParagraphElement | null = null;
  const autopilotModeBtns = new Map<Exclude<BareAutopilotQuickMode, 'panel'>, HTMLButtonElement>();
  let autopilotRg: RadioGroupHandle<HTMLButtonElement> | null = null;
  let dockStripEl: HTMLDivElement | null = null;
  let dockHintEl: HTMLParagraphElement | null = null;
  const dockToolBtns = new Map<'digging' | 'world-markings' | 'building', HTMLButtonElement>();
  let dockRg: RadioGroupHandle<HTMLButtonElement> | null = null;
  let observer: MutationObserver | null = null;
  let wireRadioFn: typeof wireRadioGroup | null = null;
  const pendingRadioGroups: Array<() => void> = [];

  const ensureRadioWiring = (initFn: () => void): void => {
    if (wireRadioFn) {
      initFn();
      return;
    }
    pendingRadioGroups.push(initFn);
    if (pendingRadioGroups.length > 1) return;
    void import('./ui-radiogroup-shim.ts')
      .then((mod) => {
        if (stopped) return;
        wireRadioFn = mod.wireRadioGroup;
        const queue = pendingRadioGroups.splice(0, pendingRadioGroups.length);
        for (const fn of queue) fn();
      })
      .catch(() => {
        pendingRadioGroups.length = 0;
      });
  };

  const syncFallbackRadioGroup = (
    buttons: Iterable<HTMLButtonElement>,
    active: HTMLButtonElement | null,
  ): void => {
    const list = [...buttons];
    const focusIdx = active ? list.indexOf(active) : 0;
    const targetIdx = Math.max(focusIdx, 0);
    list.forEach((btn, i) => {
      btn.setAttribute('aria-checked', String(btn === active));
      btn.tabIndex = i === targetIdx ? 0 : -1;
    });
  };

  const injectDomUi = safeOpts.injectDomUi === true;
  if (injectDomUi && doc) {
    acquireBareLauncherStyle(doc);
    styleAcquired = true;
  }

  const syncCraftUi = (): void => {
    if (craftToggleBtn) {
      craftToggleBtn.setAttribute(
        'aria-pressed',
        String(currentCraftTier !== 'none' || craftBarOpen),
      );
      craftToggleBtn.setAttribute('aria-expanded', String(craftBarOpen));
    }
    if (craftBarEl) {
      craftBarEl.hidden = !craftBarOpen;
    }
    const activeTierBtn = craftTierBtns.get(currentCraftTier) ?? null;
    if (craftTierRg) craftTierRg.sync(activeTierBtn);
    else syncFallbackRadioGroup(craftTierBtns.values(), activeTierBtn);
  };

  const syncAutopilotUi = (): void => {
    const active = Boolean(autopilotCtrl?.active) || activeAutopilotMode !== null;
    if (autopilotToggleBtn) {
      autopilotToggleBtn.setAttribute(
        'aria-pressed',
        String(Boolean(autopilotCtrl?.open || active)),
      );
    }
    const activeModeBtn =
      activeAutopilotMode && activeAutopilotMode !== 'panel'
        ? (autopilotModeBtns.get(activeAutopilotMode) ?? null)
        : null;
    if (autopilotRg) autopilotRg.sync(activeModeBtn);
    else syncFallbackRadioGroup(autopilotModeBtns.values(), activeModeBtn);
    if (pilotHintEl) {
      pilotHintEl.hidden = !active;
    }
  };

  /**
   * Tools are one at a time (#4828): opening Dig puts Build away and the other way round, so
   * two aim reticles are never on screen together. Draw's kit cannot be asked whether it is
   * open, so it is left as it is; only its pressed state moves.
   */
  const closeOtherDockTools = (keep: 'digging' | 'building' | 'world-markings'): void => {
    try {
      if (keep !== 'digging' && diggingCtrl?.panelOpen) diggingCtrl.setPanelOpen(false);
      if (keep !== 'building' && buildingCtrl?.panelOpen) buildingCtrl.setPanelOpen(false);
    } catch (err) {
      safeObsError(err, { kind: 'bare-launcher.action', id: keep });
    }
  };

  const syncDockUi = (): void => {
    let activeToolBtn: HTMLButtonElement | null = null;
    for (const [id, btn] of dockToolBtns) {
      const pressed =
        id === 'digging'
          ? Boolean(diggingCtrl?.panelOpen) || activeDockTool === 'digging'
          : id === 'building'
            ? Boolean(buildingCtrl?.panelOpen) || activeDockTool === 'building'
            : activeDockTool === 'world-markings';
      if (pressed && !activeToolBtn) activeToolBtn = btn;
    }
    if (dockRg) dockRg.sync(activeToolBtn);
    else syncFallbackRadioGroup(dockToolBtns.values(), activeToolBtn);
    if (dockHintEl) {
      dockHintEl.textContent = activeDockHint;
      dockHintEl.hidden = activeDockHint.length === 0;
    }
  };

  const setLoading = (id: BareLauncherId, loading: boolean): void => {
    if (id === 'craft' && craftToggleBtn) craftToggleBtn.disabled = loading;
    if (id === 'flight-autopilot' && autopilotToggleBtn) autopilotToggleBtn.disabled = loading;
    if (id === 'digging' || id === 'world-markings' || id === 'building') {
      const btn = dockToolBtns.get(id);
      if (btn) btn.disabled = loading;
    }
  };

  const triggerExistingSelector = (selector: string): boolean => {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    const el = doc.querySelector<HTMLElement>(selector);
    if (el && typeof el.click === 'function') {
      el.click();
      return true;
    }
    return false;
  };

  const markLoaded = (id: BareLauncherId): void => {
    loaded.add(id);
    if (typeof safeOpts.onStateChange === 'function') {
      try {
        safeOpts.onStateChange(id, true);
      } catch (err) {
        safeObsError(err, { kind: 'bare-launcher.state', id });
      }
    }
  };

  const runLaunch = async (
    id: BareLauncherId,
    launchOpts: LaunchOptions = {},
  ): Promise<boolean> => {
    if (stopped || typeof id !== 'string' || !Object.hasOwn(BARE_TOOL_HINTS, id)) return false;
    const safeLaunchOpts: LaunchOptions =
      launchOpts && typeof launchOpts === 'object' ? launchOpts : {};
    safeObsEvent('bare_launcher.click', { id });

    if (id === 'flight-autopilot') {
      const mode = safeLaunchOpts.autopilotMode ?? 'panel';
      if (doc && typeof doc.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
        try {
          const openEv = new CustomEvent('arcward:open-flight-autopilot', {
            cancelable: true,
            detail: { open: true, mode },
          });
          if (!doc.dispatchEvent(openEv)) {
            activeAutopilotMode = mode === 'panel' ? null : mode;
            syncAutopilotUi();
            return true;
          }
        } catch {
          // Fall through to selector / lazy loader if synthetic dispatch throws.
        }
      }
      if (activeFlagNames.has('flight-autopilot') && !autopilotCtrl) {
        triggerExistingSelector('.aw-fa-pill');
        activeAutopilotMode = mode === 'panel' ? null : mode;
        syncAutopilotUi();
        return true;
      }
      if (!autopilotCtrl) {
        setLoading(id, true);
        try {
          const load = loaders.loadFlightAutopilot ?? defaultLoadFlightAutopilot;
          const next = await load(app);
          if (stopped) {
            next.stop();
            return false;
          }
          autopilotCtrl = next;
          markLoaded(id);
        } catch (err) {
          safeObsError(err, { kind: 'bare-launcher.load', id });
          return false;
        } finally {
          setLoading(id, false);
        }
      }
      try {
        if (mode === 'panel') {
          autopilotCtrl.setOpen(!autopilotCtrl.open);
          if (!autopilotCtrl.active) activeAutopilotMode = null;
        } else {
          sendFlyModeIfNeeded(app);
          if (mode === 'cruise') {
            autopilotCtrl.setPreset('scenic');
          } else if (mode === 'tour') {
            autopilotCtrl.startScenicCircuit();
          } else if (mode === 'terrain-follow') {
            autopilotCtrl.setContourFollow(true);
            autopilotCtrl.setPreset('low-skim');
          } else if (mode === 'orbital-climb') {
            autopilotCtrl.startOrbitalClimb();
          }
          activeAutopilotMode = mode;
        }
      } catch (err) {
        safeObsError(err, { kind: 'bare-launcher.action', id });
        return false;
      }
      syncAutopilotUi();
      return true;
    }

    if (id === 'craft') {
      const requestedTier = safeLaunchOpts.craftTier;
      if (activeFlagNames.has('craft') && !craftHandles) {
        triggerExistingSelector('[data-panel="craft"] button');
        craftBarOpen = !craftBarOpen;
        syncCraftUi();
        return true;
      }
      if (!loaders.loadCraft && !craftHandles) {
        const { craftUiApi } = await import('../craft/bridge.ts');
        if (stopped) return false;
        const bridgedCraft = craftUiApi(app);
        if (typeof bridgedCraft.setCraftTier === 'function') {
          if (requestedTier !== undefined) {
            try {
              bridgedCraft.setCraftTier(requestedTier);
              currentCraftTier = requestedTier;
            } catch (err) {
              safeObsError(err, { kind: 'bare-launcher.action', id });
              return false;
            }
          } else {
            triggerExistingSelector('[data-panel="craft"] button');
            craftBarOpen = !craftBarOpen;
          }
          syncCraftUi();
          return true;
        }
      }
      const wasLoaded = Boolean(craftHandles);
      if (!craftHandles) {
        setLoading(id, true);
        const modelsPort =
          !loaders.loadCraft && !activeFlagNames.has('models')
            ? (safeOpts.openRenderPort?.('__arcwardModelsPort') ?? null)
            : null;
        try {
          const onTelemetry = (t: {
            readonly tier: CraftTier;
            readonly speedMps: number;
            readonly altAglM: number;
            readonly energy: number;
          }) => {
            if (stopped) return;
            currentCraftTier = t.tier;
            if (craftMetaEl) {
              const spd = Number.isFinite(t.speedMps) ? `${t.speedMps.toFixed(0)} m/s` : '0 m/s';
              const alt = Number.isFinite(t.altAglM) ? `${t.altAglM.toFixed(0)} m AGL` : '0 m AGL';
              const energy = Number.isFinite(t.energy) ? `${Math.round(t.energy * 100)}%` : '100%';
              craftMetaEl.textContent = `${t.tier.toUpperCase()} · ${spd} · ${alt} · Energy ${energy}`;
            }
            syncCraftUi();
          };
          const next = loaders.loadCraft
            ? await loaders.loadCraft(app, onTelemetry)
            : await defaultLoadCraft(app, onTelemetry, modelsPort);
          if (stopped) {
            next.stop();
            return false;
          }
          craftHandles = next;
          markLoaded(id);
        } catch (err) {
          closePortQuietly(modelsPort);
          safeObsError(err, { kind: 'bare-launcher.load', id });
          return false;
        } finally {
          setLoading(id, false);
        }
      }

      try {
        if (requestedTier !== undefined) {
          currentCraftTier = requestedTier;
          craftHandles.ctrl.setCraftTier(requestedTier);
          craftBarOpen = true;
        } else if (!wasLoaded || currentCraftTier === 'none') {
          // First click immediately mounts Flycycle so the player can fly a craft right away.
          currentCraftTier = 'flycycle';
          craftHandles.ctrl.setCraftTier('flycycle');
          craftBarOpen = true;
        } else {
          craftBarOpen = !craftBarOpen;
        }
      } catch (err) {
        safeObsError(err, { kind: 'bare-launcher.action', id });
        return false;
      }
      syncCraftUi();
      return true;
    }

    if (id === 'digging') {
      if (activeFlagNames.has('digging') && !diggingCtrl) {
        activeDockTool = 'digging';
        activeDockHint = BARE_TOOL_HINTS.digging;
        if (!triggerExistingSelector('.aw-digging-hud button')) {
          win?.dispatchEvent(
            new KeyboardEvent('keydown', { code: 'KeyQ', key: 'Q', shiftKey: true, bubbles: true }),
          );
        }
        syncDockUi();
        return true;
      }
      const wasLoaded = Boolean(diggingCtrl);
      if (!diggingCtrl) {
        setLoading(id, true);
        let port: MessagePort | null = null;
        let simPort: MessagePort | null = null;
        try {
          port = safeOpts.openRenderPort?.('__arcwardDiggingRenderPort') ?? null;
          simPort = safeOpts.openSimPort?.('__arcwardDiggingSimPort') ?? null;
          const load = loaders.loadDigging ?? defaultLoadDigging;
          const next = await load(app, port, simPort);
          port = null;
          simPort = null;
          if (stopped) {
            next.stop();
            return false;
          }
          diggingCtrl = next;
          markLoaded(id);
        } catch (err) {
          closePortQuietly(port);
          closePortQuietly(simPort);
          safeObsError(err, { kind: 'bare-launcher.load', id });
          return false;
        } finally {
          setLoading(id, false);
        }
      }
      try {
        const openNext =
          Boolean(launchOpts?.digImmediately) || !wasLoaded || !diggingCtrl.panelOpen;
        if (openNext) closeOtherDockTools('digging');
        diggingCtrl.setPanelOpen(openNext);
        if (launchOpts?.digImmediately) diggingCtrl.digAtView();
        activeDockTool = openNext ? 'digging' : null;
        activeDockHint = openNext ? BARE_TOOL_HINTS.digging : '';
      } catch (err) {
        safeObsError(err, { kind: 'bare-launcher.action', id });
        return false;
      }
      syncDockUi();
      return true;
    }

    if (id === 'world-markings') {
      if (activeFlagNames.has('world-markings') && !markingsCtrl) {
        closeOtherDockTools('world-markings');
        activeDockTool = 'world-markings';
        activeDockHint = BARE_TOOL_HINTS['world-markings'];
        if (!triggerExistingSelector('[data-panel="world-markings"] button')) {
          win?.dispatchEvent(
            new KeyboardEvent('keydown', { code: 'KeyX', key: 'x', bubbles: true }),
          );
        }
        syncDockUi();
        return true;
      }
      if (!markingsCtrl) {
        setLoading(id, true);
        let port: MessagePort | null = null;
        try {
          port = safeOpts.openRenderPort?.('__arcwardWorldMarkingsPort') ?? null;
          const load = loaders.loadWorldMarkings ?? defaultLoadWorldMarkings;
          const next = await load(app, port);
          port = null;
          if (stopped) {
            next.stop();
            return false;
          }
          markingsCtrl = next;
          markLoaded(id);
        } catch (err) {
          closePortQuietly(port);
          safeObsError(err, { kind: 'bare-launcher.load', id });
          return false;
        } finally {
          setLoading(id, false);
        }
      }
      closeOtherDockTools('world-markings');
      try {
        markingsCtrl.toggleKit();
      } catch (err) {
        safeObsError(err, { kind: 'bare-launcher.action', id });
        return false;
      }
      activeDockTool = 'world-markings';
      activeDockHint = BARE_TOOL_HINTS['world-markings'];
      syncDockUi();
      return true;
    }

    // id === 'building'
    if (activeFlagNames.has('building') && !buildingCtrl) {
      activeDockTool = 'building';
      activeDockHint = BARE_TOOL_HINTS.building;
      if (!triggerExistingSelector('[data-panel="building"] button')) {
        win?.dispatchEvent(
          new KeyboardEvent('keydown', { code: 'KeyB', key: 'B', shiftKey: true, bubbles: true }),
        );
      }
      syncDockUi();
      return true;
    }
    const wasLoaded = Boolean(buildingCtrl);
    if (!buildingCtrl) {
      setLoading(id, true);
      let port: MessagePort | null = null;
      try {
        port = safeOpts.openRenderPort?.('__arcwardBuildingRenderPort') ?? null;
        const load = loaders.loadBuilding ?? defaultLoadBuilding;
        const next = await load(app, port);
        port = null;
        if (stopped) {
          next.stop();
          return false;
        }
        buildingCtrl = next;
        markLoaded(id);
      } catch (err) {
        closePortQuietly(port);
        safeObsError(err, { kind: 'bare-launcher.load', id });
        return false;
      } finally {
        setLoading(id, false);
      }
    }
    try {
      const openNext = wasLoaded ? !buildingCtrl.panelOpen : true;
      if (openNext) closeOtherDockTools('building');
      buildingCtrl.setPanelOpen(openNext);
      activeDockTool = openNext ? 'building' : null;
      activeDockHint = openNext ? BARE_TOOL_HINTS.building : '';
    } catch (err) {
      safeObsError(err, { kind: 'bare-launcher.action', id });
      return false;
    }
    syncDockUi();
    return true;
  };

  const launch = (id: BareLauncherId, launchOpts?: LaunchOptions): Promise<boolean> => {
    const existing = inflight.get(id);
    if (existing) return existing;
    const p = runLaunch(id, launchOpts).finally(() => {
      if (inflight.get(id) === p) inflight.delete(id);
    });
    inflight.set(id, p);
    return p;
  };

  const makeBtn = (
    targetDoc: Document,
    label: string,
    attrs: Record<string, string>,
    onClick: (ev: MouseEvent) => void,
  ): HTMLButtonElement => {
    const btn = targetDoc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-bare-btn';
    btn.textContent = label;
    for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v);
    btn.addEventListener('click', (ev) => {
      if (stopped) return;
      if (ev.detail > 0) btn.blur();
      onClick(ev);
    });
    return btn;
  };

  const mountIntoUi = (): boolean => {
    if (stopped || !doc || typeof doc.querySelector !== 'function') return false;

    const modePanel = doc.querySelector<HTMLElement>('.aw-panel.aw-p-mode');
    if (modePanel) {
      // 1. Flying Craft button right beside Walk | Fly inside the Movement row.
      if (!craftToggleBtn) {
        const moveRow = modePanel.querySelector<HTMLElement>('.aw-row[aria-label="Movement"]');
        if (moveRow) {
          craftToggleBtn = makeBtn(
            doc,
            'Craft',
            {
              'data-aw-launcher': 'craft',
              'data-aw-kind': 'toggle',
              'aria-pressed': 'false',
              'aria-expanded': 'false',
              title: 'Personal Craft — Suit, Flycycle & Ship (lazy-loaded)',
            },
            () => {
              void launch('craft');
            },
          );
          const readout = moveRow.querySelector('.aw-mode-readout');
          if (readout) moveRow.insertBefore(craftToggleBtn, readout);
          else moveRow.append(craftToggleBtn);
        }
      }

      if (!craftBarEl) {
        craftBarEl = doc.createElement('div');
        craftBarEl.className = 'aw-bare-craft-bar';
        craftBarEl.dataset.role = 'bare-craft-bar';
        craftBarEl.hidden = true;

        const row = doc.createElement('div');
        row.className = 'aw-bare-craft-row';
        row.setAttribute('role', 'radiogroup');
        row.setAttribute('aria-label', 'Personal craft tier');

        for (const item of CRAFT_TIER_LIST) {
          const btn = makeBtn(
            doc,
            item.label,
            {
              role: 'radio',
              'data-aw-craft-tier': item.tier,
              'data-aw-kind': 'choice',
              'aria-checked': String(item.tier === currentCraftTier),
              title: `Switch personal craft to ${item.label}`,
            },
            () => {
              void launch('craft', { craftTier: item.tier });
            },
          );
          craftTierBtns.set(item.tier, btn);
          row.append(btn);
        }
        ensureRadioWiring(() => {
          if (stopped || !craftBarEl || craftTierRg) return;
          craftTierRg =
            wireRadioFn?.(row, {
              buttons: [...craftTierBtns.values()],
              label: 'Personal craft tier',
            }) ?? null;
          syncCraftUi();
        });

        craftMetaEl = doc.createElement('span');
        craftMetaEl.className = 'aw-bare-craft-meta';
        craftMetaEl.textContent = 'Select Suit, Flycycle, or Ship to launch';

        const hint = doc.createElement('p');
        hint.className = 'aw-bare-craft-hint';
        hint.textContent = BARE_TOOL_HINTS.craft;

        craftBarEl.append(row, craftMetaEl, hint);
        const flyTools = modePanel.querySelector('[data-role="fly-tools"]');
        if (flyTools) modePanel.insertBefore(craftBarEl, flyTools);
        else modePanel.append(craftBarEl);
        syncCraftUi();
      }

      // 2. Autopilot button + 1-click modes directly inside the bare-`/` Fly bar.
      if (!autopilotGroupEl) {
        const flyTools = modePanel.querySelector<HTMLElement>('[data-role="fly-tools"]');
        if (flyTools) {
          autopilotGroupEl = doc.createElement('div');
          autopilotGroupEl.className = 'aw-fly-group aw-bare-autopilot-group';
          autopilotGroupEl.dataset.awLauncherGroup = 'autopilot';

          const labelEl = doc.createElement('span');
          labelEl.className = 'aw-fly-label';
          labelEl.textContent = 'Pilot';

          const chips = doc.createElement('div');
          chips.className = 'aw-fly-chips';
          chips.setAttribute('role', 'group');
          chips.setAttribute('aria-label', 'Flight autopilot');

          autopilotToggleBtn = makeBtn(
            doc,
            'Autopilot',
            {
              'data-aw-launcher': 'flight-autopilot',
              'data-aw-kind': 'toggle',
              'aria-pressed': 'false',
              title: 'Open Flight Autopilot controls (lazy-loaded)',
            },
            () => {
              void launch('flight-autopilot', { autopilotMode: 'panel' });
            },
          );
          chips.append(autopilotToggleBtn);

          const modeRadioGroupEl = doc.createElement('div');
          modeRadioGroupEl.className = 'aw-bare-pilot-radios';
          modeRadioGroupEl.setAttribute('role', 'radiogroup');
          modeRadioGroupEl.setAttribute('aria-label', 'Flight autopilot mode');

          for (const quick of AUTOPILOT_QUICK_MODES) {
            const btn = makeBtn(
              doc,
              quick.label,
              {
                role: 'radio',
                'data-aw-autopilot-mode': quick.mode,
                'data-aw-kind': 'choice',
                'aria-checked': 'false',
                title: quick.title,
              },
              () => {
                void launch('flight-autopilot', { autopilotMode: quick.mode });
              },
            );
            autopilotModeBtns.set(quick.mode, btn);
            modeRadioGroupEl.append(btn);
          }
          chips.append(modeRadioGroupEl);
          ensureRadioWiring(() => {
            if (stopped || autopilotRg) return;
            autopilotRg =
              wireRadioFn?.(modeRadioGroupEl, {
                buttons: [...autopilotModeBtns.values()],
                label: 'Flight autopilot mode',
              }) ?? null;
            syncAutopilotUi();
          });

          pilotHintEl = doc.createElement('p');
          pilotHintEl.className = 'aw-bare-pilot-hint';
          pilotHintEl.textContent = BARE_TOOL_HINTS['flight-autopilot'];
          pilotHintEl.hidden = true;

          autopilotGroupEl.append(labelEl, chips, pilotHintEl);
          flyTools.append(autopilotGroupEl);
          syncAutopilotUi();
        }
      }
    }

    // 3. Dig, Draw & Build quick-launch strip + 1-line inline usage hint directly inside Tool Dock.
    const dockPanel = doc.querySelector<HTMLElement>('.aw-panel.aw-p-tool-dock');
    const dockOpenBtn = dockPanel?.querySelector<HTMLElement>('.aw-tooldock-open') ?? null;
    if (dockPanel && dockOpenBtn && !dockStripEl) {
      dockStripEl = doc.createElement('div');
      dockStripEl.className = 'aw-bare-dock-strip';
      dockStripEl.setAttribute('role', 'radiogroup');
      dockStripEl.setAttribute('aria-label', 'World tools');

      for (const tool of DOCK_TOOLS) {
        const btn = makeBtn(
          doc,
          tool.label,
          {
            role: 'radio',
            'data-aw-launcher': tool.id,
            // One tool at a time (#4828, #4843): a single-choice radiogroup, and picking
            // one puts the other away (see closeOtherDockTools).
            'data-aw-kind': 'choice',
            'aria-checked': 'false',
            title: tool.title,
          },
          () => {
            void launch(tool.id);
          },
        );
        dockToolBtns.set(tool.id, btn);
        dockStripEl.append(btn);
      }

      const dockStripRef = dockStripEl;
      ensureRadioWiring(() => {
        if (stopped || dockRg) return;
        dockRg =
          wireRadioFn?.(dockStripRef, {
            buttons: [...dockToolBtns.values()],
            label: 'World tools',
          }) ?? null;
        syncDockUi();
      });

      dockHintEl = doc.createElement('p');
      dockHintEl.className = 'aw-bare-dock-hint';
      dockHintEl.setAttribute('role', 'status');
      dockHintEl.setAttribute('aria-live', 'polite');
      dockHintEl.hidden = true;

      dockPanel.append(dockStripEl, dockHintEl);
      syncDockUi();
    }

    return Boolean(craftToggleBtn && autopilotGroupEl && dockStripEl);
  };

  const onCaptureEscape = (ev: KeyboardEvent): void => {
    if (
      stopped ||
      ev.key !== 'Escape' ||
      ev.defaultPrevented ||
      ev.repeat ||
      ev.isComposing ||
      ev.keyCode === 229 ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.shiftKey
    ) {
      return;
    }
    let rawTarget: EventTarget | null = ev.target;
    if (typeof ev.composedPath === 'function') {
      try {
        rawTarget = (ev.composedPath()[0] as EventTarget | undefined) ?? ev.target;
      } catch {
        rawTarget = ev.target;
      }
    }
    if (isEditableKeyTarget(rawTarget, doc ?? NO_ACTIVE_DOC)) return;
    if (doc && hasOpenModalDialog(doc)) return;
    if (craftBarOpen) {
      ev.preventDefault();
      ev.stopPropagation();
      craftBarOpen = false;
      syncCraftUi();
    }
  };
  const onDigHotkey = (ev: KeyboardEvent): void => {
    if (stopped || diggingCtrl || activeFlagNames.has('digging')) return;
    if (Array.isArray(app?.flags) && app.flags.length > 0 && !app.flags.includes('digging')) return;
    if (shouldIgnoreDiggingHotkey(ev, doc ?? NO_ACTIVE_DOC)) return;
    ev.preventDefault();
    void launch('digging', { digImmediately: !ev.shiftKey });
  };
  win?.addEventListener('keydown', onCaptureEscape as EventListener, true);
  win?.addEventListener('keydown', onDigHotkey as EventListener);

  let offRingChange: (() => void) | undefined;
  if (typeof app?.onRingChange === 'function') {
    try {
      offRingChange = app.onRingChange(() => {
        if (stopped) return;
        currentCraftTier = 'none';
        activeAutopilotMode = null;
        activeDockTool = null;
        activeDockHint = '';
        syncCraftUi();
        syncAutopilotUi();
        syncDockUi();
      });
    } catch {
      offRingChange = undefined;
    }
  }

  if (injectDomUi && !mountIntoUi() && doc && typeof MutationObserver !== 'undefined') {
    const root = doc.getElementById('arcward-ui') ?? doc.body ?? doc.documentElement;
    if (root) {
      observer = new MutationObserver(() => {
        if (mountIntoUi() && observer) {
          observer.disconnect();
          observer = null;
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }
  }

  return {
    loaded,
    launch,
    isLoaded(id: BareLauncherId): boolean {
      return loaded.has(id);
    },
    getActiveHint(): string {
      return activeDockHint;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        win?.removeEventListener('keydown', onCaptureEscape as EventListener, true);
        win?.removeEventListener('keydown', onDigHotkey as EventListener);
      } catch {
        // Ignore listener removal errors during teardown.
      }
      try {
        offRingChange?.();
      } catch {
        // Ignore ring-change teardown errors.
      }
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // Ignore MutationObserver disconnect errors.
        }
        observer = null;
      }
      for (const fn of [
        () => autopilotCtrl?.stop(),
        () => craftHandles?.stop(),
        () => diggingCtrl?.stop(),
        () => markingsCtrl?.stop(),
        () => buildingCtrl?.stop(),
      ]) {
        try {
          fn();
        } catch {
          // Isolate teardown errors across lazily loaded controllers.
        }
      }
      autopilotCtrl = null;
      craftHandles = null;
      diggingCtrl = null;
      markingsCtrl = null;
      buildingCtrl = null;

      pendingRadioGroups.length = 0;
      wireRadioFn = null;
      craftTierRg?.destroy();
      craftTierRg = null;
      autopilotRg?.destroy();
      autopilotRg = null;
      dockRg?.destroy();
      dockRg = null;

      craftToggleBtn?.remove();
      craftToggleBtn = null;
      craftBarEl?.remove();
      craftBarEl = null;
      craftMetaEl = null;
      craftTierBtns.clear();
      autopilotGroupEl?.remove();
      autopilotGroupEl = null;
      autopilotToggleBtn = null;
      pilotHintEl = null;
      autopilotModeBtns.clear();
      dockStripEl?.remove();
      dockStripEl = null;
      dockHintEl?.remove();
      dockHintEl = null;
      dockToolBtns.clear();

      if (styleAcquired && doc) {
        styleAcquired = false;
        releaseBareLauncherStyle(doc);
      }
    },
  };
}
