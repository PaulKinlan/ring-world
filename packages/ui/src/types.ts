import type {
  AtlasEntry,
  AtlasSnapshot,
  CraftTelemetry,
  CraftTier,
  ObsRecord,
  Quality,
  QualityPreset,
  RingClass,
  RingPos,
  SurveyResult,
  ViewState,
  WorldAddress,
} from '@arcward/core';
import type { SetWaypointInput } from './panels/atlas/helpers.ts';

export type { CraftTelemetry as UiCraftState, CraftTier };

/** A ring class the picker offers: `id` is the class id, `name` how it is shown. */
/** One closed-cylinder habitat the ring picker can switch the live world to (design 36). */
export interface UiHabitatChoice {
  readonly id: string;
  readonly name: string;
}

/** The closed-cylinder habitats offered next to the ring classes, and the live switch. */
export interface UiHabitats {
  readonly choices: readonly UiHabitatChoice[];
  /** The id in `choices` of the habitat the world is in now. */
  current(): string;
  /** Switches the live world to the habitat `id` (one of `choices`). */
  select(id: string): void;
}

export interface UiPreset {
  id: RingClass;
  name: string;
}

/** A jumpable local-day spectacle bookmark shown in the Time panel (#176). */
export interface UiSpectacle {
  readonly kind: 'dawn' | 'dusk' | 'eclipse';
  readonly label: string;
  /** Target local day fraction in [0, 1), typically ~20 s before optical contact. */
  readonly dayFraction: number;
  /** Lead time in game seconds before optical contact (for accessible button copy). */
  readonly leadS?: number;
}

/** The facts the ring picker shows. `app-shell` fills them from the ring spec. */
export interface UiRing {
  /** Normalised ring name, as in the address. */
  name: string;
  ringClass: RingClass;
  radiusM: number;
  widthM: number;
  /** Local day length in seconds (from `light`, so it holds for every light scheme). */
  dayLengthS: number;
  gravityG: number;
  /** Quantised circumference in metres, when available (for exact `s = 0` waypoint wrap). */
  circumferenceM?: number;
  /** Total addressable sectors on the ring, for the atlas counter (design 20). */
  totalSectors?: number;
  /** Scheme-resolved dramatic lighting moments (dawn, dusk, eclipse / archlight / nightfall, #176). */
  spectacles?: readonly UiSpectacle[];
}

/** What the overlay shows. `app-shell` sends changes with `UiHandle.update`. */
export interface UiState {
  ring: UiRing;
  /** The current world address, kept up to date from sim's `view` messages. */
  address: WorldAddress;
  /** Fraction through the local day at the player, 0..1. */
  dayFraction: number;
  /** Game seconds per real second; 0 is paused. */
  timeScale: number;
  mode: 'walk' | 'fly';
  /** The last survey answer from sim, for the `survey-readout` panel; null before any. */
  survey: SurveyResult | null;
  /** Latest synced atlas snapshot for the active ring (`?flags=ui-atlas-and-waypoints`). */
  atlas?: AtlasSnapshot | null;
  /** Most recent newly recorded discovery from sim, for the 4-second discovery toast. */
  latestDiscovery?: AtlasEntry | null;
  /** Current player altitude above the ring floor in metres, from sim's `view` messages (#250). */
  altitudeM?: number;
  /** Current player speed in m/s derived from consecutive `view` messages (#250). */
  speedMps?: number;
  /** Last explicitly chosen fly speed exponent (`log10` m/s), cleared after manual wheel/key steps (#250). */
  flySpeedLog10?: number | undefined;
  /** Normalized scene luminance in 0..1 for adaptive panel scrim opacity (#166). */
  sceneLuminance?: number;
  /** Personal craft tier & flight telemetry when `?flags=craft` is active (#331). */
  craft?: CraftTelemetry | null;
  /** Active four-tier quality preset when `?flags=four-tier-quality` is active (#4603). */
  qualityPreset?: QualityPreset;
  /** Optional azimuth bearing (degrees, `0 = +s` Spinward, `90 = +u` Rim) for the compass pip (#6306). */
  targetBearingDeg?: number | null;
  /** Optional short label describing the active compass bearing pip target (#6306). */
  targetLabel?: string;
}

/** Quick debug transport hops offered by the mode panel while flying. */
export type DebugHopKind =
  | 'ground'
  | 'up-200m'
  | 'ridge-2km'
  | 'up-5km'
  | 'orbit-50km'
  | 'fwd-10km'
  | 'fwd-500km';

/** Optional hosted build metadata surfaced in the bare-`/` `?` Help & Controls modal (#5333). */
export interface UiBuildInfo {
  readonly commit?: string;
  readonly shortCommit?: string;
  readonly commitUrl?: string;
  readonly healthUrl?: string;
  readonly builtAt?: string;
}

export interface ShareScreenshotResult {
  readonly outcome: 'shared-file' | 'shared-link' | 'downloaded' | 'cancelled';
  readonly filename: string;
  readonly url: string;
  readonly copiedUrl?: boolean;
}

export interface ShareLiveLocationResult {
  readonly outcome: 'shared' | 'copied' | 'fallback' | 'cancelled';
  readonly url: string;
  readonly liveSyncActivated: boolean;
}

/**
 * Everything the overlay needs from the game. The overlay never talks to workers: every
 * action is a callback that `app-shell` turns into a message (sim `setTimeScale`,
 * `setTime`, `setMode`) or a navigation.
 */
export interface UiApi {
  /** The ring classes to offer, from `content.ringClasses`. An open list. */
  presets: readonly UiPreset[];
  initial: UiState;
  /** Development build: shows the errors panel and opens the HUD on start. */
  dev: boolean;
  /** Optional hosted build commit metadata displayed in the `?` Help modal footer. */
  readonly buildInfo?: UiBuildInfo;
  /** Sim `setTimeScale`. 0 pauses. */
  setTimeScale(x: number): void;
  /** Jump to this fraction of the local day; `app-shell` turns it into sim `setTime`. */
  setTimeOfDay(fraction: number): void;
  /** Sim `setMode`. */
  setMode(mode: 'walk' | 'fly'): void;
  /** Jump fly speed to `10 ** log10` m/s (0 = 1 m/s .. 6 = 1,000 km/s). */
  setFlySpeedLog10?(log10: number): void;
  /** Step fly speed down (`-1` = /10) or up (`1` = 10x) relative to sim's current speed (#250). */
  adjustFlySpeedDecade?(delta: -1 | 1): void;
  /** Trigger a quick debug transport hop (ground landing, altitude jump, or spinward hop). */
  debugHop?(kind: DebugHopKind): void;
  /** Go to a world path such as `/r/name?class=x`. Default: `location.assign`. */
  navigate?(path: string): void;
  /** Closed-cylinder habitats (Closed Cylinder, Banded Cylinder, Topopolis) offered in the ring picker. */
  habitats?: UiHabitats;
  /** Hot-swap the active ring class preset in place without reloading (#179). Falls back to `navigate` when omitted. */
  switchPreset?(ringClass: RingClass, opts: { preserveView: boolean }): void;
  /** Random numbers for new world names. Default: `Math.random`. */
  random?(): number;
  /** Writes the share link. Default: `navigator.clipboard.writeText`. */
  copyText?(text: string): Promise<void>;
  /** Captures a PNG screenshot from the live WebGPU canvas and invokes Web Share / download fallback. */
  shareScreenshot?(address: WorldAddress): Promise<ShareScreenshotResult>;
  /** Activates live `/w/` multiplayer sync at the exact current location and shares/copies the join URL. */
  shareLiveLocation?(address: WorldAddress): Promise<ShareLiveLocationResult>;
  /** Origin for share links. Default: `location.origin`. */
  origin?: string;
  /** Whether telemetry is currently on. Default: `@arcward/obs` `telemetryEnabled()`. */
  telemetry?: boolean;
  /** Global Privacy Control override for tests. Default: `navigator.globalPrivacyControl`. */
  gpc?: boolean;
  /**
   * Called when the player turns telemetry off or on. Default: calls `obs.setTelemetry(on)`
   * and reloads the page (`reload`) so both `obs` and `Reporting-Endpoints` update together.
   */
  setTelemetryConsent?(on: boolean): void;
  /** Reloads the page after telemetry consent changes. Default: `() => location.reload()`. */
  reload?(): void;
  /** Fresh start vs shared link arrival for onboarding hints (31). */
  arrival?: 'fresh' | 'shared';
  /** Persistence for dismissed notices and hints. Default: guarded `localStorage`. */
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  /** Whether aim reticle should show (explore pointer-lock). Default: `document.pointerLockElement !== null`. */
  isAiming?(): boolean;
  /** Whether pointer lock is currently active (dims panels and shows lock hint). Default: `document.pointerLockElement !== null`. */
  isPointerLocked?(): boolean;
  /** Programmatically release pointer lock when a panel hotkey opens UI. Default: `document.exitPointerLock()`. */
  exitPointerLock?(): void;
  /**
   * Releases any in-flight game input (held keys, drag/touch look, touch stick, virtual
   * buttons) before an overlay takes focus, so nothing stays stuck while UI is open.
   */
  releaseGameInput?(): void;
  /** Show the auto-fading pointer-lock cursor hint. Default: true except when `?benchShot=1`. */
  showLockHint?: boolean;
  /**
   * Press or release a game button from the on-screen touch controls (task
   * `input-touch-and-drag-look`). The touch-controls panel shows only when this is given.
   */
  setVirtualAction?(action: UiVirtualAction, down: boolean): void;
  /** Tells the reticle when aiming starts or stops without pointer lock (drag or touch look). */
  subscribeAiming?(listener: (aiming: boolean) => void): () => void;
  /** Where the floating move stick is, so the touch-controls panel can draw it. */
  subscribeTouchStick?(listener: (stick: UiTouchStick) => void): () => void;
  /**
   * Allow the phone layout (task `ui-mobile-layout`): on a coarse pointer with a short side
   * under 500 CSS px, panels fold behind one Menu button and the thumb zones stay clear.
   * Default false, which leaves the laptop layout exactly as it is.
   */
  mobileLayout?: boolean;
  /**
   * Enable the explore-loop panels (task `ui-atlas-and-waypoints`, #473): named survey
   * readout + Mark action, projected waypoint markers, discovery toast and virtualised atlas.
   * Defaults to true only when `state.address.flags` includes `'ui-atlas-and-waypoints'`.
   */
  explore?: boolean;
  /** Sim `setWaypoint`: mark a notable feature or bare ring position. */
  setWaypoint?(waypoint: SetWaypointInput): void;
  /** Sim `clearWaypoint`: remove an active waypoint by id. */
  clearWaypoint?(id: number): void;
  /** Reads the latest sim view snapshot into `out` (returns false when unavailable). */
  readViewSnapshot?(out: ViewState): boolean;
  /** Optional exact hit position override for marking the active survey result. */
  getSurveyHitPos?(survey: SurveyResult): RingPos | null;
  /** Reads the active offscreen render quality tier and backing resolution (#300). */
  getQualityInfo?(): UiQualityInfo;
  /** Subscribes to runtime quality tier and backing-resolution updates (#300). */
  subscribeQuality?(listener: (info: UiQualityInfo) => void): () => void;
  /** Switches the active render quality tier (`'low'` or `'high'`) without reloading (#300). */
  setQuality?(quality: Quality): void;
  /** Switches the active 4-tier quality preset (`'low'|'medium'|'high'|'ultra'`) when enabled (#4603). */
  setQualityPreset?(preset: QualityPreset): void;
  /** Sends a remote relay repair command for Scheme C artificial-light segment `0..23` (#264). */
  repairArtificialSegment?(segmentIndex: number): void;
  /** Switches active personal craft tier (`none`, `suit`, `flycycle`, `ship`) behind `?flags=craft` (#331). */
  setCraftTier?(tier: CraftTier): void;
  /** Updates craft motion-comfort roll attenuation behind `?flags=craft` (#331). */
  setCraftReducedMotion?(reducedMotion: boolean): void;
  /** Exports a JSON/object performance + device diagnostic snapshot for Options (#4575). */
  getPerformanceReport?(): string | Record<string, unknown>;
  /** Toggles the compact corner FPS readout & expandable GPU profiler HUD (#4604). */
  setPerfHud?(enabled: boolean): void;
}

/** Active offscreen render quality tier and backing pixel dimensions for `perf-hud` (#300). */
export interface UiQualityInfo {
  readonly quality: Quality;
  readonly preset?: QualityPreset;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
}

/** Buttons the on-screen touch controls press (the same names as `@arcward/input`'s). */
export type UiVirtualAction = 'survey' | 'jump' | 'flyToggle' | 'crouch' | 'run';

/** The floating move stick, in viewport CSS px. */
export interface UiTouchStick {
  readonly active: boolean;
  readonly originX: number;
  readonly originY: number;
  readonly x: number;
  readonly y: number;
  readonly radiusPx: number;
  /** True while the thumb is pushed past the outer auto-sprint threshold. */
  readonly sprinting?: boolean;
}

export interface UiHandle {
  /** Changes what the overlay shows. Cheap: the DOM catches up at most 4 times a second. */
  update(change: Partial<UiState>): void;
  /** Add to the obs hub with `hub.addSink(handle.sink)`; feeds the HUD and errors panel. */
  readonly sink: {
    readonly name: string;
    write(records: readonly ObsRecord[]): void;
  };
  /** Shows or hides the performance HUD (also the backquote key). */
  toggleHud(show?: boolean): void;
  /** Hides or restores the overlay into a compact restore pill (also the H key). */
  toggleCleanView?(clean?: boolean): void;
  /** Applies pending changes to the DOM now. For tests and screenshots. */
  flush(): void;
  destroy(): void;
}

/** Where on screen a panel sits. */
export type PanelArea = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** What a panel gets when it mounts. */
export interface PanelContext {
  api: UiApi;
  /** The current state. Read it in `render`; do not keep parts of it. */
  readonly state: UiState;
  /** The panel's own element, already in the overlay. */
  el: HTMLElement;
  /** Shows a short message that screen readers announce. */
  toast(text: string): void;
  /** Asks for `render` at the next DOM update (at most 4 a second). */
  invalidate(): void;
  /** Changes the shared state at once (as `UiHandle.update`), e.g. after the player acts. */
  set(change: Partial<UiState>): void;
}

export interface PanelInstance {
  /**
   * Updates the DOM. Called at most 4 times a second, only after a change. `changed` names
   * the state that changed; it is empty on the first render, after `invalidate`, and when
   * the panel is shown again, so render everything then.
   */
  render?(changed: ReadonlySet<keyof UiState>): void;
  /** obs records as they arrive. Keep it cheap: store, then `invalidate`. */
  records?(records: readonly ObsRecord[]): void;
  /** For panels with their own visibility (the HUD). */
  setVisible?(show: boolean): void;
  destroy?(): void;
}

/**
 * One panel: `panels/<name>/panel.ts` default-exports one of these. Panels are found by
 * folder scan, so adding one edits no list (09).
 */
export interface Panel {
  id: string;
  area: PanelArea;
  /** Order inside its area, lowest first. */
  order: number;
  /** Shown only in development builds. */
  devOnly?: boolean;
  /** Starts hidden; the HUD key shows it. */
  toggled?: boolean;
  mount(ctx: PanelContext): PanelInstance;
}
