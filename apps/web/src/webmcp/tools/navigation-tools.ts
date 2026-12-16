// Movement, locomotion, route planning, and habitat navigation WebMCP tool bindings.
import { fromAbsS, type PathKeyframe, PROTOCOL_VERSION } from '@arcward/core';
import type { AgentNavMode, AgentNavTarget, CraftTier } from '@arcward/sim';
import { heightAt } from '@arcward/worldgen';
import { planWebMcpHabitatNavigation } from '../navigation-v4.ts';
import { planWebMcpRoute, type WebMcpPlanRouteTarget } from '../route-planner.ts';
import { planAutopilotTrajectory } from '../shadow-world.ts';
import {
  WEBMCP_MOVE_MAX_DURATION_S,
  type WebMcpLocomotionResponse,
  type WebMcpMoveResponse,
} from '../types.ts';
import {
  errResult,
  okResult,
  parseRingPos,
  readFiniteNumber,
  type WebMcpSessionHelpers,
  type WebMcpToolBindingEntry,
} from './common.ts';

const DEG_TO_RAD = Math.PI / 180;
const VALID_NAV_MODES = new Set<AgentNavMode>(['walk', 'glide', 'flycycle', 'ship']);
const VALID_CRAFT_TIERS = new Set<CraftTier>(['none', 'suit', 'flycycle', 'ship']);

type NavigationToolName =
  | 'arcward_move_to'
  | 'arcward_set_locomotion'
  | 'arcward_plan_route'
  | 'arcward_navigate_habitat';

export function buildNavigationToolBindings(
  session: WebMcpSessionHelpers,
): Record<NavigationToolName, WebMcpToolBindingEntry> {
  const { rt } = session;
  return {
    arcward_move_to: {
      inputSchema: {
        type: 'object',
        properties: {
          pos: {
            type: 'object',
            properties: {
              ts0: { type: 'integer' },
              s: { type: 'number' },
              u: { type: 'number' },
              h: { type: 'number' },
            },
            required: ['ts0', 's', 'u', 'h'],
          },
          bearingDeg: { type: 'number' },
          distM: { type: 'number', minimum: 1, maximum: 50_000 },
          mode: { type: 'string', enum: ['walk', 'glide', 'flycycle', 'ship'] },
          maxDurationS: { type: 'number', minimum: 0.5, maximum: WEBMCP_MOVE_MAX_DURATION_S },
          run: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_move_to', () => {
          if (session.isMoveInProgress()) {
            return errResult('Another move_to navigation is already in progress.');
          }
          const safeArgs = args && typeof args === 'object' ? args : {};
          const rawMode = safeArgs.mode;
          const mode: AgentNavMode =
            typeof rawMode === 'string' && VALID_NAV_MODES.has(rawMode as AgentNavMode)
              ? (rawMode as AgentNavMode)
              : 'walk';
          const synced = rt.shadow.sync(
            rt.app,
            mode === 'flycycle' || mode === 'ship' ? ['craft'] : [],
          );
          if (!synced) return errResult('World is not initialized yet.');

          let target: AgentNavTarget | null = null;
          const parsedPos = parseRingPos(safeArgs.pos);
          if (parsedPos) {
            target = { kind: 'pos', pos: parsedPos };
          } else {
            const bearingDeg = readFiniteNumber(safeArgs, 'bearingDeg');
            const distM = readFiniteNumber(safeArgs, 'distM');
            if (bearingDeg !== undefined && distM !== undefined && distM > 0) {
              target = { kind: 'bearing', bearingDeg, distM };
            }
          }
          if (!target) {
            return errResult('Provide either { pos: { ts0, s, u, h } } or { bearingDeg, distM }.');
          }

          const maxDurationS =
            readFiniteNumber(safeArgs, 'maxDurationS') ?? WEBMCP_MOVE_MAX_DURATION_S;
          const run = safeArgs.run !== false;

          let aborted = false;
          session.setMoveAbort(() => {
            aborted = true;
          });

          try {
            const planned = planAutopilotTrajectory(synced, {
              target,
              mode,
              maxDurationS,
              run,
            });
            if (aborted || rt.isPaused() || rt.isStopped()) {
              const abortedPayload: WebMcpMoveResponse = {
                status: 'aborted',
                mode,
                keyframesSent: 0,
                elapsedSimS: 0,
                distanceRemainingM: planned.run.distanceRemainingM,
                recoveryAttempts: planned.run.recoveryAttempts,
                finalPos: planned.run.finalPos,
                surroundings: planned.run.surroundings,
              };
              return okResult(abortedPayload);
            }

            let keyframesSent = 0;
            if (rt.app.sim && planned.keyframes.length > 0) {
              if (mode === 'flycycle' || mode === 'ship') {
                rt.app.sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: mode });
              } else {
                rt.app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
              }
              rt.app.sim.send({
                v: PROTOCOL_VERSION,
                type: 'followPath',
                keyframes: planned.keyframes as PathKeyframe[],
              });
              keyframesSent = planned.keyframes.length;
            }

            const payload: WebMcpMoveResponse = {
              status: planned.run.status,
              mode,
              keyframesSent,
              elapsedSimS: planned.run.elapsedSimS,
              distanceRemainingM: planned.run.distanceRemainingM,
              recoveryAttempts: planned.run.recoveryAttempts,
              finalPos: planned.run.finalPos,
              surroundings: planned.run.surroundings,
            };
            return okResult(payload);
          } finally {
            session.setMoveAbort(null);
          }
        }),
    },
    arcward_set_locomotion: {
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['walk', 'fly'] },
          craftTier: { type: 'string', enum: ['none', 'suit', 'flycycle', 'ship'] },
          yawDeg: { type: 'number' },
          pitchDeg: { type: 'number', minimum: -85, maximum: 85 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_set_locomotion', () => {
          const sim = rt.app?.sim;
          if (!sim) return errResult('Sim worker channel is not available.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const mode: 'walk' | 'fly' = safeArgs.mode === 'fly' ? 'fly' : 'walk';
          if (safeArgs.mode === 'walk' || safeArgs.mode === 'fly') {
            sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode });
          }

          let craftTier: CraftTier | undefined;
          if (
            typeof safeArgs.craftTier === 'string' &&
            VALID_CRAFT_TIERS.has(safeArgs.craftTier as CraftTier)
          ) {
            craftTier = safeArgs.craftTier as CraftTier;
            sim.send({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: craftTier });
          }

          const yawDeg = readFiniteNumber(safeArgs, 'yawDeg');
          const pitchDeg = readFiniteNumber(safeArgs, 'pitchDeg');
          let lookApplied: readonly [number, number] | undefined;
          if (yawDeg !== undefined || pitchDeg !== undefined) {
            const live = rt.app.readLiveView?.();
            const cur = rt.app.readCurrentView?.();
            const pos = live?.pos ?? cur?.pos;
            const curLook = live?.look ?? cur?.look ?? [0, 0];
            if (pos) {
              const targetYaw = yawDeg !== undefined ? yawDeg * DEG_TO_RAD : curLook[0];
              const clampedPitchDeg =
                pitchDeg !== undefined ? Math.max(-85, Math.min(85, pitchDeg)) : undefined;
              const targetPitch =
                clampedPitchDeg !== undefined ? clampedPitchDeg * DEG_TO_RAD : curLook[1];
              sim.send({
                v: PROTOCOL_VERSION,
                type: 'followPath',
                keyframes: [
                  { atS: 0, pos, look: [curLook[0], curLook[1]] },
                  { atS: 0.25, pos, look: [targetYaw, targetPitch] },
                ],
              });
              lookApplied = [
                Math.round((targetYaw / DEG_TO_RAD) * 10) / 10,
                Math.round((targetPitch / DEG_TO_RAD) * 10) / 10,
              ];
            }
          }

          const payload: WebMcpLocomotionResponse = {
            mode,
            ...(craftTier !== undefined ? { craftTier } : {}),
            ...(lookApplied !== undefined ? { lookApplied } : {}),
          };
          return okResult(payload);
        }),
    },
    arcward_plan_route: {
      inputSchema: {
        type: 'object',
        properties: {
          pos: {
            type: 'object',
            properties: {
              ts0: { type: 'integer' },
              s: { type: 'number' },
              u: { type: 'number' },
              h: { type: 'number' },
            },
            required: ['ts0', 's', 'u', 'h'],
          },
          targetS: { type: 'number' },
          targetU: { type: 'number' },
          bearingDeg: { type: 'number' },
          distM: { type: 'number', minimum: 1, maximum: 10_000 },
          steps: { type: 'integer', minimum: 4, maximum: 24 },
          avoidWindowStrips: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_plan_route', () => {
          const limited = session.guardObserveRate('arcward_plan_route');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('World is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          let target: WebMcpPlanRouteTarget | null = null;
          const parsedPos = parseRingPos(safeArgs.pos);
          if (parsedPos) {
            target = { kind: 'pos', pos: parsedPos };
          } else {
            const targetS = readFiniteNumber(safeArgs, 'targetS');
            const targetU = readFiniteNumber(safeArgs, 'targetU');
            if (targetS !== undefined && targetU !== undefined) {
              const origin = synced.world.view.pos;
              const circumferenceM = synced.spec.circumferenceM;
              target = {
                kind: 'pos',
                pos:
                  Number.isFinite(circumferenceM) && circumferenceM > 0
                    ? fromAbsS(targetS, circumferenceM, targetU, origin.h)
                    : { ts0: 0, s: targetS, u: targetU, h: origin.h },
              };
            } else {
              const bearingDeg = readFiniteNumber(safeArgs, 'bearingDeg');
              const distM = readFiniteNumber(safeArgs, 'distM');
              if (bearingDeg !== undefined && distM !== undefined && distM > 0) {
                target = { kind: 'bearing', bearingDeg, distM };
              }
            }
          }
          if (!target) {
            return errResult(
              'Provide { pos: { ts0, s, u, h } }, { targetS, targetU }, or { bearingDeg, distM }.',
            );
          }
          const steps = readFiniteNumber(safeArgs, 'steps') ?? 12;
          const avoidWindowStrips = safeArgs.avoidWindowStrips === true;
          return okResult(planWebMcpRoute(synced, target, steps, { avoidWindowStrips }));
        }),
    },
    arcward_navigate_habitat: {
      inputSchema: {
        type: 'object',
        properties: {
          s: { type: 'number' },
          u: { type: 'number' },
          altitudeM: { type: 'number' },
          mode: { type: 'string', enum: ['walk', 'fly'] },
          avoidWindowStrips: { type: 'boolean' },
          landStripIndex: { type: 'integer', minimum: 0, maximum: 5 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_navigate_habitat', () => {
          const spec = rt.app?.spec;
          if (!rt.app?.sim || !spec)
            return errResult('World or sim channel is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const s = readFiniteNumber(safeArgs, 's');
          const u = readFiniteNumber(safeArgs, 'u');
          const altitudeM = readFiniteNumber(safeArgs, 'altitudeM');
          const landStripIndex = readFiniteNumber(safeArgs, 'landStripIndex');
          const rawMode = safeArgs.mode;
          if (rawMode !== undefined && rawMode !== 'walk' && rawMode !== 'fly') {
            return errResult(`Unsupported mode "${String(rawMode)}". Expected "walk" or "fly".`);
          }
          const avoidWindowStrips =
            safeArgs.avoidWindowStrips === undefined ? true : Boolean(safeArgs.avoidWindowStrips);

          const live = rt.app.readLiveView?.();
          const cur = rt.app.readCurrentView?.();
          const currentPos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
          const curLook = live?.look ?? cur?.look ?? [0, 0];
          const synced = rt.shadow.sync(rt.app);

          const planned = planWebMcpHabitatNavigation(
            spec,
            currentPos,
            {
              ...(s !== undefined ? { s } : {}),
              ...(u !== undefined ? { u } : {}),
              ...(altitudeM !== undefined ? { altitudeM } : {}),
              ...(rawMode !== undefined ? { mode: rawMode } : {}),
              avoidWindowStrips,
              ...(landStripIndex !== undefined ? { landStripIndex } : {}),
            },
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          if (!planned.ok) return errResult(planned.error);

          const err = session.teleportSim(planned.result.mode, planned.result.pos, [
            curLook[0],
            curLook[1],
          ]);
          if (err) return err;
          return okResult(planned.result);
        }),
    },
  };
}
