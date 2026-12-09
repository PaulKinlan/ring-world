// Autonomous 1-3 AI Explorer Companion engine (`?flags=agent-explorer`).
// Runs real `@arcward/sim` `agent-api` (`createAutopilotState`, `stepAutopilot`,
// `observeSurroundings`, `sampleLocalGrid`, `scoutCandidates`) over `@arcward/worldgen`
// terrain with cached `RingContext`/`Ground`, wrap-safe ring motion, and `ExplorerAvatarsPass` output.
import {
  deltaPosS,
  type Ground,
  INPUT_BUTTONS,
  normalisePos,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import {
  type AgentAutopilotState,
  type AgentAutopilotStatus,
  type AgentLocalGrid,
  type AgentSurroundings,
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
  AGENT_EXPLORER_PRESETS,
  AGENT_GOAL_LABELS,
  type AgentExplorerGoal,
  type AgentExplorerPreset,
  type AgentExplorerPresetId,
  type AgentExplorerSnapshot,
  type AgentReasoningEntry,
  type ExplorerAvatarBridgeItem,
  type ExplorerAvatarsBridgeDetail,
  MAX_AGENT_COMPANIONS,
  MAX_REASONING_ENTRIES,
} from './types.ts';

const EYE_HEIGHT_M = 1.65;
const RIM_MARGIN_M = 120;
const RAD_TO_DEG = 180 / Math.PI;
const PERCEPTION_INTERVAL_S = 0.5;
const FOLLOW_RETARGET_DIST_M = 12;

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
  lastRecoveryPhase: string;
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
  spawn(presetId: AgentExplorerPresetId, originPos?: RingPos): AgentExplorerSnapshot | null;
  dismiss(id: string): boolean;
  dismissAll(): void;
  select(id: string | null): void;
  setGoal(id: string, goal: AgentExplorerGoal, playerPos?: RingPos): boolean;
  setPaused(id: string, paused: boolean): boolean;
  step(dtS: number, playerPos?: RingPos): void;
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

  function resolveGoalTarget(
    rec: CompanionRecord,
    goal: AgentExplorerGoal,
    playerPos: RingPos,
  ): { readonly targetPos: RingPos; readonly label: string } {
    const cur = footPos(rec);
    const C = spec.circumferenceM;

    if (goal === 'follow') {
      const idx = Math.max(0, companions.indexOf(rec));
      const flankDist = rec.preset.cruiseAglM > 0 ? 28 + idx * 14 : 12 + idx * 5;
      const angle = idx * ((Math.PI * 2) / 3) + 0.4;
      const targetPos = wrapRingPos(
        {
          ts0: playerPos.ts0,
          s: playerPos.s + Math.cos(angle) * flankDist,
          u: playerPos.u + Math.sin(angle) * flankDist,
          h: playerPos.h,
        },
        spec,
      );
      return { targetPos, label: 'Explorer flank' };
    }

    if (goal === 'orbit_horizon') {
      rec.orbitAngleRad = wrapAngle(rec.orbitAngleRad + Math.PI / 3);
      const orbitR =
        rec.preset.navMode === 'ship' ? 380 : rec.preset.navMode === 'flycycle' ? 210 : 85;
      const targetPos = wrapRingPos(
        {
          ts0: playerPos.ts0,
          s: playerPos.s + Math.cos(rec.orbitAngleRad) * orbitR,
          u: playerPos.u + Math.sin(rec.orbitAngleRad) * orbitR,
          h: playerPos.h,
        },
        spec,
      );
      const deg = Math.round((((rec.orbitAngleRad * RAD_TO_DEG) % 360) + 360) % 360);
      return { targetPos, label: `Horizon orbit ${deg}°` };
    }

    if (goal === 'high_peak') {
      const peaks = scoutCandidates(rec.world, 'overlook', {
        ground: terrain.ground,
        radiusM: rec.preset.navMode === 'walk' ? 2_500 : 8_000,
        maxItems: 4,
      });
      const pick = peaks[rec.wanderIndex % Math.max(1, peaks.length)];
      if (pick && dist2D(cur, pick.pos, C) > 20) {
        return {
          targetPos: wrapRingPos(pick.pos, spec),
          label: pick.summary || 'High overlook',
        };
      }
      // Deterministic radial hill-climb probe when no named overlook landmark sits nearby.
      const probeDist = rec.preset.navMode === 'walk' ? 140 : 420;
      let bestPos = cur;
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
        const h = safeGroundH(terrain.ground, cand);
        if (h > bestH) {
          bestH = h;
          bestPos = { ...cand, h };
        }
      }
      return {
        targetPos: bestPos,
        label: `Ridge crest (${Math.round(bestH)} m)`,
      };
    }

    // Default: 'landmark' — query real scoutCandidates, then featuresNear, then scenic bearing.
    const scoutGoals = ['ruin', 'waterfall', 'overlook', 'transit'] as const;
    for (const sg of scoutGoals) {
      const cands = scoutCandidates(rec.world, sg, {
        ground: terrain.ground,
        radiusM: rec.preset.navMode === 'walk' ? 2_500 : 8_000,
        maxItems: 4,
      });
      const pick = cands[rec.wanderIndex % Math.max(1, cands.length)];
      if (pick && dist2D(cur, pick.pos, C) > 20) {
        return {
          targetPos: wrapRingPos(pick.pos, spec),
          label: pick.summary || `Landmark (${pick.subkind})`,
        };
      }
    }

    try {
      const nearby = featuresNear(terrain.ctx, cur, 4_000);
      const feat = nearby[rec.wanderIndex % Math.max(1, nearby.length)];
      if (feat) {
        const fPos = wrapRingPos(
          {
            ts0: cur.ts0,
            s: cur.s + deltaPosS(cur, feat.pos, C),
            u: feat.pos.u,
            h: feat.pos.h,
          },
          spec,
        );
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
    const hopDist = rec.preset.navMode === 'walk' ? 140 : 340;
    const fallbackPos = wrapRingPos(
      {
        ts0: cur.ts0,
        s: cur.s + Math.cos(bearingRad) * hopDist,
        u: cur.u + Math.sin(bearingRad) * hopDist,
        h: cur.h,
      },
      spec,
    );
    return {
      targetPos: fallbackPos,
      label: `Sector survey ${Math.round((bearingRad * RAD_TO_DEG) % 360)}°`,
    };
  }

  function assignAutopilot(rec: CompanionRecord, playerPos: RingPos, reason?: string): void {
    const resolved = resolveGoalTarget(rec, rec.goal, playerPos);
    rec.targetLabel = resolved.label;
    rec.autopilot = createAutopilotState(rec.world, {
      target: { kind: 'pos', pos: resolved.targetPos },
      mode: rec.preset.navMode,
      run: true,
      maxDurationS: 120,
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

  function toSnapshot(rec: CompanionRecord): AgentExplorerSnapshot {
    const pos = footPos(rec);
    return {
      id: rec.id,
      presetId: rec.preset.id,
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
      reasoning: rec.reasoning.map((r) => ({ ...r })),
      grid: rec.grid,
      surroundings: rec.surroundings,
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
    },

    spawn(presetId: AgentExplorerPresetId, originPos?: RingPos): AgentExplorerSnapshot | null {
      if (companions.length >= MAX_AGENT_COMPANIONS) return null;
      const preset = findPreset(presetId);
      const anchor = wrapRingPos(originPos ?? lastPlayerPos, spec);
      lastPlayerPos = anchor;

      const slot = companions.length;
      const spawnAngle = slot * 1.9 + 0.35;
      const spawnDist = preset.cruiseAglM > 0 ? 32 + slot * 12 : 16 + slot * 7;
      const basePos = wrapRingPos(
        {
          ts0: anchor.ts0,
          s: anchor.s + Math.cos(spawnAngle) * spawnDist,
          u: anchor.u + Math.sin(spawnAngle) * spawnDist,
          h: anchor.h,
        },
        spec,
      );
      const groundH = safeGroundH(terrain.ground, basePos);
      const spawnH =
        preset.cruiseAglM > 0
          ? Math.max(0, groundH) + preset.cruiseAglM + EYE_HEIGHT_M
          : groundH + EYE_HEIGHT_M;

      const world = createWorld(preset.navMode === 'walk' ? [] : ['fly']);
      const startPos: RingPos = { ...basePos, h: spawnH };
      setRing(world, spec, startPos, [spawnAngle, 0]);

      const id = `agent:${preset.id}-${nextSeq++}`;
      const rec: CompanionRecord = {
        id,
        preset,
        world,
        goal: preset.defaultGoal,
        paused: false,
        autopilot: createAutopilotState(world, {
          target: { kind: 'pos', pos: startPos },
          mode: preset.navMode,
        }),
        status: 'moving',
        targetLabel: AGENT_GOAL_LABELS[preset.defaultGoal],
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
        lastRecoveryPhase: 'none',
        reasoning: [],
        grid: null,
        surroundings: null,
      };

      companions.push(rec);
      assignAutopilot(
        rec,
        anchor,
        `Deployed ${preset.name} (${preset.role}) → ${AGENT_GOAL_LABELS[rec.goal]}`,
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
      rec.wanderIndex++;
      assignAutopilot(rec, anchor, `Goal switched → ${AGENT_GOAL_LABELS[goal]}`);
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
          const speed = rec.preset.cruiseSpeedMps * sprintBoost;

          const velS = mag > 1e-4 ? (dirS / mag) * speed * Math.min(1, mag) : 0;
          const velU = mag > 1e-4 ? (dirU / mag) * speed * Math.min(1, mag) : 0;

          const prev = rec.world.view.pos;
          const moved = wrapRingPos(
            {
              ts0: prev.ts0,
              s: prev.s + velS * dt,
              u: prev.u + velU * dt,
              h: prev.h,
            },
            spec,
          );
          const groundH = safeGroundH(terrain.ground, moved);
          const desiredH =
            rec.preset.cruiseAglM > 0
              ? Math.max(0, groundH) + rec.preset.cruiseAglM + EYE_HEIGHT_M
              : groundH + EYE_HEIGHT_M;
          const hLerp = Math.min(1, dt * (rec.preset.cruiseAglM > 0 ? 2.5 : 8));
          const nextH = prev.h + (desiredH - prev.h) * hLerp;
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
          const prevLabel = rec.targetLabel;
          const note =
            res.status === 'arrived'
              ? `Reached ${prevLabel} → plotting next waypoint`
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
