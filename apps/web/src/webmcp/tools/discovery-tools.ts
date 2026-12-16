// World generator catalog/preview/compare, expedition, scenic circuit, vista, orbital & transit WebMCP tool bindings.
import type { RingEnds } from '@arcward/core';
import { heightAt } from '@arcward/worldgen';
import {
  buildWebMcpExpeditionBrief,
  compareWebMcpGenerators,
  WEBMCP_MAX_COMPARE_GENERATORS,
} from '../compare-brief.ts';
import { buildWebMcpWorldCatalog } from '../habitat.ts';
import { buildWebMcpDetailedWorldCatalog } from '../navigation-v4.ts';
import {
  planWebMcpOrbitalLaunch,
  queryWebMcpTransitAndCaves,
  WEBMCP_MAX_CAVES,
  WEBMCP_MAX_HUBS,
  WEBMCP_MAX_TRANSIT_RADIUS_M,
  WEBMCP_MIN_TRANSIT_RADIUS_M,
} from '../orbital-transit-caves.ts';
import {
  planWebMcpScenicCircuit,
  WEBMCP_MAX_CIRCUIT_STOPS,
  WEBMCP_MIN_CIRCUIT_STOPS,
} from '../scenic-circuit.ts';
import { previewWebMcpWorldGenerator } from '../telemetry.ts';
import {
  buildWebMcpTerrainProfile,
  findWebMcpLandmarkVista,
  WEBMCP_MAX_VISTA_COUNT,
  WEBMCP_MIN_VISTA_COUNT,
  WEBMCP_VISTA_FEATURES,
} from '../vista-profile.ts';
import {
  errResult,
  okResult,
  readFiniteNumber,
  type WebMcpSessionHelpers,
  type WebMcpToolBindingEntry,
} from './common.ts';

type DiscoveryToolName =
  | 'arcward_list_world_generators'
  | 'arcward_preview_world_generator'
  | 'arcward_get_world_catalog'
  | 'arcward_compare_generators'
  | 'arcward_get_expedition_brief'
  | 'arcward_plan_scenic_circuit'
  | 'arcward_find_landmark_vista'
  | 'arcward_get_terrain_profile'
  | 'arcward_plan_orbital_launch'
  | 'arcward_get_transit_and_caves';

export function buildDiscoveryToolBindings(
  session: WebMcpSessionHelpers,
): Record<DiscoveryToolName, WebMcpToolBindingEntry> {
  const { rt } = session;
  return {
    arcward_list_world_generators: {
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        session.runTool('arcward_list_world_generators', () => {
          const limited = session.guardObserveRate('arcward_list_world_generators');
          if (limited) return limited;
          return okResult(buildWebMcpWorldCatalog(rt.app?.spec ?? null));
        }),
    },
    arcward_preview_world_generator: {
      inputSchema: {
        type: 'object',
        properties: {
          generator: { type: 'string' },
          seed: { type: 'string' },
          ends: { type: 'string', enum: ['rim', 'caps'] },
          bands: { type: 'integer', minimum: 1, maximum: 12 },
          samples: { type: 'integer', minimum: 16, maximum: 64 },
        },
        required: ['generator'],
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_preview_world_generator', () => {
          const limited = session.guardObserveRate('arcward_preview_world_generator');
          if (limited) return limited;
          const safeArgs = args && typeof args === 'object' ? args : {};
          const generator = typeof safeArgs.generator === 'string' ? safeArgs.generator.trim() : '';
          if (!generator) return errResult('Provide a non-empty generator id.');
          const rawEnds = safeArgs.ends;
          let ends: RingEnds | undefined;
          if (rawEnds !== undefined) {
            if (rawEnds !== 'rim' && rawEnds !== 'caps') {
              return errResult(`Unsupported ends "${String(rawEnds)}". Expected "rim" or "caps".`);
            }
            ends = rawEnds;
          }
          const seed = typeof safeArgs.seed === 'string' ? safeArgs.seed : undefined;
          const bands = readFiniteNumber(safeArgs, 'bands');
          const samples = readFiniteNumber(safeArgs, 'samples');
          const preview = previewWebMcpWorldGenerator({
            generator,
            ...(seed !== undefined ? { seed } : {}),
            ...(ends !== undefined ? { ends } : {}),
            ...(bands !== undefined ? { bands } : {}),
            ...(samples !== undefined ? { samples } : {}),
          });
          if (!preview.ok) return errResult(preview.error);
          return okResult(preview.result);
        }),
    },
    arcward_get_world_catalog: {
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        session.runTool('arcward_get_world_catalog', () => {
          const limited = session.guardObserveRate('arcward_get_world_catalog');
          if (limited) return limited;
          return okResult(buildWebMcpDetailedWorldCatalog(rt.app));
        }),
    },
    arcward_compare_generators: {
      inputSchema: {
        type: 'object',
        properties: {
          generators: {
            type: 'array',
            minItems: 1,
            maxItems: WEBMCP_MAX_COMPARE_GENERATORS,
            items: { type: 'string' },
          },
          ringKey: { type: 'string' },
          ends: { type: 'string', enum: ['rim', 'caps'] },
          bands: { type: 'integer', minimum: 1, maximum: 12 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_compare_generators', () => {
          const limited = session.guardObserveRate('arcward_compare_generators');
          if (limited) return limited;
          const safeArgs = args && typeof args === 'object' ? args : {};
          let generators: string[] | undefined;
          if (safeArgs.generators !== undefined) {
            if (
              !Array.isArray(safeArgs.generators) ||
              safeArgs.generators.length === 0 ||
              safeArgs.generators.length > WEBMCP_MAX_COMPARE_GENERATORS ||
              safeArgs.generators.some((g) => typeof g !== 'string' || g.trim().length === 0)
            ) {
              return errResult(
                `generators must be an array of 1..${WEBMCP_MAX_COMPARE_GENERATORS} non-empty generator IDs.`,
              );
            }
            generators = safeArgs.generators as string[];
          }
          const rawEnds = safeArgs.ends;
          if (rawEnds !== undefined && rawEnds !== 'rim' && rawEnds !== 'caps') {
            return errResult(`Unsupported ends "${String(rawEnds)}". Expected "rim" or "caps".`);
          }
          const bands = readFiniteNumber(safeArgs, 'bands');
          if (bands !== undefined && (!Number.isSafeInteger(bands) || bands < 1 || bands > 12)) {
            return errResult('bands must be an integer between 1 and 12.');
          }
          const ringKey =
            typeof safeArgs.ringKey === 'string' && safeArgs.ringKey.trim()
              ? safeArgs.ringKey.trim()
              : undefined;
          const compared = compareWebMcpGenerators(
            {
              ...(generators ? { generators } : {}),
              ...(ringKey ? { ringKey } : {}),
              ...(rawEnds ? { ends: rawEnds } : {}),
              ...(bands !== undefined ? { bands } : {}),
            },
            rt.app?.spec,
            rt.app?.address?.ring,
          );
          if (!compared.ok) return errResult(compared.error);
          return okResult(compared.result);
        }),
    },
    arcward_get_expedition_brief: {
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        session.runTool('arcward_get_expedition_brief', () => {
          const limited = session.guardObserveRate('arcward_get_expedition_brief');
          if (limited) return limited;
          if (!rt.app?.spec) return errResult('World is not initialized yet.');
          const synced = rt.shadow.sync(rt.app);
          const brief = buildWebMcpExpeditionBrief(
            rt.app.spec,
            rt.app,
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          return okResult(brief);
        }),
    },
    arcward_plan_scenic_circuit: {
      inputSchema: {
        type: 'object',
        properties: {
          stops: {
            type: 'integer',
            minimum: WEBMCP_MIN_CIRCUIT_STOPS,
            maximum: WEBMCP_MAX_CIRCUIT_STOPS,
          },
          mode: { type: 'string', enum: ['fly', 'soar', 'walk'] },
          loop: { type: 'boolean' },
          startNow: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_plan_scenic_circuit', () => {
          const spec = rt.app?.spec;
          if (!spec) return errResult('World is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const stops = readFiniteNumber(safeArgs, 'stops');
          if (
            stops !== undefined &&
            (!Number.isSafeInteger(stops) ||
              stops < WEBMCP_MIN_CIRCUIT_STOPS ||
              stops > WEBMCP_MAX_CIRCUIT_STOPS)
          ) {
            return errResult(
              `stops must be an integer between ${WEBMCP_MIN_CIRCUIT_STOPS} and ${WEBMCP_MAX_CIRCUIT_STOPS}.`,
            );
          }

          const rawMode = safeArgs.mode;
          if (
            rawMode !== undefined &&
            rawMode !== 'fly' &&
            rawMode !== 'soar' &&
            rawMode !== 'walk'
          ) {
            return errResult(
              `Unsupported mode "${String(rawMode)}". Expected "fly", "soar", or "walk".`,
            );
          }

          const rawLoop = safeArgs.loop;
          if (rawLoop !== undefined && typeof rawLoop !== 'boolean') {
            return errResult('loop must be a boolean.');
          }
          const rawStartNow = safeArgs.startNow;
          if (rawStartNow !== undefined && typeof rawStartNow !== 'boolean') {
            return errResult('startNow must be a boolean.');
          }
          const startNow = rawStartNow === true;

          if (!startNow) {
            const limited = session.guardObserveRate('arcward_plan_scenic_circuit');
            if (limited) return limited;
          }

          const synced = rt.shadow.sync(rt.app);
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = planWebMcpScenicCircuit(
            spec,
            ringKey,
            {
              ...(stops !== undefined ? { stops } : {}),
              ...(rawMode !== undefined ? { mode: rawMode } : {}),
              ...(rawLoop !== undefined ? { loop: rawLoop } : {}),
              startNow,
            },
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          if (!outcome.ok) return errResult(outcome.error);

          if (startNow) {
            const stop1 = outcome.planned.response.waypoints[0];
            if (!rt.app?.sim) return errResult('Sim channel is not initialized yet.');
            if (stop1) {
              const simMode = outcome.planned.response.mode === 'walk' ? 'walk' : 'fly';
              const err = session.teleportSim(simMode, stop1.pos, outcome.planned.startLook);
              if (err) return err;
            }
          }

          return okResult(outcome.planned.response);
        }),
    },
    arcward_find_landmark_vista: {
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', enum: [...WEBMCP_VISTA_FEATURES] },
          count: {
            type: 'integer',
            minimum: WEBMCP_MIN_VISTA_COUNT,
            maximum: WEBMCP_MAX_VISTA_COUNT,
          },
          jumpToRank: {
            type: 'integer',
            minimum: WEBMCP_MIN_VISTA_COUNT,
            maximum: WEBMCP_MAX_VISTA_COUNT,
          },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_find_landmark_vista', () => {
          const spec = rt.app?.spec;
          if (!spec) return errResult('World is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};

          const rawFeature = safeArgs.feature;
          if (
            rawFeature !== undefined &&
            (typeof rawFeature !== 'string' ||
              !(WEBMCP_VISTA_FEATURES as readonly string[]).includes(rawFeature))
          ) {
            return errResult(
              `Unsupported feature "${String(rawFeature)}". Expected ${WEBMCP_VISTA_FEATURES.join(', ')}.`,
            );
          }

          const count = readFiniteNumber(safeArgs, 'count');
          if (
            count !== undefined &&
            (!Number.isSafeInteger(count) ||
              count < WEBMCP_MIN_VISTA_COUNT ||
              count > WEBMCP_MAX_VISTA_COUNT)
          ) {
            return errResult(
              `count must be an integer between ${WEBMCP_MIN_VISTA_COUNT} and ${WEBMCP_MAX_VISTA_COUNT}.`,
            );
          }

          const jumpToRank = readFiniteNumber(safeArgs, 'jumpToRank');
          const effectiveCount = count ?? 3;
          if (
            jumpToRank !== undefined &&
            (!Number.isSafeInteger(jumpToRank) || jumpToRank < 1 || jumpToRank > effectiveCount)
          ) {
            return errResult(`jumpToRank must be an integer between 1 and ${effectiveCount}.`);
          }

          if (jumpToRank === undefined) {
            const limited = session.guardObserveRate('arcward_find_landmark_vista');
            if (limited) return limited;
          }

          const synced = rt.shadow.sync(rt.app);
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = findWebMcpLandmarkVista(
            spec,
            ringKey,
            {
              ...(rawFeature !== undefined
                ? { feature: rawFeature as (typeof WEBMCP_VISTA_FEATURES)[number] }
                : {}),
              ...(count !== undefined ? { count } : {}),
              ...(jumpToRank !== undefined ? { jumpToRank } : {}),
            },
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          if (!outcome.ok) return errResult(outcome.error);

          if (outcome.found.jumpTarget) {
            const err = session.teleportSim(
              'fly',
              outcome.found.jumpTarget.pos,
              outcome.found.jumpTarget.look,
            );
            if (err) return err;
          }

          return okResult(outcome.found.response);
        }),
    },
    arcward_get_terrain_profile: {
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        session.runTool('arcward_get_terrain_profile', () => {
          const limited = session.guardObserveRate('arcward_get_terrain_profile');
          if (limited) return limited;
          const spec = rt.app?.spec;
          if (!spec) return errResult('World is not initialized yet.');
          const synced = rt.shadow.sync(rt.app);
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const profile = buildWebMcpTerrainProfile(
            spec,
            ringKey,
            synced
              ? (ts0, localS, targetU) => heightAt(synced.ctx, ts0, localS, targetU)
              : undefined,
          );
          return okResult(profile);
        }),
    },
    arcward_plan_orbital_launch: {
      inputSchema: {
        type: 'object',
        properties: {
          targetRingKey: {
            type: 'string',
            description: 'Optional destination ring key for inter-ring Jump Gate alignment.',
          },
        },
        additionalProperties: false,
      },
      execute: (rawArgs) =>
        session.runTool('arcward_plan_orbital_launch', () => {
          const limited = session.guardObserveRate('arcward_plan_orbital_launch');
          if (limited) return limited;
          const spec = rt.app?.spec;
          if (!spec) return errResult('World is not initialized yet.');
          const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
          if (args.targetRingKey !== undefined && typeof args.targetRingKey !== 'string') {
            return errResult('targetRingKey must be a string.');
          }
          const view = rt.app?.readLiveView?.() ?? rt.app?.readCurrentView?.();
          const currentPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = planWebMcpOrbitalLaunch(spec, ringKey, currentPos, {
            ...(typeof args.targetRingKey === 'string'
              ? { targetRingKey: args.targetRingKey }
              : {}),
          });
          if (!outcome.ok) return errResult(outcome.error);
          return okResult(outcome.response);
        }),
    },
    arcward_get_transit_and_caves: {
      inputSchema: {
        type: 'object',
        properties: {
          radiusM: {
            type: 'number',
            minimum: WEBMCP_MIN_TRANSIT_RADIUS_M,
            maximum: WEBMCP_MAX_TRANSIT_RADIUS_M,
            description: 'Horizontal search radius in metres (1,000..60,000, default 40,000).',
          },
          maxHubs: {
            type: 'integer',
            minimum: 1,
            maximum: WEBMCP_MAX_HUBS,
            description: 'Maximum transit hubs to return (1..8, default 8).',
          },
          maxCaves: {
            type: 'integer',
            minimum: 1,
            maximum: WEBMCP_MAX_CAVES,
            description: 'Maximum cave/starwell entrances to return (1..8, default 8).',
          },
          jumpToHubIndex: {
            type: 'integer',
            minimum: 1,
            maximum: WEBMCP_MAX_HUBS,
            description:
              'Optional 1-based transit hub index to jump the camera straight to (respects Human Pause).',
          },
        },
        additionalProperties: false,
      },
      execute: (rawArgs) =>
        session.runTool('arcward_get_transit_and_caves', () => {
          const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
          const wantsJump = args.jumpToHubIndex !== undefined;
          if (!wantsJump) {
            const limited = session.guardObserveRate('arcward_get_transit_and_caves');
            if (limited) return limited;
          } else if (rt.isPaused()) {
            return errResult('AI Explorer is paused by the human explorer.');
          }
          const spec = rt.app?.spec;
          if (!spec) return errResult('World is not initialized yet.');
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('World context is not initialized yet.');
          if (args.radiusM !== undefined && typeof args.radiusM !== 'number') {
            return errResult('radiusM must be a number.');
          }
          if (args.maxHubs !== undefined && typeof args.maxHubs !== 'number') {
            return errResult('maxHubs must be an integer.');
          }
          if (args.maxCaves !== undefined && typeof args.maxCaves !== 'number') {
            return errResult('maxCaves must be an integer.');
          }
          if (args.jumpToHubIndex !== undefined && typeof args.jumpToHubIndex !== 'number') {
            return errResult('jumpToHubIndex must be an integer.');
          }
          const view = rt.app?.readLiveView?.() ?? rt.app?.readCurrentView?.();
          const currentPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
          const ringKey = rt.app?.address?.ring ?? spec.name;
          const outcome = queryWebMcpTransitAndCaves(spec, synced.ctx, ringKey, currentPos, {
            ...(typeof args.radiusM === 'number' ? { radiusM: args.radiusM } : {}),
            ...(typeof args.maxHubs === 'number' ? { maxHubs: args.maxHubs } : {}),
            ...(typeof args.maxCaves === 'number' ? { maxCaves: args.maxCaves } : {}),
            ...(typeof args.jumpToHubIndex === 'number'
              ? { jumpToHubIndex: args.jumpToHubIndex }
              : {}),
          });
          if (!outcome.ok) return errResult(outcome.error);

          if (outcome.found.jumpTarget) {
            const err = session.teleportSim(
              'fly',
              outcome.found.jumpTarget.pos,
              outcome.found.jumpTarget.look,
            );
            if (err) return err;
          }

          return okResult(outcome.found.response);
        }),
    },
  };
}
