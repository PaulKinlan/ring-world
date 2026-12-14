// Shared types and constants for M5 Survival in the page (`?flags=survival`, #5967, Design 75).
import type { RingPos, RingSpec } from '@arcward/core';
import type {
  CampRecord,
  CampWorldSnapshot,
  DeathCause,
  DroppedPack,
  DroppedPackWorldSnapshot,
  InventoryHudDetail,
  SurvivalHudDetail,
  SurvivalLadderProgress,
} from '@arcward/sim';
import type { DangerCause, DangerRating, SurvivalProfile } from '@arcward/worldgen';
import type { App } from '../app.ts';
import type { CreateSurvivalAudioBridgeOptions, SurvivalAudioBridge } from './audio.ts';

/** Default HUD & survival poll cadence (2 Hz — calm pacing, tab-hidden pauses time). */
export const SURVIVAL_POLL_MS = 500;
/** Collision-free shortcut toggling both survival UI and pack HUD (`Alt+Shift+B`, `?flags=survival`). */
export const SURVIVAL_TOGGLE_KEY = 'KeyB';
/** Collision-free shortcut opening/closing Check yourself & Camp menu (`Alt+Shift+V`). */
export const SURVIVAL_CHECK_KEY = 'KeyV';

export const SURVIVAL_SAVE_PREFIX = 'arcward.survival.save.v1.';
export const SURVIVAL_PREFS_KEY = 'arcward.survival.prefs.v1';
export const MAX_SURVIVAL_STORAGE_BYTES = 262_144;

export type SurvivalPlayMode = 'explore' | 'survival';
export type SurvivalHintId = 'check-yourself' | 'make-camp' | 'danger-rating';

export interface SurvivalHintsSeen {
  'check-yourself': boolean;
  'make-camp': boolean;
  'danger-rating': boolean;
}

export interface SurvivalPreferences {
  readonly alwaysMeters: boolean;
  readonly screenCuesEnabled: boolean;
  readonly newRingMode: SurvivalPlayMode;
  readonly hintsSeen: Readonly<SurvivalHintsSeen>;
}

export interface SurvivalSharedSwitchState {
  readonly isSharedWorld: boolean;
  readonly activeMode: SurvivalPlayMode;
  readonly pendingMode: SurvivalPlayMode | null;
}

export interface SurvivalStopSuggestion {
  readonly isNight: boolean;
  readonly insideCamp: boolean;
  readonly campLabel: string | null;
  readonly timeToDawnS: number;
  readonly formattedDawn: string;
  readonly message: string;
}

export interface SurvivalSurveyDangerReadout {
  readonly sector: string;
  readonly rating: DangerRating;
  readonly cause: DangerCause;
  readonly label: string;
  readonly lensDetail: string | null;
}

export interface SurvivalPackMarkerReadout {
  readonly packId: string;
  readonly pos: RingPos;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly relativeAzimuthDeg: number;
  readonly label: string;
}

export interface SurvivalDeathSummary {
  readonly diedCount: number;
  readonly lastCause: DeathCause | null;
  readonly lastWakeLabel: string;
  readonly droppedPack: DroppedPack | null;
}

export interface SurvivalSaveSnapshot {
  readonly v: 1;
  readonly scopeKey: string;
  readonly ringKey: string;
  readonly shared: boolean;
  readonly ownerId: string;
  readonly activeMode: SurvivalPlayMode;
  readonly pendingMode: SurvivalPlayMode | null;
  readonly savedAtMs: number;
  readonly elapsedPlayS: number;
  readonly arrivalPos: RingPos | null;
  readonly playerPos: RingPos | null;
  readonly survival: {
    readonly hydration: number;
    readonly nutrition: number;
    readonly warmth: number;
    readonly air: number;
    readonly health: number;
    readonly wetness: number;
    readonly respawnCount: number;
    readonly needsRespawn: boolean;
  };
  readonly pack: unknown;
  readonly camps: CampWorldSnapshot;
  readonly death: DroppedPackWorldSnapshot;
  readonly ladder: {
    readonly reached: number;
    readonly arrivalGranted: boolean;
    readonly everRepaired: boolean;
    readonly repairedStations: readonly string[];
    readonly minutesByStep: readonly (number | null)[];
  };
}

export interface SurvivalActionOutcome {
  readonly ok: boolean;
  readonly kind: string;
  readonly message: string;
  readonly campId?: string;
}

interface SurvivalRuntimeView {
  readonly active: boolean;
  readonly visible: boolean;
  readonly checkOpen: boolean;
  readonly checkDialogOpen: boolean;
  readonly ringKey: string;
  readonly ringName: string;
  readonly scopeKey: string;
  readonly profile: SurvivalProfile | null;
  readonly currentDanger: SurvivalSurveyDangerReadout | null;
  readonly lastSurveyDanger: SurvivalSurveyDangerReadout | null;
  readonly sharedSwitch: SurvivalSharedSwitchState;
  readonly preferences: SurvivalPreferences;
  readonly stopSuggestion: SurvivalStopSuggestion;
  readonly droppedPackMarker: SurvivalPackMarkerReadout | null;
  readonly deathSummary: SurvivalDeathSummary;
  readonly camps: readonly CampRecord[];
  readonly activeCampLabel: string;
  readonly ladder: SurvivalLadderProgress;
  readonly nearbySpeciesId: string | null;
  readonly nearbySpeciesLabel: string | null;
  readonly waterSafety: 'safe' | 'filter' | 'foul' | 'salt' | null;
  readonly onOptionBWindow: boolean;
  readonly notice: string;
}

export interface SurvivalBridgeSnapshot {
  readonly survival: SurvivalHudDetail;
  readonly inventory: InventoryHudDetail;
  readonly view: SurvivalRuntimeView;
}

export interface SurvivalBridgeController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): void;
  openCheckYourself(open?: boolean): void;
  setAlwaysMeters(on: boolean): void;
  setScreenCuesEnabled(on: boolean): void;
  setNewRingMode(mode: SurvivalPlayMode): void;
  requestModeSwitch(mode: SurvivalPlayMode): SurvivalActionOutcome;
  makeCampHere(label?: string): SurvivalActionOutcome;
  wakeFromBlackoutNow(): SurvivalActionOutcome;
  fetchDroppedPackNow(): SurvivalActionOutcome;
  storeInActiveCamp(slotIndex: number, count?: number): SurvivalActionOutcome;
  takeFromActiveCamp(itemId: string, count?: number): SurvivalActionOutcome;
  forageNearest(): SurvivalActionOutcome;
  eatNearest(): SurvivalActionOutcome;
  drinkHere(): SurvivalActionOutcome;
  gatherMaterial(): SurvivalActionOutcome;
  salvageRuin(): SurvivalActionOutcome;
  repairCurrentStation(stationId?: string): SurvivalActionOutcome;
  dismissHint(hintId: SurvivalHintId): void;
  sampleNow(): SurvivalBridgeSnapshot;
  getSnapshot(): SurvivalBridgeSnapshot;
  stop(): void;
}

export interface AttachSurvivalBridgeOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly intervalMs?: number;
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
  readonly waterLevelM?: number;
  readonly audio?: SurvivalAudioBridge | null;
  readonly audioOptions?: CreateSurvivalAudioBridgeOptions;
  readonly renderPort?: MessagePort | null;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  readonly nowMs?: () => number;
  readonly pathname?: string;
  readonly playerId?: string;
  readonly mountFieldHud?: boolean;
}

export type SurvivalAppLike = Pick<
  App,
  'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
> & {
  readonly address?: App['address'];
  readonly flags?: App['flags'];
  readonly sim?: App['sim'];
  readonly exitPointerLock?: () => void;
};
