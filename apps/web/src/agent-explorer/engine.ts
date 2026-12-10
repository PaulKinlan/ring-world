// Autonomous 1-3 AI Explorer Companion engine (`?flags=agent-explorer`).
// Runs real `@arcward/sim` `agent-api` (`createAutopilotState`, `stepAutopilot`,
// `observeSurroundings`, `sampleLocalGrid`, `scoutCandidates`) over `@arcward/worldgen`
// terrain with cached `RingContext`/`Ground`, wrap-safe ring motion, and `ExplorerAvatarsPass` output.
import {
  DEFAULT_WORLD_GENERATOR,
  deltaPosS,
  floorMod,
  type Ground,
  INPUT_BUTTONS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  type AgentAutopilotState,
  type AgentAutopilotStatus,
  type AgentLocalGrid,
  type AgentSurroundings,
  axialMicrogravityState,
  createAutopilotState,
  createWorld,
  observeSurroundings,
  sampleLocalGrid,
  scoutCandidates,
  setRing,
  stepAutopilot,
  type World,
  wrapAngle,
} from '@arcward/sim';
import { featuresNear, groundFor, type RingContext, ringContext } from '@arcward/worldgen';
import {
  buildScenicCircuitStops,
  DEFAULT_AGENT_PERSONA_ID,
  describeSurfaceBiome,
  formatPersonaReasoning,
  getAgentPersona,
  normalizeOptionBStripCount,
  resolveGeneratorCommentary,
} from './personas.ts';
import {
  type AgentWorldSignalRecord,
  type AgentWorldSignalsState,
  createEmptyWorldSignalsState,
  formatWorldSignalReasoning,
} from './signals.ts';
import {
  AGENT_EXPLORER_PRESETS,
  AGENT_GOAL_LABELS,
  type AgentExplorerGoal,
  type AgentExplorerPersonaId,
  type AgentExplorerPreset,
  type AgentExplorerPresetId,
  type AgentExplorerSnapshot,
  type AgentHabitatStripStatus,
  type AgentReasoningEntry,
  type AgentScenicCircuitStop,
  type ExplorerAvatarBridgeItem,
  type ExplorerAvatarsBridgeDetail,
  MAX_AGENT_COMPANIONS,
  MAX_REASONING_ENTRIES,
} from './types.ts';

const EYE_HEIGHT_M = 1.65;
const RIM_MARGIN_M = 120;
const LAND_STRIP_INSET_M = 28;
const RAD_TO_DEG = 180 / Math.PI;
const PERCEPTION_INTERVAL_S = 0.5;
const FOLLOW_RETARGET_DIST_M = 12;

function safeAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const raw = wrappedTs0 * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0);
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

/** Classifies whether `pos` sits on an Option B O'Neill cylinder land or transparent window strip. */
export function classifyAgentStripStatus(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'>,
  pos: Readonly<RingPos>,
): {
  readonly stripStatus: AgentHabitatStripStatus;
  readonly stripIndex: number;
  readonly stripCount: number;
} {
  const { isBanded, stripCount } = normalizeOptionBStripCount(spec);
  if (!isBanded || stripCount < 2) {
    return { stripStatus: 'continuous', stripIndex: 0, stripCount: 1 };
  }
  const absS = safeAbsS(pos, spec.circumferenceM);
  const f = spec.circumferenceM > 0 ? absS / spec.circumferenceM : 0;
  const stripIndex = Math.floor(f * stripCount) % stripCount;
  return {
    stripStatus: stripIndex % 2 === 0 ? 'land' : 'window',
    stripIndex,
    stripCount,
  };
}

/** True when `pos` lies inside a transparent glass window strip on an Option B O'Neill cylinder. */
export function isOptionBWindowStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'>,
  pos: Readonly<RingPos>,
): boolean {
  return classifyAgentStripStatus(spec, pos).stripStatus === 'window';
}

/**
 * Snaps a position that lies inside an Option B O'Neill window strip cleanly back onto the
 * nearest safe land strip (`insetM` inside the land border). Leaves open rings & Option A untouched.
 */
export function clampToOptionBLandStrip(
  pos: Readonly<RingPos>,
  spec: RingSpec,
  insetM = LAND_STRIP_INSET_M,
): RingPos {
  const info = classifyAgentStripStatus(spec, pos);
  if (info.stripStatus !== 'window' || info.stripCount < 2 || spec.circumferenceM <= 0) {
    return { ...pos };
  }
  const C = spec.circumferenceM;
  const stripLenM = C / info.stripCount;
  const safeInsetM = Math.min(insetM, stripLenM * 0.25);
  const absS = safeAbsS(pos, C);
  const startM = info.stripIndex * stripLenM;
  const endM = (info.stripIndex + 1) * stripLenM;
  const distPrev = absS - startM;
  const distNext = endM - absS;
  const snappedAbsS = floorMod(distPrev <= distNext ? startM - safeInsetM : endM + safeInsetM, C);
  const ts0 = Math.floor(snappedAbsS / TILE_BASE_M);
  const s = snappedAbsS - ts0 * TILE_BASE_M;
  return {
    ts0,
    s,
    u: clampU(pos.u, spec),
    h: Number.isFinite(pos.h) ? pos.h : 0,
  };
}

/** Clamps airborne companion or camera altitude strictly to `<= 0.85 * R` inside closed O'Neill cylinders. */
export function clampAirborneCylinderAltitude(
  altitudeM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'>,
): number {
  const safeH = Number.isFinite(altitudeM) ? altitudeM : 0;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    return Math.min(spec.radiusM * 0.85, safeH);
  }
  return safeH;
}

/** Computes exact local gravity `g(h)` for the companion (`g0 * (1 - h/R)` inside closed O'Neill cylinders). */
export function computeCompanionGravityG(spec: RingSpec, altitudeM: number): number {
  const micro = axialMicrogravityState(spec, Number.isFinite(altitudeM) ? altitudeM : 0);
  return Math.round(micro.effectiveGravityG * 100) / 100;
}

interface RingTerrainCache {
  readonly ctx: RingContext;
  readonly ground: Ground;
}

const terrainCache = new WeakMap<RingSpec, RingTerrainCache>();

function getRingTerrain(spec: RingSpec): RingTerrainCache {
  let cached = terrainCache.get(spec);
  if (!cached) {
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);
    cached = { ctx, ground };
    terrainCache.set(spec, cached);
  }
  return cached;
}

function clampU(u: number, spec: RingSpec): number {
  const maxU = spec.widthM > 2 * RIM_MARGIN_M ? spec.widthM * 0.5 - RIM_MARGIN_M : 0;
  if (!Number.isFinite(u)) return 0;
  return maxU > 0 ? Math.max(-maxU, Math.min(maxU, u)) : u;
}

function safeGroundH(ground: Ground, pos: Readonly<RingPos>): number {
  try {
    const h = ground.heightAt(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

function wrapRingPos(pos: RingPos, spec: RingSpec): RingPos {
  const n = normalisePos(pos, spec.circumferenceM);
  return {
    ts0: n.ts0,
    s: n.s,
    u: clampU(n.u, spec),
    h: Number.isFinite(n.h) ? n.h : 0,
  };
}

function dist2D(a: Readonly<RingPos>, b: Readonly<RingPos>, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Math.hypot(ds, du);
}

function findPreset(id: AgentExplorerPresetId): AgentExplorerPreset {
  return (
    AGENT_EXPLORER_PRESETS.find((p) => p.id === id) ??
    (AGENT_EXPLORER_PRESETS[0] as AgentExplorerPreset)
  );
}

interface CompanionRecord {
  readonly id: string;
  readonly preset: AgentExplorerPreset;
  readonly world: World;
  personaId: AgentExplorerPersonaId;
  goal: AgentExplorerGoal;
  paused: boolean;
  autopilot: AgentAutopilotState;
  status: AgentAutopilotStatus;
  targetLabel: string;
  bearingDeg: number;
  distanceToGoalM: number;
  pitchRad: number;
  velS: number;
  velU: number;
  velH: number;
  simTimeS: number;
  orbitAngleRad: number;
  wanderIndex: number;
  senseCooldownS: number;
  skirtedWindowS: number;
  avoidedWindowStrips: number;
  lastRecoveryPhase: string;
  circuitStops: readonly AgentScenicCircuitStop[];
  circuitIndex: number;
  reasoning: AgentReasoningEntry[];
  grid: AgentLocalGrid | null;
  surroundings: AgentSurroundings | null;
}

export interface AgentExplorerEngineOptions {
  readonly spec: RingSpec;
  readonly originPos: RingPos;
  readonly terrain?: RingTerrainCache;
}

export interface AgentExplorerEngine {
  readonly spec: RingSpec;
  readonly selectedId: string | null;
  readonly count: number;
  setRing(spec: RingSpec, originPos: RingPos): void;
  spawn(
    presetId: AgentExplorerPresetId,
    originPos?: RingPos,
    personaId?: AgentExplorerPersonaId,
  ): AgentExplorerSnapshot | null;
  dismiss(id: string): boolean;
  dismissAll(): void;
  select(id: string | null): void;
  setGoal(id: string, goal: AgentExplorerGoal, playerPos?: RingPos): boolean;
  startScenicCircuit(id?: string | null, playerPos?: RingPos): AgentExplorerSnapshot | null;
  setPersona(id: string, personaId: AgentExplorerPersonaId, playerPos?: RingPos): boolean;
  setPaused(id: string, paused: boolean): boolean;
  step(dtS: number, playerPos?: RingPos): void;
  observeWorldSignal(signal: AgentWorldSignalRecord): void;
  worldSignals(): AgentWorldSignalsState;
  snapshots(): AgentExplorerSnapshot[];
  selectedSnapshot(): AgentExplorerSnapshot | null;
  toAvatarsBridgeDetail(
    ringKey: string,
    opts?: { readonly hideAgents?: boolean; readonly clear?: boolean },
  ): ExplorerAvatarsBridgeDetail;
}

function pushReasoning(rec: CompanionRecord, text: string): void {
  const clean = text.trim();
  if (!clean) return;
  const last = rec.reasoning[rec.reasoning.length - 1];
  if (last && last.text === clean) return;
  rec.reasoning.push({
    simTimeS: Math.round(rec.simTimeS * 10) / 10,
    text: clean,
  });
  if (rec.reasoning.length > MAX_REASONING_ENTRIES) {
    rec.reasoning.splice(0, rec.reasoning.length - MAX_REASONING_ENTRIES);
  }
}

export function createAgentExplorerEngine(opts: AgentExplorerEngineOptions): AgentExplorerEngine {
  let spec: RingSpec = opts.spec;
  let terrain: RingTerrainCache = opts.terrain ?? getRingTerrain(spec);
  let lastPlayerPos: RingPos = wrapRingPos(opts.originPos, spec);
  let selectedId: string | null = null;
  let nextSeq = 1;
  let signalState: AgentWorldSignalsState = createEmptyWorldSignalsState();
  const companions: CompanionRecord[] = [];

  function footPos(rec: CompanionRecord): RingPos {
    const vp = rec.world.view.pos;
    return {
      ts0: vp.ts0,
      s: vp.s,
      u: vp.u,
      h: Math.max(safeGroundH(terrain.ground, vp), vp.h - EYE_HEIGHT_M),
    };
  }

  function safeGroundTarget(rec: CompanionRecord, pos: RingPos): RingPos {
    const wrapped = wrapRingPos(pos, spec);
    if (rec.preset.navMode === 'walk' && isOptionBWindowStrip(spec, wrapped)) {
      rec.avoidedWindowStrips += 1;
      return clampToOptionBLandStrip(wrapped, spec);
    }
    return wrapped;
  }

  function resolveTargetAglM(rec: CompanionRecord): number {
    if (rec.preset.cruiseAglM <= 0) return 0;
    const persona = getAgentPersona(rec.personaId);
    return Math.max(8, rec.preset.cruiseAglM + persona.altitudeOffsetM);
  }

  function resolveGoalTarget(
    rec: CompanionRecord,
    goal: AgentExplorerGoal,
    playerPos: RingPos,
  ): { readonly targetPos: RingPos; readonly label: string } {
    const cur = footPos(rec);
    const C = spec.circumferenceM;
    const isGround = rec.preset.navMode === 'walk';
    const persona = getAgentPersona(rec.personaId);
    const hopScale = persona.waypointHopScale;

    if (goal === 'follow') {
      const idx = Math.max(0, companions.indexOf(rec));
      const flankDist = rec.preset.cruiseAglM > 0 ? 28 + idx * 14 : 12 + idx * 5;
      const angle = idx * ((Math.PI * 2) / 3) + 0.4;
      const targetPos = safeGroundTarget(rec, {
        ts0: playerPos.ts0,
        s: playerPos.s + Math.cos(angle) * flankDist,
        u: playerPos.u + Math.sin(angle) * flankDist,
        h: playerPos.h,
      });
      return { targetPos, label: 'Explorer flank' };
    }

    if (goal === 'orbit_horizon') {
      rec.orbitAngleRad = wrapAngle(rec.orbitAngleRad + Math.PI / 3);
      const baseOrbitR =
        rec.preset.navMode === 'ship' ? 380 : rec.preset.navMode === 'flycycle' ? 210 : 85;
      const orbitR = Math.round(baseOrbitR * hopScale);
      const targetPos = safeGroundTarget(rec, {
        ts0: playerPos.ts0,
        s: playerPos.s + Math.cos(rec.orbitAngleRad) * orbitR,
        u: playerPos.u + Math.sin(rec.orbitAngleRad) * orbitR,
        h: playerPos.h,
      });
      const deg = Math.round((((rec.orbitAngleRad * RAD_TO_DEG) % 360) + 360) % 360);
      return { targetPos, label: `Horizon orbit ${deg}°` };
    }

    if (goal === 'high_peak') {
      const peaks = scoutCandidates(rec.world, 'overlook', {
        ground: terrain.ground,
        radiusM: Math.round((isGround ? 2_500 : 8_000) * hopScale),
        maxItems: 4,
      }).filter((cand) => !isGround || !isOptionBWindowStrip(spec, cand.pos));
      const pick = peaks[rec.wanderIndex % Math.max(1, peaks.length)];
      if (pick && dist2D(cur, pick.pos, C) > 20) {
        return {
          targetPos: safeGroundTarget(rec, pick.pos),
          label: pick.summary || 'High overlook',
        };
      }
      // Deterministic radial hill-climb probe when no named overlook landmark sits nearby.
      const probeDist = Math.round((isGround ? 140 : 420) * hopScale);
      let bestPos = safeGroundTarget(rec, cur);
      let bestH = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + rec.wanderIndex * 0.37;
        const cand = wrapRingPos(
          {
            ts0: cur.ts0,
            s: cur.s + Math.cos(a) * probeDist,
            u: cur.u + Math.sin(a) * probeDist,
            h: cur.h,
          },
          spec,
        );
        if (isGround && isOptionBWindowStrip(spec, cand)) continue;
        const h = safeGroundH(terrain.ground, cand);
        if (h > bestH) {
          bestH = h;
          bestPos = { ...cand, h };
        }
      }
      return {
        targetPos: safeGroundTarget(rec, bestPos),
        label: `Ridge crest (${Math.round(Number.isFinite(bestH) ? bestH : cur.h)} m)`,
      };
    }

    // Persona-specialized landmark/patrol routing:
    if (persona.id === 'oneill_strip_patrol') {
      const stripInfo = classifyAgentStripStatus(spec, cur);
      const uHop = Math.round((isGround ? 180 : 420) * hopScale);
      const uDir = rec.wanderIndex % 2 === 0 ? 1 : -1;
      if (stripInfo.stripCount >= 2 && C > 0) {
        const pairs = Math.max(1, Math.floor(stripInfo.stripCount / 2));
        const landIdx =
          stripInfo.stripStatus === 'land'
            ? stripInfo.stripIndex
            : (stripInfo.stripIndex + 1) % stripInfo.stripCount;
        const stripLenM = C / stripInfo.stripCount;
        const centerAbsS = floorMod((landIdx + 0.5) * stripLenM, C);
        const ts0 = Math.floor(centerAbsS / TILE_BASE_M);
        const s = centerAbsS - ts0 * TILE_BASE_M;
        const targetPos = safeGroundTarget(rec, {
          ts0,
          s,
          u: clampU(cur.u + uDir * uHop, spec),
          h: cur.h,
        });
        const landNum = Math.min(pairs, Math.floor(landIdx / 2) + 1);
        return {
          targetPos,
          label: `Land Strip ${landNum}/${pairs} patrol`,
        };
      }
      const corridorHop = Math.round((isGround ? 180 : 420) * hopScale);
      const targetPos = safeGroundTarget(rec, {
        ts0: cur.ts0,
        s: cur.s + corridorHop,
        u: clampU(cur.u + uDir * Math.round(corridorHop * 0.3), spec),
        h: cur.h,
      });
      return { targetPos, label: 'Rim corridor patrol' };
    }

    if (persona.id === 'coastal_scout') {
      const probeDist = Math.round((isGround ? 140 : 320) * hopScale);
      let bestCoastal: RingPos | null = null;
      let bestScore = Number.POSITIVE_INFINITY;
      let bestCoastalH = 0;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + rec.wanderIndex * 0.53;
        const cand = wrapRingPos(
          {
            ts0: cur.ts0,
            s: cur.s + Math.cos(a) * probeDist,
            u: cur.u + Math.sin(a) * probeDist,
            h: cur.h,
          },
          spec,
        );
        if (isGround && isOptionBWindowStrip(spec, cand)) continue;
        const h = safeGroundH(terrain.ground, cand);
        if (h >= -2 && h <= 24) {
          const score = Math.abs(h - 4);
          if (score < bestScore) {
            bestScore = score;
            bestCoastal = { ...cand, h };
            bestCoastalH = h;
          }
        }
      }
      if (bestCoastal && dist2D(cur, bestCoastal, C) > 20) {
        return {
          targetPos: safeGroundTarget(rec, bestCoastal),
          label: `Coastal shelf (${Math.round(bestCoastalH)} m)`,
        };
      }
    }

    if (goal === 'scenic_circuit') {
      if (rec.circuitStops.length === 0) {
        rec.circuitStops = buildScenicCircuitStops(spec, cur, spec.generator);
        rec.circuitIndex = 0;
      }
      const stop = rec.circuitStops[rec.circuitIndex % rec.circuitStops.length];
      if (stop) {
        return {
          targetPos: safeGroundTarget(rec, stop.pos),
          label: stop.label,
        };
      }
    }

    // Default: 'landmark' — query real scoutCandidates, then featuresNear, then scenic bearing.
    const scoutGoals = ['ruin', 'waterfall', 'overlook', 'transit'] as const;
    for (const sg of scoutGoals) {
      const cands = scoutCandidates(rec.world, sg, {
        ground: terrain.ground,
        radiusM: Math.round((isGround ? 2_500 : 8_000) * hopScale),
        maxItems: 4,
      }).filter((cand) => !isGround || !isOptionBWindowStrip(spec, cand.pos));
      const pick = cands[rec.wanderIndex % Math.max(1, cands.length)];
      if (pick && dist2D(cur, pick.pos, C) > 20) {
        return {
          targetPos: safeGroundTarget(rec, pick.pos),
          label: pick.summary || `Landmark (${pick.subkind})`,
        };
      }
    }

    try {
      const nearby = featuresNear(terrain.ctx, cur, Math.round(4_000 * hopScale)).filter(
        (f) => !isGround || !isOptionBWindowStrip(spec, f.pos),
      );
      const feat = nearby[rec.wanderIndex % Math.max(1, nearby.length)];
      if (feat) {
        const fPos = safeGroundTarget(rec, {
          ts0: cur.ts0,
          s: cur.s + deltaPosS(cur, feat.pos, C),
          u: feat.pos.u,
          h: feat.pos.h,
        });
        if (dist2D(cur, fPos, C) > 20) {
          return {
            targetPos: fPos,
            label: `${feat.kind} landmark`,
          };
        }
      }
    } catch {
      // Fall back to deterministic scenic bearing below.
    }

    const bearingRad = ((rec.wanderIndex * 73 + 25) % 360) * (Math.PI / 180);
    const hopDist = Math.round((isGround ? 140 : 340) * hopScale);
    const fallbackPos = safeGroundTarget(rec, {
      ts0: cur.ts0,
      s: cur.s + Math.cos(bearingRad) * hopDist,
      u: cur.u + Math.sin(bearingRad) * hopDist,
      h: cur.h,
    });
    return {
      targetPos: fallbackPos,
      label: `Sector survey ${Math.round((bearingRad * RAD_TO_DEG) % 360)}°`,
    };
  }

  function assignAutopilot(rec: CompanionRecord, playerPos: RingPos, reason?: string): void {
    const resolved = resolveGoalTarget(rec, rec.goal, playerPos);
    const persona = getAgentPersona(rec.personaId);
    rec.targetLabel = resolved.label;
    rec.autopilot = createAutopilotState(rec.world, {
      target: { kind: 'pos', pos: resolved.targetPos },
      mode: rec.preset.navMode,
      run: true,
      maxDurationS: persona.waypointCadenceS,
    });
    const cur = footPos(rec);
    const ds = deltaPosS(cur, resolved.targetPos, spec.circumferenceM);
    const du = resolved.targetPos.u - cur.u;
    rec.distanceToGoalM = Math.round(Math.hypot(ds, du) * 10) / 10;
    rec.bearingDeg =
      Math.round(((((Math.atan2(du, ds) * RAD_TO_DEG) % 360) + 360) % 360) * 10) / 10;
    rec.status = 'moving';
    if (reason) pushReasoning(rec, reason);
  }

  function refreshPerception(rec: CompanionRecord): void {
    try {
      rec.surroundings = observeSurroundings(rec.world, {
        ground: terrain.ground,
        radiusM: rec.preset.navMode === 'walk' ? 1_200 : 3_000,
        maxItems: 8,
      });
    } catch {
      rec.surroundings = null;
    }
    try {
      rec.grid = sampleLocalGrid(rec.world, {
        size: 17,
        stepM: rec.preset.gridStepM,
        ground: terrain.ground,
        ctx: terrain.ctx,
      });
    } catch {
      rec.grid = null;
    }
  }

  function deriveIntent(
    rec: CompanionRecord,
    pos: Readonly<RingPos>,
    stripStatus: AgentHabitatStripStatus,
  ): string {
    if (rec.paused) return 'Holding Position';
    if (rec.skirtedWindowS > 0) return 'Skirting Window Strip';
    if (stripStatus === 'window' && rec.preset.cruiseAglM > 0) return 'Gliding Across Cavity';
    if (rec.autopilot.recoveryPhase !== 'none') return 'Negotiating Steep Terrain';
    if (rec.goal === 'follow') return 'Following Explorer';
    if (rec.goal === 'scenic_circuit') {
      const total = Math.max(1, rec.circuitStops.length);
      const idx = (rec.circuitIndex % total) + 1;
      return `Scenic Circuit · Stop ${idx}/${total}`;
    }
    if (rec.goal === 'orbit_horizon') {
      return spec.ends === 'caps' ? 'Gliding Across Cavity' : 'Orbiting Horizon';
    }
    if (rec.personaId === 'coastal_scout') return 'Coastal Scout · Shoreline Sweep';
    if (rec.personaId === 'oneill_strip_patrol') {
      return spec.ends === 'caps'
        ? "O'Neill Strip Patrol · Land Corridor"
        : 'Strip Patrol · Rim Corridor';
    }
    if (rec.personaId === 'high_soarer') return 'High Soarer · Thermal Vista';
    if (rec.goal === 'high_peak' || pos.h > 250) return 'Climbing Alpine Ridge';
    if (pos.h <= 25) return 'Surveying Coastline';
    return 'Surveying Terrain';
  }

  function toSnapshot(rec: CompanionRecord): AgentExplorerSnapshot {
    const pos = footPos(rec);
    const strip = classifyAgentStripStatus(spec, pos);
    const effectiveGravityG = computeCompanionGravityG(spec, pos.h);
    const isCylinder = spec.ends === 'caps';
    const intent = deriveIntent(rec, pos, strip.stripStatus);
    const persona = getAgentPersona(rec.personaId);
    const gen = resolveGeneratorCommentary(spec.generator ?? DEFAULT_WORLD_GENERATOR);
    const biomeLabel = describeSurfaceBiome(rec.grid, pos.h);
    return {
      id: rec.id,
      presetId: rec.preset.id,
      personaId: persona.id,
      personaLabel: persona.label,
      name: rec.preset.name,
      form: rec.preset.form,
      goal: rec.goal,
      paused: rec.paused,
      pos,
      yawRad: rec.world.view.yaw,
      pitchRad: rec.pitchRad,
      velS: Math.round(rec.velS * 100) / 100,
      velU: Math.round(rec.velU * 100) / 100,
      velH: Math.round(rec.velH * 100) / 100,
      bearingDeg: rec.bearingDeg,
      distanceToGoalM: rec.distanceToGoalM,
      status: rec.status,
      recoveryPhase: rec.autopilot.recoveryPhase,
      targetLabel: rec.targetLabel,
      intent,
      generatorId: gen.id,
      generatorLabel: gen.label,
      biomeLabel,
      effectiveGravityG,
      stripStatus: strip.stripStatus,
      stripIndex: strip.stripIndex,
      stripCount: strip.stripCount,
      avoidedWindowStrips: rec.avoidedWindowStrips,
      isCylinder,
      circuit:
        rec.goal === 'scenic_circuit' && rec.circuitStops.length > 0
          ? {
              stopIndex: rec.circuitIndex % rec.circuitStops.length,
              totalStops: rec.circuitStops.length,
              stopLabel:
                rec.circuitStops[rec.circuitIndex % rec.circuitStops.length]?.label ??
                rec.targetLabel,
              bearingDeg: rec.bearingDeg,
              distanceM: rec.distanceToGoalM,
              stops: rec.circuitStops.map((s) => ({ ...s, pos: { ...s.pos } })),
            }
          : null,
      reasoning: rec.reasoning.map((r) => ({ ...r })),
      grid: rec.grid,
      surroundings: rec.surroundings,
      worldSignals: { ...signalState },
    };
  }

  return {
    get spec(): RingSpec {
      return spec;
    },
    get selectedId(): string | null {
      return selectedId;
    },
    get count(): number {
      return companions.length;
    },

    setRing(nextSpec: RingSpec, originPos: RingPos): void {
      spec = nextSpec;
      terrain = getRingTerrain(nextSpec);
      lastPlayerPos = wrapRingPos(originPos, spec);
      companions.length = 0;
      selectedId = null;
      signalState = createEmptyWorldSignalsState();
    },

    spawn(
      presetId: AgentExplorerPresetId,
      originPos?: RingPos,
      personaId: AgentExplorerPersonaId = DEFAULT_AGENT_PERSONA_ID,
    ): AgentExplorerSnapshot | null {
      if (companions.length >= MAX_AGENT_COMPANIONS) return null;
      const preset = findPreset(presetId);
      const persona = getAgentPersona(personaId);
      const anchor = wrapRingPos(originPos ?? lastPlayerPos, spec);
      lastPlayerPos = anchor;

      const slot = companions.length;
      const spawnAngle = slot * 1.9 + 0.35;
      const spawnDist = preset.cruiseAglM > 0 ? 32 + slot * 12 : 16 + slot * 7;
      const rawBasePos = wrapRingPos(
        {
          ts0: anchor.ts0,
          s: anchor.s + Math.cos(spawnAngle) * spawnDist,
          u: anchor.u + Math.sin(spawnAngle) * spawnDist,
          h: anchor.h,
        },
        spec,
      );
      const avoidedAtSpawn = preset.navMode === 'walk' && isOptionBWindowStrip(spec, rawBasePos);
      const basePos = avoidedAtSpawn ? clampToOptionBLandStrip(rawBasePos, spec) : rawBasePos;
      const groundH = safeGroundH(terrain.ground, basePos);
      const effectiveAglM =
        preset.cruiseAglM > 0 ? Math.max(8, preset.cruiseAglM + persona.altitudeOffsetM) : 0;
      const spawnH =
        effectiveAglM > 0
          ? clampAirborneCylinderAltitude(Math.max(0, groundH) + effectiveAglM + EYE_HEIGHT_M, spec)
          : groundH + EYE_HEIGHT_M;

      const world = createWorld(preset.navMode === 'walk' ? [] : ['fly']);
      const startPos: RingPos = { ...basePos, h: spawnH };
      setRing(world, spec, startPos, [spawnAngle, 0]);

      const id = `agent:${preset.id}-${nextSeq++}`;
      const initialGoal =
        persona.id === DEFAULT_AGENT_PERSONA_ID ? preset.defaultGoal : persona.defaultGoal;
      const rec: CompanionRecord = {
        id,
        preset,
        world,
        personaId: persona.id,
        goal: initialGoal,
        paused: false,
        autopilot: createAutopilotState(world, {
          target: { kind: 'pos', pos: startPos },
          mode: preset.navMode,
        }),
        status: 'moving',
        targetLabel: AGENT_GOAL_LABELS[initialGoal],
        bearingDeg: 0,
        distanceToGoalM: 0,
        pitchRad: 0,
        velS: 0,
        velU: 0,
        velH: 0,
        simTimeS: 0,
        orbitAngleRad: spawnAngle,
        wanderIndex: slot,
        senseCooldownS: 0,
        skirtedWindowS: 0,
        avoidedWindowStrips: avoidedAtSpawn ? 1 : 0,
        lastRecoveryPhase: 'none',
        circuitStops: [],
        circuitIndex: 0,
        reasoning: [],
        grid: null,
        surroundings: null,
      };

      companions.push(rec);
      assignAutopilot(
        rec,
        anchor,
        `Deployed ${preset.name} (${persona.label}) → ${AGENT_GOAL_LABELS[rec.goal]}`,
      );
      refreshPerception(rec);
      if (selectedId === null) selectedId = id;
      return toSnapshot(rec);
    },

    dismiss(id: string): boolean {
      const idx = companions.findIndex((c) => c.id === id);
      if (idx < 0) return false;
      companions.splice(idx, 1);
      if (selectedId === id) {
        selectedId = companions[0]?.id ?? null;
      }
      return true;
    },

    dismissAll(): void {
      companions.length = 0;
      selectedId = null;
      signalState = createEmptyWorldSignalsState();
    },

    select(id: string | null): void {
      if (id === null) {
        selectedId = null;
        return;
      }
      const rec = companions.find((c) => c.id === id);
      if (rec) {
        selectedId = id;
        refreshPerception(rec);
      }
    },

    setGoal(id: string, goal: AgentExplorerGoal, playerPos?: RingPos): boolean {
      const rec = companions.find((c) => c.id === id);
      if (!rec) return false;
      const anchor = playerPos ? wrapRingPos(playerPos, spec) : lastPlayerPos;
      lastPlayerPos = anchor;
      rec.goal = goal;
      if (goal === 'scenic_circuit') {
        rec.circuitStops = buildScenicCircuitStops(spec, footPos(rec), spec.generator);
        rec.circuitIndex = 0;
      }
      rec.wanderIndex++;
      assignAutopilot(rec, anchor, `Goal switched → ${AGENT_GOAL_LABELS[goal]}`);
      refreshPerception(rec);
      return true;
    },

    startScenicCircuit(id?: string | null, playerPos?: RingPos): AgentExplorerSnapshot | null {
      const anchor = playerPos ? wrapRingPos(playerPos, spec) : lastPlayerPos;
      lastPlayerPos = anchor;
      let rec =
        (id ? companions.find((c) => c.id === id) : undefined) ??
        (selectedId ? companions.find((c) => c.id === selectedId) : undefined) ??
        companions[0];
      if (!rec) {
        const spawned = this.spawn('surveyor', anchor, DEFAULT_AGENT_PERSONA_ID);
        if (!spawned) return null;
        rec = companions.find((c) => c.id === spawned.id);
      }
      if (!rec) return null;
      selectedId = rec.id;
      rec.paused = false;
      rec.goal = 'scenic_circuit';
      rec.circuitStops = buildScenicCircuitStops(spec, anchor, spec.generator);
      rec.circuitIndex = 0;
      rec.wanderIndex++;
      assignAutopilot(
        rec,
        anchor,
        `Scenic Circuit started (${rec.circuitStops.length} stops) → ${rec.circuitStops[0]?.label ?? 'Stop 1/4'}`,
      );
      refreshPerception(rec);
      return toSnapshot(rec);
    },

    setPersona(id: string, personaId: AgentExplorerPersonaId, playerPos?: RingPos): boolean {
      const rec = companions.find((c) => c.id === id);
      if (!rec) return false;
      const persona = getAgentPersona(personaId);
      const anchor = playerPos ? wrapRingPos(playerPos, spec) : lastPlayerPos;
      lastPlayerPos = anchor;
      rec.personaId = persona.id;
      if (rec.goal !== 'follow') {
        rec.goal = persona.defaultGoal;
      }
      rec.wanderIndex++;
      assignAutopilot(
        rec,
        anchor,
        formatPersonaReasoning(persona.id, spec.generator, 'switched', rec.targetLabel),
      );
      refreshPerception(rec);
      return true;
    },

    setPaused(id: string, paused: boolean): boolean {
      const rec = companions.find((c) => c.id === id);
      if (!rec) return false;
      if (rec.paused === paused) return true;
      rec.paused = paused;
      if (paused) {
        rec.velS = 0;
        rec.velU = 0;
        rec.velH = 0;
        pushReasoning(rec, 'Paused — holding position & perception lock');
      } else {
        pushReasoning(rec, `Resumed → ${rec.targetLabel}`);
      }
      return true;
    },

    step(dtS: number, playerPos?: RingPos): void {
      if (!Number.isFinite(dtS) || dtS <= 0) return;
      const dt = Math.max(0.001, Math.min(0.25, dtS));
      if (playerPos) lastPlayerPos = wrapRingPos(playerPos, spec);

      for (const rec of companions) {
        if (rec.paused) continue;
        rec.simTimeS += dt;
        rec.skirtedWindowS = Math.max(0, rec.skirtedWindowS - dt);
        rec.world.tick += 1;
        rec.world.clock.timeS = rec.simTimeS;

        // Refresh follow target if the player has moved significantly.
        if (rec.goal === 'follow') {
          const targetGap = dist2D(rec.autopilot.targetPos, lastPlayerPos, spec.circumferenceM);
          if (targetGap > FOLLOW_RETARGET_DIST_M + (rec.preset.cruiseAglM > 0 ? 32 : 16)) {
            assignAutopilot(rec, lastPlayerPos);
          }
        }

        const res = stepAutopilot(rec.world, rec.autopilot, dt, terrain.ground, null);
        rec.status = res.status;
        rec.bearingDeg = res.bearingDeg;
        rec.distanceToGoalM = res.distanceRemainingM;

        if (rec.autopilot.recoveryPhase !== rec.lastRecoveryPhase) {
          if (rec.autopilot.recoveryPhase !== 'none') {
            pushReasoning(
              rec,
              `Obstacle recovery (${rec.autopilot.recoveryPhase}) — slope ${Math.round(res.stuckHint.slopeDegAhead)}°`,
            );
          }
          rec.lastRecoveryPhase = rec.autopilot.recoveryPhase;
        }

        if (res.status === 'moving') {
          const yaw = res.lookYawRad;
          rec.world.view.yaw = yaw;

          const moveForward = res.input.moveY;
          const moveRight = res.input.moveX;
          const dirS = Math.cos(yaw) * moveForward - Math.sin(yaw) * moveRight;
          const dirU = Math.sin(yaw) * moveForward + Math.cos(yaw) * moveRight;
          const mag = Math.hypot(dirS, dirU);
          const sprintBoost = (res.input.buttons & INPUT_BUTTONS.run) !== 0 ? 1.12 : 0.85;
          const persona = getAgentPersona(rec.personaId);
          const speed = rec.preset.cruiseSpeedMps * persona.speedScale * sprintBoost;

          const velS = mag > 1e-4 ? (dirS / mag) * speed * Math.min(1, mag) : 0;
          const velU = mag > 1e-4 ? (dirU / mag) * speed * Math.min(1, mag) : 0;

          const prev = rec.world.view.pos;
          let moved = wrapRingPos(
            {
              ts0: prev.ts0,
              s: prev.s + velS * dt,
              u: prev.u + velU * dt,
              h: prev.h,
            },
            spec,
          );
          if (rec.preset.navMode === 'walk' && isOptionBWindowStrip(spec, moved)) {
            moved = clampToOptionBLandStrip(moved, spec);
            rec.avoidedWindowStrips += 1;
            rec.skirtedWindowS = 2.0;
            rec.wanderIndex++;
            pushReasoning(
              rec,
              formatPersonaReasoning(rec.personaId, spec.generator, 'skirted', rec.targetLabel),
            );
            assignAutopilot(rec, lastPlayerPos);
          }
          const groundH = safeGroundH(terrain.ground, moved);
          const targetAglM = resolveTargetAglM(rec);
          const desiredH =
            targetAglM > 0
              ? clampAirborneCylinderAltitude(
                  Math.max(0, groundH) + targetAglM + EYE_HEIGHT_M,
                  spec,
                )
              : groundH + EYE_HEIGHT_M;
          const hLerp = Math.min(1, dt * (targetAglM > 0 ? 2.5 : 8));
          const lerpedH = prev.h + (desiredH - prev.h) * hLerp;
          const nextH = targetAglM > 0 ? clampAirborneCylinderAltitude(lerpedH, spec) : lerpedH;
          const velH = (nextH - prev.h) / dt;

          rec.world.view.prev = { ...prev };
          rec.world.view.pos = { ...moved, h: nextH };
          rec.velS = velS;
          rec.velU = velU;
          rec.velH = velH;
          rec.pitchRad = Math.max(-0.45, Math.min(0.45, Math.atan2(velH, Math.max(2, speed))));
        } else {
          rec.velS = 0;
          rec.velU = 0;
          rec.velH = 0;
          rec.pitchRad = 0;
          rec.wanderIndex++;
          if (rec.goal === 'scenic_circuit' && rec.circuitStops.length > 0) {
            rec.circuitIndex = (rec.circuitIndex + 1) % rec.circuitStops.length;
          }
          const prevLabel = rec.targetLabel;
          const note =
            res.status === 'arrived'
              ? formatPersonaReasoning(rec.personaId, spec.generator, 'arrived', prevLabel)
              : res.status === 'stuck'
                ? `Steep terrain at ${prevLabel} → re-routing`
                : `Leg timed out near ${prevLabel} → selecting fresh target`;
          assignAutopilot(rec, lastPlayerPos, note);
        }

        rec.senseCooldownS -= dt;
        if (rec.senseCooldownS <= 0 && (rec.id === selectedId || rec.grid === null)) {
          rec.senseCooldownS = PERCEPTION_INTERVAL_S;
          refreshPerception(rec);
        }
      }
    },

    observeWorldSignal(signal: AgentWorldSignalRecord): void {
      signalState = {
        shelter: signal.kind === 'shelter' ? signal : signalState.shelter,
        fauna: signal.kind === 'fauna' ? signal : signalState.fauna,
        transit: signal.kind === 'transit' ? signal : signalState.transit,
        lastEventKind: signal.kind,
        receivedCount: signalState.receivedCount + 1,
      };
      const targetRec =
        (selectedId ? companions.find((c) => c.id === selectedId) : undefined) ?? companions[0];
      if (targetRec) {
        const gen = resolveGeneratorCommentary(spec.generator ?? DEFAULT_WORLD_GENERATOR);
        pushReasoning(targetRec, formatWorldSignalReasoning(signal, gen.label));
      }
    },

    worldSignals(): AgentWorldSignalsState {
      return { ...signalState };
    },

    snapshots(): AgentExplorerSnapshot[] {
      return companions.map(toSnapshot);
    },

    selectedSnapshot(): AgentExplorerSnapshot | null {
      const rec =
        (selectedId ? companions.find((c) => c.id === selectedId) : undefined) ?? companions[0];
      return rec ? toSnapshot(rec) : null;
    },

    toAvatarsBridgeDetail(
      ringKey: string,
      bridgeOpts?: { readonly hideAgents?: boolean; readonly clear?: boolean },
    ): ExplorerAvatarsBridgeDetail {
      const clear = Boolean(bridgeOpts?.clear);
      const hideAgents = Boolean(bridgeOpts?.hideAgents);
      const avatars: ExplorerAvatarBridgeItem[] = clear
        ? []
        : companions.map((rec) => ({
            id: rec.id,
            actorKind: 'agent',
            form: rec.preset.form,
            pos: footPos(rec),
            yawRad: rec.world.view.yaw,
            pitchRad: rec.pitchRad,
            velS: rec.velS,
            velU: rec.velU,
            velH: rec.velH,
          }));
      return {
        ringKey,
        hideAgents,
        clear,
        avatars,
      };
    },
  };
}
