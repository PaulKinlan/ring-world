// Temporary isolated local mirror of PR 1/3 (`@arcward/audio` echo-stones) and PR 2/3
// (`@arcward/sim` echo-stones) contracts per `docs/tasks/audio-echo-stones.md` (#193) and
// `AGENTS.md` ("Stage downstream tasks in parallel with local mirrors").
//
// Once PR 1/3 and PR 2/3 land on `origin/main`, delete this file and swap imports in
// `store.ts` and `boot.ts` directly to `@arcward/audio` and `@arcward/sim`.
import {
  airDensityScale,
  cueDirectionFromPan,
  DEFAULT_AIR_THICKNESS_M,
  type SoundscapeCueDirection,
} from '@arcward/audio';
import {
  deltaPosS,
  normalisePos,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { type CairnPhrase, isValidCairnPhrase, TICK_HZ } from '@arcward/sim';

// ── PR 1/3 (`@arcward/audio`) mirror ──────────────────────────────────────────

export const ECHO_STONES_FLAG = 'echo-stones';

export const ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type EchoTimbre = (typeof ECHO_TIMBRES)[number];

export const ECHO_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type EchoCadence = (typeof ECHO_CADENCES)[number];

export const ECHO_AUDIBLE_RANGE_M = 64;
export const ECHO_PROXIMITY_HUM_RANGE_M = 48;
export const ECHO_PLAYBACK_DURATION_S = 3.8;
export const ECHO_DUCK_GAIN = 0.42;
export const ECHO_DUCK_ATTACK_S = 0.25;
export const ECHO_DUCK_RELEASE_S = 0.6;

export interface EchoStonePlaybackParams {
  readonly active: boolean;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly seed: number;
  readonly patina: number;
  readonly distanceM: number;
  readonly pan: number;
  readonly airDensity: number;
  readonly mono: boolean;
  readonly gain: number;
}

export interface EchoStoneRenderFrame {
  readonly duckGain: number;
  readonly humLevel: number;
  readonly activeProgress: number;
  readonly direction: SoundscapeCueDirection;
}

export interface EchoStonePlayer {
  preview(timbre: EchoTimbre, cadence: EchoCadence, seed?: number): void;
  play(params: {
    readonly timbre: EchoTimbre;
    readonly cadence: EchoCadence;
    readonly seed: number;
    readonly patina: number;
    readonly distanceM?: number;
    readonly pan?: number;
    readonly airDensity?: number;
    readonly mono?: boolean;
    readonly gain?: number;
  }): void;
  stop(): void;
  updateSpatial(params: Partial<EchoStonePlaybackParams>): EchoStoneRenderFrame;
  getDuckGain(): number;
  isPlaying(): boolean;
  dispose(): void;
}

const TIMBRE_BASE_HZ: Readonly<Record<EchoTimbre, number>> = {
  crystal: 523.25,
  brass: 293.66,
  basalt: 196.0,
  reed: 349.23,
};

const TIMBRE_OSC_TYPE: Readonly<Record<EchoTimbre, OscillatorType>> = {
  crystal: 'sine',
  brass: 'triangle',
  basalt: 'sine',
  reed: 'sawtooth',
};

const CADENCE_RATIOS: Readonly<Record<EchoCadence, readonly [number, number, number, number]>> = {
  beacon: [1, 1.25, 1.5, 2],
  welcome: [1, 1.125, 1.25, 1.5],
  warning: [1, 1.06, 0.94, 0.75],
  wonder: [1, 1.5, 1.875, 2.25],
  farewell: [1.5, 1.25, 1.125, 1],
  mystery: [1, 1.189, Math.SQRT2, 1.682],
};

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(v, 1);
}

export function createEchoStonePlayer(providedCtx?: AudioContext | null): EchoStonePlayer {
  let ctx: AudioContext | null = providedCtx ?? null;
  let disposed = false;
  let playing = false;
  let startedAtMs = 0;
  let duckGain = 1;
  let lastPan = 0;
  let lastDistanceM = ECHO_AUDIBLE_RANGE_M + 1;
  let lastAirDensity = 1;
  let lastMono = false;
  let activeNodes: Array<{ stop?: () => void; disconnect?: () => void }> = [];

  const ensureContext = (): AudioContext | null => {
    if (disposed) return null;
    if (ctx) {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void ctx.resume().catch(() => {});
      }
      return ctx;
    }
    const Ctor =
      typeof globalThis !== 'undefined'
        ? (globalThis.AudioContext ??
          (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext)
        : undefined;
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void ctx.resume().catch(() => {});
      }
      return ctx;
    } catch {
      return null;
    }
  };

  const stopNodes = (): void => {
    for (const node of activeNodes) {
      try {
        node.stop?.();
      } catch {
        // Already stopped.
      }
      try {
        node.disconnect?.();
      } catch {
        // Ignore disconnect errors.
      }
    }
    activeNodes = [];
  };

  const triggerSynth = (
    timbre: EchoTimbre,
    cadence: EchoCadence,
    patina: number,
    distanceM: number,
    pan: number,
    airDensity: number,
    mono: boolean,
    gain: number,
  ): void => {
    stopNodes();
    playing = true;
    startedAtMs = performance.now();
    lastPan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    lastDistanceM = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
    lastAirDensity = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 1;
    lastMono = Boolean(mono);

    const airScale = airDensityScale(lastAirDensity, 0, DEFAULT_AIR_THICKNESS_M);
    const distScale =
      lastDistanceM >= ECHO_AUDIBLE_RANGE_M ? 0 : 1 - lastDistanceM / ECHO_AUDIBLE_RANGE_M;
    const totalGain = clamp01(gain) * airScale * distScale;
    duckGain = totalGain > 0 ? ECHO_DUCK_GAIN : 1;
    if (totalGain <= 0) return;

    const ac = ensureContext();
    if (!ac) return;

    try {
      const now = ac.currentTime;
      const master = ac.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.linearRampToValueAtTime(0.18 * totalGain, now + 0.08);
      master.gain.setValueAtTime(0.18 * totalGain, now + ECHO_PLAYBACK_DURATION_S - 0.35);
      master.gain.linearRampToValueAtTime(0.0001, now + ECHO_PLAYBACK_DURATION_S);

      const filter = ac.createBiquadFilter();
      filter.type = 'lowpass';
      const safePatina = clamp01(patina);
      filter.frequency.setValueAtTime(6000 - 4200 * safePatina, now);

      const panner = typeof ac.createStereoPanner === 'function' ? ac.createStereoPanner() : null;
      if (panner) {
        panner.pan.setValueAtTime(lastMono ? 0 : lastPan, now);
        filter.connect(panner);
        panner.connect(master);
        activeNodes.push(panner);
      } else {
        filter.connect(master);
      }
      master.connect(ac.destination);
      activeNodes.push(filter, master);

      const baseHz = TIMBRE_BASE_HZ[timbre];
      const ratios = CADENCE_RATIOS[cadence];
      const stepS = ECHO_PLAYBACK_DURATION_S / ratios.length;
      for (let i = 0; i < ratios.length; i++) {
        const osc = ac.createOscillator();
        const noteGain = ac.createGain();
        osc.type = TIMBRE_OSC_TYPE[timbre];
        osc.frequency.setValueAtTime(baseHz * (ratios[i] ?? 1), now + i * stepS);
        noteGain.gain.setValueAtTime(0.0001, now + i * stepS);
        noteGain.gain.linearRampToValueAtTime(0.5, now + i * stepS + 0.06);
        noteGain.gain.exponentialRampToValueAtTime(0.001, now + (i + 1) * stepS);
        osc.connect(noteGain);
        noteGain.connect(filter);
        osc.start(now + i * stepS);
        osc.stop(now + (i + 1) * stepS + 0.02);
        activeNodes.push(osc, noteGain);
      }
    } catch {
      // Non-fatal in headless or locked-audio environments.
    }
  };

  return {
    preview(timbre, cadence) {
      if (disposed) return;
      triggerSynth(timbre, cadence, 0, 0, 0, 1, false, 0.85);
    },
    play(params) {
      if (disposed) return;
      triggerSynth(
        params.timbre,
        params.cadence,
        params.patina,
        params.distanceM ?? 0,
        params.pan ?? 0,
        params.airDensity ?? 1,
        params.mono ?? false,
        params.gain ?? 1,
      );
    },
    stop() {
      stopNodes();
      playing = false;
      duckGain = 1;
    },
    updateSpatial(params) {
      if (params.distanceM !== undefined && Number.isFinite(params.distanceM)) {
        lastDistanceM = Math.max(0, params.distanceM);
      }
      if (params.pan !== undefined && Number.isFinite(params.pan)) {
        lastPan = Math.max(-1, Math.min(1, params.pan));
      }
      if (params.airDensity !== undefined && Number.isFinite(params.airDensity)) {
        lastAirDensity = Math.max(0, params.airDensity);
      }
      if (params.mono !== undefined) lastMono = Boolean(params.mono);

      const elapsedS = playing ? (performance.now() - startedAtMs) / 1000 : 0;
      if (
        playing &&
        (elapsedS >= ECHO_PLAYBACK_DURATION_S || lastDistanceM > ECHO_AUDIBLE_RANGE_M)
      ) {
        stopNodes();
        playing = false;
      }

      const airScale = airDensityScale(lastAirDensity, 0, DEFAULT_AIR_THICKNESS_M);
      const humFrac =
        lastDistanceM <= ECHO_PROXIMITY_HUM_RANGE_M
          ? 1 - lastDistanceM / ECHO_PROXIMITY_HUM_RANGE_M
          : 0;
      const humLevel = airScale * humFrac * 0.03;
      const activeProgress = playing ? clamp01(elapsedS / ECHO_PLAYBACK_DURATION_S) : 0;
      duckGain = playing && airScale > 0 ? ECHO_DUCK_GAIN : 1;

      return {
        duckGain,
        humLevel,
        activeProgress,
        direction: cueDirectionFromPan(lastMono ? 0 : lastPan),
      };
    },
    getDuckGain() {
      return duckGain;
    },
    isPlaying() {
      if (!playing) return false;
      if ((performance.now() - startedAtMs) / 1000 >= ECHO_PLAYBACK_DURATION_S) {
        stopNodes();
        playing = false;
        duckGain = 1;
        return false;
      }
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopNodes();
      playing = false;
      duckGain = 1;
      if (ctx && !providedCtx && typeof ctx.close === 'function') {
        void ctx.close().catch(() => {});
      }
      ctx = null;
    },
  };
}

// ── PR 2/3 (`@arcward/sim`) mirror ────────────────────────────────────────────

export const ECHO_STONE_SNAPSHOT_VERSION = 1;
export const ECHO_STONE_AUTHOR_LOCAL = 'local';
export const MAX_ECHO_STONES_PER_RING = 24;
export const MAX_ECHO_STONE_PLACE_REACH_M = 12;
export const ECHO_STONE_PROTECTED_RADIUS_M = 35;
export const ECHO_STONE_MAX_WATER_DEPTH_M = 0.4;
export const ECHO_STONE_COOLDOWN_TICKS = 600;
export const ECHO_STONE_WEATHERING_WINDOW_S = 259_200;
export const ECHO_STONE_MAX_OP_HISTORY = 512;

const TIMBRE_SET = new Set<string>(ECHO_TIMBRES);
const CADENCE_SET = new Set<string>(ECHO_CADENCES);

export function isValidEchoTimbre(raw: unknown): raw is EchoTimbre {
  return typeof raw === 'string' && TIMBRE_SET.has(raw);
}

export function isValidEchoCadence(raw: unknown): raw is EchoCadence {
  return typeof raw === 'string' && CADENCE_SET.has(raw);
}

export interface EchoStoneRecord {
  readonly id: string;
  readonly pos: RingPos;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly phrase: CairnPhrase;
  readonly author: string;
  readonly createdSimS: number;
  readonly seq: number;
}

export type EchoStoneOp =
  | {
      readonly type: 'place';
      readonly seq: number;
      readonly id: string;
      readonly pos: RingPos;
      readonly timbre: EchoTimbre;
      readonly cadence: EchoCadence;
      readonly phrase: CairnPhrase;
      readonly author: string;
      readonly simTimeS: number;
    }
  | {
      readonly type: 'remove';
      readonly seq: number;
      readonly id: string;
      readonly author: string;
      readonly simTimeS: number;
    };

export interface EchoStoneSnapshot {
  readonly version: 1;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly stones: readonly EchoStoneRecord[];
  readonly ops: readonly EchoStoneOp[];
}

export type EchoStoneRejectReason =
  | 'disabled'
  | 'no-ring'
  | 'invalid-timbre'
  | 'invalid-cadence'
  | 'invalid-phrase'
  | 'invalid-pos'
  | 'out-of-bounds'
  | 'out-of-reach'
  | 'protected-zone'
  | 'in-water'
  | 'cooldown'
  | 'capacity';

export interface EchoStonePlaceRequest {
  readonly pos: RingPos;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly phrase: CairnPhrase;
}

export interface EchoStoneValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastPlaceTick: number;
  readonly spawnAnchor?: RingPos | null;
  readonly waterDepthM?: number;
}

export interface NearbyEchoStone {
  readonly stone: EchoStoneRecord;
  readonly distanceM: number;
  readonly patina: number;
}

function isFinitePos(pos: unknown): pos is RingPos {
  if (typeof pos !== 'object' || pos === null) return false;
  const p = pos as Record<string, unknown>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

function dist3dM(spec: RingSpec, a: RingPos, b: RingPos): number {
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.hypot(ds, du, dh);
}

export function computeEchoPatina(record: Readonly<EchoStoneRecord>, simTimeS: number): number {
  if (!Number.isFinite(simTimeS) || !Number.isFinite(record.createdSimS)) return 0;
  const ageS = Math.max(0, simTimeS - record.createdSimS);
  return clamp01(ageS / ECHO_STONE_WEATHERING_WINDOW_S);
}

export function validateEchoStonePlacement(
  log: RingEchoStoneLog,
  req: Readonly<EchoStonePlaceRequest>,
  ctx: Readonly<EchoStoneValidationContext>,
): EchoStoneRejectReason | null {
  if (!isValidEchoTimbre(req.timbre)) return 'invalid-timbre';
  if (!isValidEchoCadence(req.cadence)) return 'invalid-cadence';
  if (!isValidCairnPhrase(req.phrase)) return 'invalid-phrase';
  if (!isFinitePos(req.pos) || !isFinitePos(ctx.playerPos)) return 'invalid-pos';
  const halfWidth = ctx.spec.widthM * 0.5;
  if (Math.abs(req.pos.u) >= halfWidth) return 'out-of-bounds';
  if (dist3dM(ctx.spec, ctx.playerPos, req.pos) > MAX_ECHO_STONE_PLACE_REACH_M) {
    return 'out-of-reach';
  }
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    const ds = deltaPosS(ctx.spawnAnchor, req.pos, ctx.spec.circumferenceM);
    const du = req.pos.u - ctx.spawnAnchor.u;
    if (Math.hypot(ds, du) < ECHO_STONE_PROTECTED_RADIUS_M) {
      return 'protected-zone';
    }
  }
  if (
    ctx.waterDepthM !== undefined &&
    Number.isFinite(ctx.waterDepthM) &&
    ctx.waterDepthM > ECHO_STONE_MAX_WATER_DEPTH_M
  ) {
    return 'in-water';
  }
  if (ctx.tick - ctx.lastPlaceTick < ECHO_STONE_COOLDOWN_TICKS) {
    return 'cooldown';
  }
  if (log.count >= MAX_ECHO_STONES_PER_RING) {
    return 'capacity';
  }
  return null;
}

export class RingEchoStoneLog {
  readonly ringKey: RingKey;
  private nextSeq = 1;
  private readonly stones = new Map<string, EchoStoneRecord>();
  private ops: EchoStoneOp[] = [];

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get count(): number {
    return this.stones.size;
  }

  values(): EchoStoneRecord[] {
    return [...this.stones.values()];
  }

  get(id: string): EchoStoneRecord | undefined {
    return this.stones.get(id);
  }

  applyPlace(
    pos: RingPos,
    timbre: EchoTimbre,
    cadence: EchoCadence,
    phrase: CairnPhrase,
    simTimeS: number,
    circumferenceM: number,
    author = ECHO_STONE_AUTHOR_LOCAL,
  ): { stone: EchoStoneRecord; op: EchoStoneOp } {
    const seq = this.nextSeq++;
    const safeSimS = Number.isFinite(simTimeS) ? Math.max(0, simTimeS) : 0;
    const norm = normalisePos(pos, circumferenceM);
    const id = `echo-${seq}`;
    const stone: EchoStoneRecord = {
      id,
      pos: norm,
      timbre,
      cadence,
      phrase: { ...phrase },
      author,
      createdSimS: safeSimS,
      seq,
    };
    const op: EchoStoneOp = {
      type: 'place',
      seq,
      id,
      pos: norm,
      timbre,
      cadence,
      phrase: { ...phrase },
      author,
      simTimeS: safeSimS,
    };
    this.stones.set(id, stone);
    this.pushOp(op);
    return { stone, op };
  }

  applyRemove(id: string, simTimeS: number, author = ECHO_STONE_AUTHOR_LOCAL): boolean {
    if (!this.stones.has(id)) return false;
    this.stones.delete(id);
    const seq = this.nextSeq++;
    const safeSimS = Number.isFinite(simTimeS) ? Math.max(0, simTimeS) : 0;
    this.pushOp({
      type: 'remove',
      seq,
      id,
      author,
      simTimeS: safeSimS,
    });
    return true;
  }

  queryNearby(
    spec: RingSpec,
    origin: RingPos,
    maxDistM: number,
    maxCount: number,
    simTimeS = 0,
  ): NearbyEchoStone[] {
    if (this.stones.size === 0 || maxCount <= 0 || !Number.isFinite(maxDistM) || maxDistM <= 0) {
      return [];
    }
    const hits: NearbyEchoStone[] = [];
    for (const stone of this.stones.values()) {
      const distanceM = dist3dM(spec, origin, stone.pos);
      if (distanceM <= maxDistM) {
        hits.push({
          stone,
          distanceM,
          patina: computeEchoPatina(stone, simTimeS),
        });
      }
    }
    hits.sort((a, b) => a.distanceM - b.distanceM || (a.stone.id < b.stone.id ? -1 : 1));
    return hits.slice(0, maxCount);
  }

  exportSnapshot(): EchoStoneSnapshot {
    const stones = [...this.stones.values()].sort((a, b) => a.seq - b.seq);
    return {
      version: ECHO_STONE_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.nextSeq,
      stones,
      ops: [...this.ops],
    };
  }

  importSnapshot(raw: unknown, circumferenceM: number): boolean {
    if (typeof raw !== 'object' || raw === null) return false;
    const obj = raw as Record<string, unknown>;
    if (obj.version !== ECHO_STONE_SNAPSHOT_VERSION) return false;
    if (obj.ringKey !== this.ringKey) return false;
    if (typeof obj.nextSeq !== 'number' || !Number.isInteger(obj.nextSeq) || obj.nextSeq < 1) {
      return false;
    }
    if (!Array.isArray(obj.stones) || obj.stones.length > MAX_ECHO_STONES_PER_RING) return false;
    if (!Array.isArray(obj.ops) || obj.ops.length > ECHO_STONE_MAX_OP_HISTORY) return false;

    const parsedStones = new Map<string, EchoStoneRecord>();
    let maxSeq = 0;
    for (const item of obj.stones) {
      if (typeof item !== 'object' || item === null) return false;
      const r = item as Record<string, unknown>;
      if (
        typeof r.id !== 'string' ||
        r.id.length === 0 ||
        !isFinitePos(r.pos) ||
        !isValidEchoTimbre(r.timbre) ||
        !isValidEchoCadence(r.cadence) ||
        !isValidCairnPhrase(r.phrase) ||
        typeof r.author !== 'string' ||
        r.author.length === 0 ||
        typeof r.createdSimS !== 'number' ||
        !Number.isFinite(r.createdSimS) ||
        r.createdSimS < 0 ||
        typeof r.seq !== 'number' ||
        !Number.isInteger(r.seq) ||
        r.seq < 1
      ) {
        return false;
      }
      const norm = normalisePos(r.pos, circumferenceM);
      if (norm.ts0 * TILE_BASE_M < 0) return false;
      parsedStones.set(r.id, {
        id: r.id,
        pos: norm,
        timbre: r.timbre,
        cadence: r.cadence,
        phrase: { ...r.phrase },
        author: r.author,
        createdSimS: r.createdSimS,
        seq: r.seq,
      });
      if (r.seq > maxSeq) maxSeq = r.seq;
    }

    const parsedOps: EchoStoneOp[] = [];
    for (const op of obj.ops) {
      if (typeof op !== 'object' || op === null) return false;
      const o = op as Record<string, unknown>;
      if (
        typeof o.seq !== 'number' ||
        !Number.isInteger(o.seq) ||
        o.seq < 1 ||
        typeof o.id !== 'string' ||
        o.id.length === 0 ||
        typeof o.author !== 'string' ||
        o.author.length === 0 ||
        typeof o.simTimeS !== 'number' ||
        !Number.isFinite(o.simTimeS) ||
        o.simTimeS < 0
      ) {
        return false;
      }
      if (o.type === 'place') {
        if (
          !isFinitePos(o.pos) ||
          !isValidEchoTimbre(o.timbre) ||
          !isValidEchoCadence(o.cadence) ||
          !isValidCairnPhrase(o.phrase)
        ) {
          return false;
        }
        parsedOps.push({
          type: 'place',
          seq: o.seq,
          id: o.id,
          pos: normalisePos(o.pos, circumferenceM),
          timbre: o.timbre,
          cadence: o.cadence,
          phrase: { ...o.phrase },
          author: o.author,
          simTimeS: o.simTimeS,
        });
      } else if (o.type === 'remove') {
        parsedOps.push({
          type: 'remove',
          seq: o.seq,
          id: o.id,
          author: o.author,
          simTimeS: o.simTimeS,
        });
      } else {
        return false;
      }
      if (o.seq > maxSeq) maxSeq = o.seq;
    }

    // Atomic commit after all validation succeeds.
    this.stones.clear();
    for (const [id, stone] of parsedStones) this.stones.set(id, stone);
    this.ops = parsedOps;
    this.nextSeq = Math.max(obj.nextSeq, maxSeq + 1);
    return true;
  }

  private pushOp(op: EchoStoneOp): void {
    this.ops.push(op);
    if (this.ops.length > ECHO_STONE_MAX_OP_HISTORY) {
      this.ops.splice(0, this.ops.length - ECHO_STONE_MAX_OP_HISTORY);
    }
  }
}

export { TICK_HZ };
