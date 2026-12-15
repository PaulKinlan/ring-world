// Lazy, zero-HUD-clutter regional World Experience proximity controller (`2 Hz`, <= 0.05 ms CPU).
// Connects live `@arcward/worldgen` `WorldExperienceDeck` (#5674) to `HorizonCuesPass` (#5678),
// `#5672` `LifeDensityMode` serenity gating, spatial harmonic resonance cues, persistent discovery
// storage (`arcward.experiences.v1`), and passive Field Guide discovery logging
// (`arcward:world-experience` + `arcward:ring-specimen`).
import { absS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { shortestArcDeltaS } from '@arcward/render';
import {
  buildWorldExperienceDiscoveryDetail,
  dispatchRingSpecimenDiscovery,
  dispatchWorldExperienceDiscovery,
  readDiscoveredExperiences,
  readDiscoveredSpecimens,
  writeDiscoveredExperiences,
  writeDiscoveredSpecimens,
} from './field-guide-bridge.ts';
import {
  dispatchHarmonicCue,
  evaluateHarmonicResonance,
  SILENT_HARMONIC_CUE,
  shouldEmitHarmonicUpdate,
} from './harmonic-cue.ts';
import {
  type EventTargetLike,
  EXPERIENCE_PROXIMITY_INTERVAL_MS,
  type HarmonicCueDetail,
  type HorizonCuesSink,
  type LifeDensityMode,
  type PersistedExperienceRecord,
  type PersistedSpecimenRecord,
  type RingSpecimenDiscoveryDetail,
  type StorageLike,
  type WorldExperienceControllerOptions,
  type WorldExperienceDeck,
  type WorldExperienceDiscoveryDetail,
  type WorldExperienceSite,
} from './types.ts';

function serenityForLifeDensity(mode: LifeDensityMode): { gain: number; densityScale: number } {
  if (mode === 'minimal') return { gain: 0, densityScale: 0 };
  return mode === 'rich' ? { gain: 1, densityScale: 1 } : { gain: 1, densityScale: 0.75 };
}

function safeAbsS(pos: RingPos): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  return (
    (Number.isFinite(pos.ts0) ? pos.ts0 : 0) * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0)
  );
}

export interface ExperienceStepResult {
  readonly evaluated: boolean;
  readonly newlyDiscovered: readonly WorldExperienceDiscoveryDetail[];
  readonly harmonic: HarmonicCueDetail;
}

const EMPTY_DISCOVERIES: readonly WorldExperienceDiscoveryDetail[] = Object.freeze([]);

export class WorldExperienceController {
  readonly #ringName: string;
  readonly #circumferenceM: number;
  readonly #sink: HorizonCuesSink | null;
  readonly #storage: StorageLike | null;
  readonly #target: EventTargetLike | null;
  readonly #minIntervalMs: number;

  #deck: WorldExperienceDeck | null = null;
  #records: PersistedExperienceRecord[] = [];
  #specimenRecords: PersistedSpecimenRecord[] = [];
  readonly #discoveredKeys = new Set<string>();
  readonly #seenSpecimens = new Set<string>();
  #lifeDensity: LifeDensityMode;
  #lastStepMs = Number.NEGATIVE_INFINITY;
  #lastHarmonic: HarmonicCueDetail = SILENT_HARMONIC_CUE;

  constructor(opts: WorldExperienceControllerOptions) {
    this.#ringName = opts.ringName;
    this.#circumferenceM =
      Number.isFinite(opts.circumferenceM) && opts.circumferenceM > 0 ? opts.circumferenceM : 0;
    this.#sink = opts.sink ?? null;
    this.#storage = opts.storage ?? null;
    this.#target = opts.target ?? null;
    this.#lifeDensity = opts.lifeDensity ?? 'serene';
    this.#minIntervalMs =
      typeof opts.minStepIntervalMs === 'number' &&
      Number.isFinite(opts.minStepIntervalMs) &&
      opts.minStepIntervalMs >= 0
        ? opts.minStepIntervalMs
        : EXPERIENCE_PROXIMITY_INTERVAL_MS;

    this.#applyLifeDensityToSink();
    this.#records = readDiscoveredExperiences(this.#storage);
    for (let i = 0; i < this.#records.length; i++) {
      const r = this.#records[i];
      if (r) this.#discoveredKeys.add(`${r.ringKey}::${r.siteId}`);
    }
    this.#specimenRecords = readDiscoveredSpecimens(this.#storage);
    for (let i = 0; i < this.#specimenRecords.length; i++) {
      const s = this.#specimenRecords[i];
      if (s) this.#seenSpecimens.add(`${s.ringKey}::${s.category}::${s.specimenId}`);
    }
  }

  #applyLifeDensityToSink(): void {
    const { gain, densityScale } = serenityForLifeDensity(this.#lifeDensity);
    this.#sink?.setSerenityGain?.(gain, densityScale);
  }

  get deck(): WorldExperienceDeck | null {
    return this.#deck;
  }

  get lifeDensity(): LifeDensityMode {
    return this.#lifeDensity;
  }

  /** Synchronizes `#5672` `LifeDensityMode` across `HorizonCuesPass` and harmonic audio cues. */
  setLifeDensity(mode: LifeDensityMode): void {
    this.#lifeDensity = mode;
    this.#applyLifeDensityToSink();
    if (mode === 'minimal' && this.#lastHarmonic.active) {
      this.#lastHarmonic = SILENT_HARMONIC_CUE;
      dispatchHarmonicCue(this.#target, SILENT_HARMONIC_CUE);
    }
  }

  get discoveredCount(): number {
    return this.#discoveredKeys.size;
  }

  get lastHarmonic(): HarmonicCueDetail {
    return this.#lastHarmonic;
  }

  /** Returns an immutable snapshot of persisted discoveries. */
  getPersistedRecords(): readonly PersistedExperienceRecord[] {
    return this.#records;
  }

  /** Returns an immutable snapshot of persisted ring specimen sightings. */
  getPersistedSpecimens(): readonly PersistedSpecimenRecord[] {
    return this.#specimenRecords;
  }

  /** True when `siteId` on `ringKey` has already been discovered. */
  isDiscovered(ringKey: string, siteId: string): boolean {
    return this.#discoveredKeys.has(`${ringKey}::${siteId}`);
  }

  /** Sets the active regional `WorldExperienceDeck` and updates the diegetic `HorizonCuesPass` sink. */
  setDeck(deck: WorldExperienceDeck | null): void {
    this.#deck = deck;
    this.#applyLifeDensityToSink();
    this.#sink?.setSites(deck ? deck.sites : []);
    if (!deck && this.#lastHarmonic.active) {
      this.#lastHarmonic = SILENT_HARMONIC_CUE;
      dispatchHarmonicCue(this.#target, SILENT_HARMONIC_CUE);
    }
  }

  /**
   * Evaluates player proximity against active regional sites at `2 Hz` (`minStepIntervalMs = 500 ms`).
   * Triggers idempotent Field Guide discovery logging inside `site.discoveryRadiusM` and emits
   * non-blocking harmonic resonance events within `1,200 m` of sanctuaries and updraft spires.
   */
  step(playerPos: RingPos, nowMs: number): ExperienceStepResult {
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    if (safeNow - this.#lastStepMs < this.#minIntervalMs) {
      return {
        evaluated: false,
        newlyDiscovered: EMPTY_DISCOVERIES,
        harmonic: this.#lastHarmonic,
      };
    }
    this.#lastStepMs = safeNow;

    const sites: readonly WorldExperienceSite[] = this.#deck?.sites ?? [];
    if (sites.length === 0) {
      if (this.#lastHarmonic.active) {
        this.#lastHarmonic = SILENT_HARMONIC_CUE;
        dispatchHarmonicCue(this.#target, SILENT_HARMONIC_CUE);
      }
      return {
        evaluated: true,
        newlyDiscovered: EMPTY_DISCOVERIES,
        harmonic: this.#lastHarmonic,
      };
    }

    const camS = safeAbsS(playerPos);
    const camU = Number.isFinite(playerPos.u) ? playerPos.u : 0;
    let newlyDiscovered: WorldExperienceDiscoveryDetail[] | null = null;
    let persistedDirty = false;

    for (let i = 0; i < sites.length; i++) {
      const site = sites[i];
      if (!site?.pos) continue;
      const key = `${site.ringKey}::${site.id}`;
      if (this.#discoveredKeys.has(key)) continue;

      const ds = shortestArcDeltaS(safeAbsS(site.pos), camS, this.#circumferenceM);
      const du = (Number.isFinite(site.pos.u) ? site.pos.u : 0) - camU;
      const radiusM = Math.max(
        40,
        Math.min(600, Number.isFinite(site.discoveryRadiusM) ? site.discoveryRadiusM : 180),
      );
      if (ds * ds + du * du <= radiusM * radiusM) {
        const detail = buildWorldExperienceDiscoveryDetail(site, this.#ringName, safeNow);
        this.#discoveredKeys.add(key);
        this.#records.push({
          ringKey: site.ringKey,
          siteId: site.id,
          kind: site.kind,
          provinceStyleId: site.provinceStyleId,
          discoveredAtMs: detail.discoveredAtMs,
          sharePath: detail.sharePath,
        });
        persistedDirty = true;
        if (!newlyDiscovered) newlyDiscovered = [];
        newlyDiscovered.push(detail);
        dispatchWorldExperienceDiscovery(this.#target, detail);
      }
    }

    if (persistedDirty) {
      writeDiscoveredExperiences(this.#storage, this.#records);
    }

    const nextHarmonic =
      this.#lifeDensity === 'minimal'
        ? SILENT_HARMONIC_CUE
        : evaluateHarmonicResonance(playerPos, this.#circumferenceM, sites);
    if (shouldEmitHarmonicUpdate(this.#lastHarmonic, nextHarmonic)) {
      this.#lastHarmonic = nextHarmonic;
      dispatchHarmonicCue(this.#target, nextHarmonic);
    }

    return {
      evaluated: true,
      newlyDiscovered: newlyDiscovered ?? EMPTY_DISCOVERIES,
      harmonic: this.#lastHarmonic,
    };
  }

  /**
   * Logs a ring-unique fauna morphology (`#5671`), alien flora lineage (`#5673`), or regional
   * province anomaly sighting to the Field Guide once per `(ringKey, category, specimenId)`
   * and persists it in `arcward.specimens.v1` for lazy Field Guide hydration.
   */
  recordSpecimenSighting(detail: RingSpecimenDiscoveryDetail, nowMs: number = Date.now()): boolean {
    const key = `${detail.ringKey}::${detail.category}::${detail.specimenId}`;
    if (this.#seenSpecimens.has(key)) return false;
    this.#seenSpecimens.add(key);
    this.#specimenRecords.push({
      category: detail.category,
      ringKey: detail.ringKey,
      specimenId: detail.specimenId,
      name: detail.name,
      archetype: detail.archetype,
      traitsSummary: detail.traitsSummary,
      ...(typeof detail.gravityG === 'number' &&
      Number.isFinite(detail.gravityG) &&
      detail.gravityG > 0
        ? { gravityG: detail.gravityG }
        : {}),
      ...(detail.starClass ? { starClass: detail.starClass } : {}),
      ...(detail.sharePath ? { sharePath: detail.sharePath } : {}),
      discoveredAtMs: Number.isFinite(nowMs) ? Math.floor(nowMs) : 0,
    });
    writeDiscoveredSpecimens(this.#storage, this.#specimenRecords);
    dispatchRingSpecimenDiscovery(this.#target, detail);
    return true;
  }

  /** Detaches active horizon cues and silences any active harmonic drone cleanly. */
  stop(): void {
    this.#sink?.setSites([]);
    if (this.#lastHarmonic.active) {
      this.#lastHarmonic = SILENT_HARMONIC_CUE;
      dispatchHarmonicCue(this.#target, SILENT_HARMONIC_CUE);
    }
  }
}

export function createWorldExperienceController(
  opts: WorldExperienceControllerOptions,
): WorldExperienceController {
  return new WorldExperienceController(opts);
}
