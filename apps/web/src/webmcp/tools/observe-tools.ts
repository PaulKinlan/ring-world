// Perception, capture, probe, telemetry, and capability WebMCP tool bindings.
import {
  type AgentScoutGoal,
  DEFAULT_LOCAL_GRID_SIZE,
  DEFAULT_RADAR_MAX_ITEMS,
  DEFAULT_RADAR_RADIUS_M,
  MAX_LOCAL_GRID_SIZE,
  MAX_RADAR_ITEMS,
  MIN_LOCAL_GRID_SIZE,
  observeSurroundings,
  sampleLocalGrid,
  scoutCandidates,
} from '@arcward/sim';
import { inspectWebMcpSessionCapabilities } from '../capabilities.ts';
import { SCOUT_GOALS } from '../catalog.ts';
import { describeWebMcpHabitat } from '../habitat.ts';
import { buildWebMcpEnvironmentTelemetry } from '../telemetry.ts';
import {
  WEBMCP_CAPTURE_DEFAULT_DIM,
  WEBMCP_CAPTURE_MAX_DIM,
  WEBMCP_CAPTURE_MIN_DIM,
  type WebMcpCapturePayload,
  type WebMcpObserveSurroundingsResponse,
  type WebMcpProbeResponse,
  type WebMcpScoutResponse,
} from '../types.ts';
import {
  errResult,
  okResult,
  readFiniteNumber,
  type WebMcpSessionHelpers,
  type WebMcpToolBindingEntry,
} from './common.ts';

const VALID_SCOUT_GOALS = new Set<AgentScoutGoal>(SCOUT_GOALS);

type ObserveToolName =
  | 'arcward_observe_surroundings'
  | 'arcward_sample_local_grid'
  | 'arcward_scout_for'
  | 'arcward_capture_view'
  | 'arcward_probe_reticle'
  | 'arcward_get_environment_telemetry'
  | 'arcward_get_session_capabilities';

export function buildObserveToolBindings(
  session: WebMcpSessionHelpers,
): Record<ObserveToolName, WebMcpToolBindingEntry> {
  const { rt } = session;
  return {
    arcward_observe_surroundings: {
      inputSchema: {
        type: 'object',
        properties: {
          radiusM: { type: 'number', minimum: 50, maximum: 50_000 },
          maxItems: { type: 'integer', minimum: 1, maximum: MAX_RADAR_ITEMS },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_observe_surroundings', () => {
          const limited = session.guardObserveRate('arcward_observe_surroundings');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('World is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          const radiusM = readFiniteNumber(safeArgs, 'radiusM') ?? DEFAULT_RADAR_RADIUS_M;
          const maxItems = readFiniteNumber(safeArgs, 'maxItems') ?? DEFAULT_RADAR_MAX_ITEMS;
          const res = observeSurroundings(synced.world, {
            ground: synced.ground,
            water: synced.water,
            ctx: synced.ctx,
            radiusM,
            maxItems,
          });
          const enriched: WebMcpObserveSurroundingsResponse = {
            ...res,
            habitat: describeWebMcpHabitat(synced.spec, res.pose.pos),
          };
          return okResult(enriched);
        }),
    },
    arcward_sample_local_grid: {
      inputSchema: {
        type: 'object',
        properties: {
          size: { type: 'integer', minimum: MIN_LOCAL_GRID_SIZE, maximum: MAX_LOCAL_GRID_SIZE },
          stepM: { type: 'number', minimum: 2, maximum: 500 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_sample_local_grid', () => {
          const limited = session.guardObserveRate('arcward_sample_local_grid');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('World is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          const size = readFiniteNumber(safeArgs, 'size') ?? DEFAULT_LOCAL_GRID_SIZE;
          const stepM = readFiniteNumber(safeArgs, 'stepM') ?? 4;
          const grid = sampleLocalGrid(synced.world, {
            size,
            stepM,
            ground: synced.ground,
            water: synced.water,
            ctx: synced.ctx,
          });
          return okResult(grid);
        }),
    },
    arcward_scout_for: {
      inputSchema: {
        type: 'object',
        properties: {
          goal: {
            type: 'string',
            enum: SCOUT_GOALS,
          },
          radiusM: { type: 'number', minimum: 100, maximum: 50_000 },
          maxItems: { type: 'integer', minimum: 1, maximum: MAX_RADAR_ITEMS },
        },
        required: ['goal'],
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_scout_for', () => {
          const limited = session.guardObserveRate('arcward_scout_for');
          if (limited) return limited;
          const synced = rt.shadow.sync(rt.app);
          if (!synced) return errResult('World is not initialized yet.');
          const safeArgs = args && typeof args === 'object' ? args : {};
          const goal = safeArgs.goal as AgentScoutGoal;
          if (!VALID_SCOUT_GOALS.has(goal)) {
            return errResult(`Unsupported scout goal "${String(safeArgs.goal)}".`);
          }
          const radiusM = readFiniteNumber(safeArgs, 'radiusM') ?? DEFAULT_RADAR_RADIUS_M;
          const maxItems = readFiniteNumber(safeArgs, 'maxItems') ?? 8;
          const candidates = scoutCandidates(synced.world, goal, {
            ground: synced.ground,
            water: synced.water,
            ctx: synced.ctx,
            radiusM,
            maxItems,
          });
          const payload: WebMcpScoutResponse = {
            goal,
            count: candidates.length,
            candidates,
          };
          return okResult(payload);
        }),
    },
    arcward_capture_view: {
      inputSchema: {
        type: 'object',
        properties: {
          maxDim: {
            type: 'integer',
            minimum: WEBMCP_CAPTURE_MIN_DIM,
            maximum: WEBMCP_CAPTURE_MAX_DIM,
          },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_capture_view', async () => {
          if (!session.captureHandle)
            return errResult('Render worker frame capture is unavailable.');
          const limited = session.guardCaptureRate();
          if (limited) return limited;

          const safeArgs = args && typeof args === 'object' ? args : {};
          const rawDim = readFiniteNumber(safeArgs, 'maxDim') ?? WEBMCP_CAPTURE_DEFAULT_DIM;
          const maxDim = Math.max(
            WEBMCP_CAPTURE_MIN_DIM,
            Math.min(WEBMCP_CAPTURE_MAX_DIM, Math.round(rawDim)),
          );

          const raw = await session.captureHandle.requestRaw({ scale: 1, maxDim });
          const encoded = await session.encodeCapture(raw.rgba, raw.width, raw.height);
          const payload: WebMcpCapturePayload = {
            width: raw.width,
            height: raw.height,
            mimeType: encoded.mimeType,
            ...(encoded.dataUrl !== undefined ? { dataUrl: encoded.dataUrl } : {}),
            byteLength: raw.rgba.byteLength,
          };
          return okResult(payload);
        }),
    },
    arcward_probe_reticle: {
      inputSchema: {
        type: 'object',
        properties: {
          normX: { type: 'number', minimum: 0, maximum: 1 },
          normY: { type: 'number', minimum: 0, maximum: 1 },
        },
        additionalProperties: false,
      },
      execute: (args) =>
        session.runTool('arcward_probe_reticle', async () => {
          const limited = session.guardObserveRate('arcward_probe_reticle');
          if (limited) return limited;
          const safeArgs = args && typeof args === 'object' ? args : {};
          const normX = Math.max(0, Math.min(1, readFiniteNumber(safeArgs, 'normX') ?? 0.5));
          const normY = Math.max(0, Math.min(1, readFiniteNumber(safeArgs, 'normY') ?? 0.5));
          const probe = await session.requestProbe(normX, normY);
          const payload: WebMcpProbeResponse = { probe };
          return okResult(payload);
        }),
    },
    arcward_get_environment_telemetry: {
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: () =>
        session.runTool('arcward_get_environment_telemetry', () => {
          const limited = session.guardObserveRate('arcward_get_environment_telemetry');
          if (limited) return limited;
          const weather = rt.getLatestWeather?.() ?? null;
          const liveActivity = rt.getLiveActivity?.() ?? null;
          const telemetry = buildWebMcpEnvironmentTelemetry(rt.app, weather, liveActivity);
          if (!telemetry) return errResult('World is not initialized yet.');
          return okResult(telemetry);
        }),
    },
    arcward_get_session_capabilities: {
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          includeHealth: {
            type: 'boolean',
            description:
              'When true, fetches same-origin GET /health for hosted build/commit metadata (bounded timeout, never throws offline). Defaults to false.',
          },
        },
      },
      execute: (args) =>
        session.runTool('arcward_get_session_capabilities', async () => {
          const rateErr = session.guardObserveRate('arcward_get_session_capabilities');
          if (rateErr) return rateErr;
          const includeHealth = args.includeHealth === true;
          const res = await inspectWebMcpSessionCapabilities({
            app: rt.app,
            ...(rt.doc !== undefined ? { doc: rt.doc } : {}),
            ...(rt.win !== undefined ? { win: rt.win } : {}),
            liveActivity: rt.getLiveActivity ? rt.getLiveActivity() : null,
            includeHealth,
            ...(rt.fetchFn !== undefined ? { fetchFn: rt.fetchFn } : {}),
          });
          return okResult(res);
        }),
    },
  };
}
