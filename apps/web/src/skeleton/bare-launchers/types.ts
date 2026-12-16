// Shared constants, public interfaces, and internal runtime state for `skeleton/bare-launchers.ts`.
import type { CraftTier } from '@arcward/core';
import type { RadioGroupHandle } from '@arcward/ui';
import type { App } from '../../app.ts';
import type { BuildingBridgeController } from '../../building/boot.ts';
import type { CraftController } from '../../craft/controller.ts';
import type { DiggingController } from '../../digging/boot.ts';
import type { FlightAutopilotController } from '../../flight-autopilot/boot.ts';
import type { WorldMarkingsController } from '../../world-markings/boot.ts';
import {
  BARE_ROOT_LAZY_WORKER_FLAGS,
  type BareAutopilotQuickMode,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
} from '../bare-launcher-flags.ts';

export {
  BARE_ROOT_LAZY_WORKER_FLAGS,
  type BareAutopilotQuickMode,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
};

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

export const CRAFT_TIER_LIST: readonly { readonly tier: CraftTier; readonly label: string }[] = [
  { tier: 'none', label: 'Foot' },
  { tier: 'suit', label: 'Suit' },
  { tier: 'flycycle', label: 'Flycycle' },
  { tier: 'ship', label: 'Ship' },
];

export const AUTOPILOT_QUICK_MODES: readonly {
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

export type BareDockToolId = 'digging' | 'world-markings' | 'building';

export const DOCK_TOOLS: readonly {
  readonly id: BareDockToolId;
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

export interface CraftRuntimeHandles {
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

export interface BareLauncherStyleHooks {
  readonly acquireStyle: (doc: Document) => void;
  readonly releaseStyle: (doc: Document) => void;
}

export interface BareLauncherRuntimeState {
  stopped: boolean;
  readonly loaded: Set<BareLauncherId>;
  readonly inflight: Map<BareLauncherId, Promise<boolean>>;
  autopilotCtrl: FlightAutopilotController | null;
  craftHandles: CraftRuntimeHandles | null;
  diggingCtrl: DiggingController | null;
  markingsCtrl: WorldMarkingsController | null;
  buildingCtrl: BuildingBridgeController | null;
  currentCraftTier: CraftTier;
  craftBarOpen: boolean;
  activeAutopilotMode: BareAutopilotQuickMode | null;
  activeDockHint: string;
  activeDockTool: BareDockToolId | null;
  craftToggleBtn: HTMLButtonElement | null;
  craftBarEl: HTMLDivElement | null;
  craftMetaEl: HTMLSpanElement | null;
  readonly craftTierBtns: Map<CraftTier, HTMLButtonElement>;
  craftTierRg: RadioGroupHandle<HTMLButtonElement> | null;
  autopilotGroupEl: HTMLDivElement | null;
  autopilotToggleBtn: HTMLButtonElement | null;
  pilotHintEl: HTMLParagraphElement | null;
  readonly autopilotModeBtns: Map<Exclude<BareAutopilotQuickMode, 'panel'>, HTMLButtonElement>;
  autopilotRg: RadioGroupHandle<HTMLButtonElement> | null;
  dockStripEl: HTMLDivElement | null;
  dockHintEl: HTMLParagraphElement | null;
  readonly dockToolBtns: Map<BareDockToolId, HTMLButtonElement>;
  dockRg: RadioGroupHandle<HTMLButtonElement> | null;
}
