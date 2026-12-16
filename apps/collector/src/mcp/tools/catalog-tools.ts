// Catalog, world-generator comparison, scenic/orbital planning, and activity MCP handlers.
import { buildWorldGeneratorCatalog } from '../catalog.ts';
import { compareWorldGenerators, MAX_COMPARE_GENERATORS } from '../compare-brief.ts';
import { previewWorldGenerator } from '../profile.ts';
import {
  MAX_CIRCUIT_STOPS,
  MIN_CIRCUIT_STOPS,
  planScenicCircuit,
  type ScenicCircuitMode,
} from '../scenic-circuit.ts';
import { parseOptionalRingPos } from '../types.ts';
import { listActiveSharedWorlds, planOrbitalLaunch } from '../v9-orbital-shared-transit.ts';
import {
  findLandmarkVista,
  type LandmarkVistaFeature,
  MAX_VISTA_COUNT,
  MIN_VISTA_COUNT,
  VISTA_FEATURES,
} from '../vista-profile.ts';
import { queryWorldActivity, type WorldActivityAuthorFilter } from '../world-activity.ts';
import {
  type Handler,
  invalidParams,
  okResult,
  parseOptionalBandsParam,
  parseOptionalEndsParam,
  parseOptionalRingKeyParam,
} from './common.ts';

function parseOptionalGeneratorIdParam(
  raw: unknown,
):
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly outcome: ReturnType<typeof invalidParams> } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, outcome: invalidParams('generatorId must be a non-empty string') };
  }
  return { ok: true, value: raw.trim() };
}

export const catalogToolHandlers = {
  list_world_generators() {
    const catalog = buildWorldGeneratorCatalog();
    return okResult({
      generators: catalog.generators,
      presets: catalog.presets,
    });
  },

  preview_world_generator(args) {
    const generator = typeof args.generator === 'string' ? args.generator.trim() : '';
    if (!generator) {
      return invalidParams('generator must be a non-empty string');
    }
    const endsRes = parseOptionalEndsParam(args.ends, false);
    if (!endsRes.ok) return endsRes.outcome;
    const bandsRes = parseOptionalBandsParam(args.bands);
    if (!bandsRes.ok) return bandsRes.outcome;
    const seed = typeof args.seed === 'string' && args.seed.trim() ? args.seed.trim() : undefined;
    const outcome = previewWorldGenerator({
      generator,
      seed,
      ends: endsRes.value,
      bands: bandsRes.value,
    });
    if (!outcome.ok) {
      return invalidParams(outcome.message);
    }
    return okResult({ ...outcome.preview });
  },

  async list_world_activity(args, { env }) {
    const ringRes = parseOptionalRingKeyParam(args.ringKey);
    if (!ringRes.ok) return ringRes.outcome;
    let authorType: WorldActivityAuthorFilter = 'all';
    if (args.authorType !== undefined) {
      if (args.authorType !== 'all' && args.authorType !== 'agent' && args.authorType !== 'human') {
        return invalidParams('authorType must be "all", "agent", or "human"');
      }
      authorType = args.authorType;
    }
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isSafeInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 50
      ) {
        return invalidParams('limit must be an integer between 1 and 50');
      }
      limit = args.limit;
    }
    const snapshot = await queryWorldActivity(env, {
      ...(ringRes.value ? { ringKey: ringRes.value } : {}),
      ...(limit !== undefined ? { limit } : {}),
      authorType,
    });
    return okResult({ ...snapshot });
  },

  compare_world_generators(args) {
    let generators: string[] | undefined;
    if (args.generators !== undefined) {
      if (
        !Array.isArray(args.generators) ||
        args.generators.length === 0 ||
        args.generators.length > MAX_COMPARE_GENERATORS ||
        args.generators.some((g) => typeof g !== 'string' || g.trim().length === 0)
      ) {
        return invalidParams(
          `generators must be an array of 1..${MAX_COMPARE_GENERATORS} non-empty generator IDs`,
        );
      }
      generators = args.generators as string[];
    }
    const ringRes = parseOptionalRingKeyParam(args.ringKey);
    if (!ringRes.ok) return ringRes.outcome;
    const endsRes = parseOptionalEndsParam(args.ends, false);
    if (!endsRes.ok) return endsRes.outcome;
    const bandsRes = parseOptionalBandsParam(args.bands);
    if (!bandsRes.ok) return bandsRes.outcome;

    const outcome = compareWorldGenerators({
      ...(generators ? { generators } : {}),
      ...(ringRes.value ? { ringKey: ringRes.value } : {}),
      ...(endsRes.value ? { ends: endsRes.value } : {}),
      ...(bandsRes.value !== undefined ? { bands: bandsRes.value } : {}),
    });
    if (!outcome.ok) {
      return invalidParams(outcome.message);
    }
    return okResult({ ...outcome.result });
  },

  plan_scenic_circuit(args) {
    const ringRes = parseOptionalRingKeyParam(args.ringKey);
    if (!ringRes.ok) return ringRes.outcome;
    const genRes = parseOptionalGeneratorIdParam(args.generatorId);
    if (!genRes.ok) return genRes.outcome;

    let stops: number | undefined;
    if (args.stops !== undefined) {
      if (
        typeof args.stops !== 'number' ||
        !Number.isSafeInteger(args.stops) ||
        args.stops < MIN_CIRCUIT_STOPS ||
        args.stops > MAX_CIRCUIT_STOPS
      ) {
        return invalidParams(
          `stops must be an integer between ${MIN_CIRCUIT_STOPS} and ${MAX_CIRCUIT_STOPS}`,
        );
      }
      stops = args.stops;
    }

    let mode: ScenicCircuitMode | undefined;
    if (args.mode !== undefined) {
      if (args.mode !== 'fly' && args.mode !== 'soar' && args.mode !== 'walk') {
        return invalidParams('mode must be "fly", "soar", or "walk"');
      }
      mode = args.mode;
    }

    let loop: boolean | undefined;
    if (args.loop !== undefined) {
      if (typeof args.loop !== 'boolean') {
        return invalidParams('loop must be a boolean');
      }
      loop = args.loop;
    }

    const endsRes = parseOptionalEndsParam(args.ends, true);
    if (!endsRes.ok) return endsRes.outcome;
    const bandsRes = parseOptionalBandsParam(args.bands);
    if (!bandsRes.ok) return bandsRes.outcome;

    const outcome = planScenicCircuit({
      ...(ringRes.value ? { ringKey: ringRes.value } : {}),
      ...(genRes.value ? { generatorId: genRes.value } : {}),
      ...(stops !== undefined ? { stops } : {}),
      ...(mode ? { mode } : {}),
      ...(loop !== undefined ? { loop } : {}),
      ...(endsRes.value ? { ends: endsRes.value } : {}),
      ...(bandsRes.value !== undefined ? { bands: bandsRes.value } : {}),
    });
    if (!outcome.ok) {
      return invalidParams(outcome.message);
    }
    return okResult({ ...outcome.circuit });
  },

  find_landmark_vista(args) {
    const ringRes = parseOptionalRingKeyParam(args.ringKey);
    if (!ringRes.ok) return ringRes.outcome;
    const genRes = parseOptionalGeneratorIdParam(args.generatorId);
    if (!genRes.ok) return genRes.outcome;

    let feature: LandmarkVistaFeature | undefined;
    if (args.feature !== undefined) {
      if (
        typeof args.feature !== 'string' ||
        !(VISTA_FEATURES as readonly string[]).includes(args.feature)
      ) {
        return invalidParams(`feature must be one of ${VISTA_FEATURES.join(', ')}`);
      }
      feature = args.feature as LandmarkVistaFeature;
    }

    const endsRes = parseOptionalEndsParam(args.ends, true);
    if (!endsRes.ok) return endsRes.outcome;
    const bandsRes = parseOptionalBandsParam(args.bands);
    if (!bandsRes.ok) return bandsRes.outcome;

    let count: number | undefined;
    if (args.count !== undefined) {
      if (
        typeof args.count !== 'number' ||
        !Number.isSafeInteger(args.count) ||
        args.count < MIN_VISTA_COUNT ||
        args.count > MAX_VISTA_COUNT
      ) {
        return invalidParams(
          `count must be an integer between ${MIN_VISTA_COUNT} and ${MAX_VISTA_COUNT}`,
        );
      }
      count = args.count;
    }

    const outcome = findLandmarkVista({
      ...(ringRes.value ? { ringKey: ringRes.value } : {}),
      ...(genRes.value ? { generatorId: genRes.value } : {}),
      ...(feature ? { feature } : {}),
      ...(endsRes.value ? { ends: endsRes.value } : {}),
      ...(bandsRes.value !== undefined ? { bands: bandsRes.value } : {}),
      ...(count !== undefined ? { count } : {}),
    });
    if (!outcome.ok) {
      return invalidParams(outcome.message);
    }
    return okResult({ ...outcome.result });
  },

  plan_orbital_launch(args) {
    const rawRingKey = typeof args.ringKey === 'string' ? args.ringKey : '';
    const endsRes = parseOptionalEndsParam(args.ends, true);
    if (!endsRes.ok) return endsRes.outcome;
    const bandsRes = parseOptionalBandsParam(args.bands);
    if (!bandsRes.ok) return bandsRes.outcome;

    let targetRingKey: string | undefined;
    if (args.targetRingKey !== undefined) {
      if (typeof args.targetRingKey !== 'string') {
        return invalidParams('targetRingKey must be a string');
      }
      targetRingKey = args.targetRingKey;
    }
    const pos = parseOptionalRingPos(args.pos);
    if (pos === null) {
      return invalidParams('pos must be a valid RingPos object');
    }

    const outcome = planOrbitalLaunch({
      ringKey: rawRingKey,
      ...(endsRes.value ? { ends: endsRes.value } : {}),
      ...(bandsRes.value !== undefined ? { bands: bandsRes.value } : {}),
      ...(targetRingKey !== undefined ? { targetRingKey } : {}),
      ...(pos ? { pos } : {}),
    });
    if (!outcome.ok) {
      return invalidParams(outcome.message);
    }
    return okResult({ ...outcome.result });
  },

  async list_active_shared_worlds(args, { env }) {
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isSafeInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 30
      ) {
        return invalidParams('limit must be an integer between 1 and 30');
      }
      limit = args.limit;
    }
    let includeCuratedFallback: boolean | undefined;
    if (args.includeCuratedFallback !== undefined) {
      if (typeof args.includeCuratedFallback !== 'boolean') {
        return invalidParams('includeCuratedFallback must be a boolean');
      }
      includeCuratedFallback = args.includeCuratedFallback;
    }
    const result = await listActiveSharedWorlds(env, {
      ...(limit !== undefined ? { limit } : {}),
      ...(includeCuratedFallback !== undefined ? { includeCuratedFallback } : {}),
    });
    return okResult({ ...result });
  },
} satisfies Record<string, Handler>;
