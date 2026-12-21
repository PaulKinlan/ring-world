// Canonical SK6 sidekick capability catalog shared across Prompt API, WebMCP, and remote MCP (#4881).
import {
  type Capability,
  defineCapability,
  type InputSchema,
  toPromptApiTools,
  toRemoteMcpTools,
  toWebMcpTools,
} from '@arcward/capabilities';
import type {
  ResolvedSidekickRef,
  SidekickBehaviour,
  SidekickRef,
  SidekickRenderState,
  SidekickRenderWork,
  SidekickState,
} from '@arcward/core';

export type SidekickCardSurface =
  | 'grass'
  | 'sand'
  | 'rock'
  | 'snow'
  | 'water'
  | 'foundation'
  | 'unknown';

export interface SidekickCapabilityResult {
  readonly ok: boolean;
  readonly action: string;
  readonly taskId?: string;
  readonly reason?: string;
}

export interface SidekickCapabilityContext {
  readonly ownerId: string;
  readonly sidekick: string;
  dispatchTask(behaviour: SidekickBehaviour, commandId?: string): string | null;
  recall(): boolean;
  undo(taskId?: string): string | null;
}

export type SidekickCapability = Capability<SidekickCapabilityContext, SidekickCapabilityResult>;

const ALL_SURFACES = ['sidekick', 'webmcp', 'remote-mcp'] as const;

const REF_SCHEMA: InputSchema['properties'][string] = {
  type: 'string',
  minLength: 2,
  maxLength: 64,
  description: 'Bound world reference (@target, @player, @place:<name>, or feature:<key>).',
};

const EMPTY_INPUT: InputSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

function asValidSidekickRef(raw: unknown, fallback: SidekickRef = '@target'): SidekickRef {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (trimmed === '@player' || trimmed === '@target') return trimmed;
  if (/^(?:@place:|feature:).{1,56}$/.test(trimmed)) return trimmed as SidekickRef;
  return fallback;
}

function asFiniteClamped(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

function makeTerraformCapability(
  shape: 'dig' | 'fill' | 'flatten' | 'smooth',
  summary: string,
  tags: readonly string[],
): SidekickCapability {
  return defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: `terrain.${shape}`,
    summary,
    tags,
    surfaces: ALL_SURFACES,
    effect: 'world-edit',
    budget: { perMinute: 20 },
    input: {
      type: 'object',
      properties: {
        area: REF_SCHEMA,
        radiusM: {
          type: 'number',
          minimum: 0.5,
          maximum: 12,
          description: 'Brush radius in metres (0.5..12).',
        },
      },
      required: ['area'],
      additionalProperties: false,
    },
    run(args, ctx) {
      const area = asValidSidekickRef(args.area, '@target');
      const radiusM = asFiniteClamped(args.radiusM, 0.5, 12, 3);
      const taskId = ctx.dispatchTask({ kind: 'terraform', shape, area, radiusM });
      return taskId
        ? { ok: true, action: `terrain.${shape}`, taskId }
        : { ok: false, action: `terrain.${shape}`, reason: 'unauthorized' };
    },
  });
}

/** Always-on terrain context-pack capability names when digging is available (Design 39 §4). */
export const SIDEKICK_TERRAFORM_PACK = [
  'terrain.dig',
  'terrain.fill',
  'terrain.flatten',
  'terrain.smooth',
  'terrain.dig_down',
] as const;

/** Canonical SK6 sidekick capability registry shared across sidekick brain, WebMCP, and remote MCP. */
export const SIDEKICK_CAPABILITIES: readonly SidekickCapability[] = [
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.follow',
    summary: 'Follow the player at a target keep-distance in metres.',
    tags: ['sidekick', 'follow', 'move', 'escort'],
    surfaces: ALL_SURFACES,
    effect: 'sidekick',
    budget: { perMinute: 30 },
    input: {
      type: 'object',
      properties: {
        keepDistM: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: 'Follow distance in metres (default 3).',
        },
      },
      additionalProperties: false,
    },
    run(args, ctx) {
      const keepDistM = asFiniteClamped(args.keepDistM, 0, 100, 3);
      const taskId = ctx.dispatchTask({ kind: 'follow', keepDistM });
      return taskId
        ? { ok: true, action: 'sidekick.follow', taskId }
        : { ok: false, action: 'sidekick.follow', reason: 'unauthorized' };
    },
  }),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.go_to',
    summary: 'Move the sidekick drone to a bound reference (@target, @player, @place:, feature:).',
    tags: ['sidekick', 'move', 'goto', 'travel', 'navigate'],
    surfaces: ALL_SURFACES,
    effect: 'sidekick',
    budget: { perMinute: 30 },
    input: {
      type: 'object',
      properties: { to: REF_SCHEMA },
      required: ['to'],
      additionalProperties: false,
    },
    run(args, ctx) {
      const to = asValidSidekickRef(args.to, '@target');
      const taskId = ctx.dispatchTask({ kind: 'go_to', to });
      return taskId
        ? { ok: true, action: 'sidekick.go_to', taskId }
        : { ok: false, action: 'sidekick.go_to', reason: 'unauthorized' };
    },
  }),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.wait',
    summary: 'Hold position and wait for further instructions.',
    tags: ['sidekick', 'wait', 'stay', 'hold'],
    surfaces: ALL_SURFACES,
    effect: 'sidekick',
    budget: { perMinute: 30 },
    input: EMPTY_INPUT,
    run(_args, ctx) {
      const taskId = ctx.dispatchTask({ kind: 'wait' });
      return taskId
        ? { ok: true, action: 'sidekick.wait', taskId }
        : { ok: false, action: 'sidekick.wait', reason: 'unauthorized' };
    },
  }),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.return',
    summary: 'Return to the player smoothly.',
    tags: ['sidekick', 'return', 'come', 'back'],
    surfaces: ALL_SURFACES,
    effect: 'sidekick',
    budget: { perMinute: 30 },
    input: EMPTY_INPUT,
    run(_args, ctx) {
      const taskId = ctx.dispatchTask({ kind: 'return' });
      return taskId
        ? { ok: true, action: 'sidekick.return', taskId }
        : { ok: false, action: 'sidekick.return', reason: 'unauthorized' };
    },
  }),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.recall',
    summary: 'Stop current work immediately, clear queued tasks, and return to the player.',
    tags: ['sidekick', 'recall', 'stop', 'cancel'],
    surfaces: ALL_SURFACES,
    effect: 'sidekick',
    budget: { perMinute: 60 },
    input: EMPTY_INPUT,
    run(_args, ctx) {
      return ctx.recall()
        ? { ok: true, action: 'sidekick.recall' }
        : { ok: false, action: 'sidekick.recall', reason: 'unauthorized' };
    },
  }),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.undo',
    summary: 'Undo the last confirmed terrain edit made by this sidekick.',
    tags: ['sidekick', 'undo', 'rollback', 'revert', 'terrain'],
    surfaces: ALL_SURFACES,
    effect: 'world-edit',
    budget: { perMinute: 30 },
    input: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1, maxLength: 128 },
      },
      additionalProperties: false,
    },
    run(args, ctx) {
      const requested = typeof args.taskId === 'string' ? args.taskId : undefined;
      const undone = ctx.undo(requested);
      return undone
        ? { ok: true, action: 'sidekick.undo', taskId: undone }
        : { ok: false, action: 'sidekick.undo', reason: 'nothing-to-undo' };
    },
  }),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'sidekick.survey',
    summary: 'Survey ground and landmarks around a bound reference.',
    tags: ['sidekick', 'survey', 'scan', 'inspect'],
    surfaces: ALL_SURFACES,
    effect: 'read',
    budget: { perMinute: 30 },
    input: {
      type: 'object',
      properties: {
        area: REF_SCHEMA,
        radiusM: { type: 'number', minimum: 1, maximum: 25 },
      },
      required: ['area'],
      additionalProperties: false,
    },
    run(args, ctx) {
      const area = asValidSidekickRef(args.area, '@target');
      const radiusM = asFiniteClamped(args.radiusM, 1, 25, 6);
      const taskId = ctx.dispatchTask({ kind: 'survey', area, radiusM });
      return taskId
        ? { ok: true, action: 'sidekick.survey', taskId }
        : { ok: false, action: 'sidekick.survey', reason: 'unauthorized' };
    },
  }),
  makeTerraformCapability('dig', 'Excavate a hollow at a bound terrain reference.', [
    'terrain',
    'dig',
    'carve',
    'excavate',
  ]),
  makeTerraformCapability('fill', 'Raise or fill ground at a bound terrain reference.', [
    'terrain',
    'fill',
    'raise',
    'build',
  ]),
  makeTerraformCapability('flatten', 'Level and flatten ground at a bound terrain reference.', [
    'terrain',
    'flatten',
    'level',
    'grade',
    'pad',
  ]),
  makeTerraformCapability('smooth', 'Smooth rough slopes at a bound terrain reference.', [
    'terrain',
    'smooth',
    'blend',
    'soften',
  ]),
  defineCapability<SidekickCapabilityContext, SidekickCapabilityResult>({
    name: 'terrain.dig_down',
    summary: 'Dig a vertical shaft down to a target depth at a bound reference.',
    tags: ['terrain', 'dig', 'shaft', 'down', 'excavate'],
    surfaces: ALL_SURFACES,
    effect: 'world-edit',
    budget: { perMinute: 20 },
    input: {
      type: 'object',
      properties: {
        at: REF_SCHEMA,
        depthM: { type: 'number', minimum: 0.5, maximum: 12 },
      },
      required: ['at'],
      additionalProperties: false,
    },
    run(args, ctx) {
      const at = asValidSidekickRef(args.at, '@target');
      const depthM = asFiniteClamped(args.depthM, 0.5, 12, 2);
      const taskId = ctx.dispatchTask({ kind: 'dig_down', at, depthM });
      return taskId
        ? { ok: true, action: 'terrain.dig_down', taskId }
        : { ok: false, action: 'terrain.dig_down', reason: 'unauthorized' };
    },
  }),
];

/** Builds WebMCP, remote MCP, and Prompt API tool projections from the single capability catalog. */
export function createSidekickCapabilityTools(ctx: SidekickCapabilityContext) {
  return {
    webMcp: toWebMcpTools(SIDEKICK_CAPABILITIES, ctx),
    remoteMcp: toRemoteMcpTools(SIDEKICK_CAPABILITIES),
    promptApi: toPromptApiTools(SIDEKICK_CAPABILITIES),
  };
}

/** Projects a sim `SidekickState` onto the bounded render-only `SidekickRenderState` contract (#5765). */
export function projectSidekickRenderState(
  state: SidekickState,
  reducedMotion?: boolean,
): SidekickRenderState {
  const active = state.queue[0];
  let work: SidekickRenderWork = 'idle';
  if (state.status === 'running' && active) {
    switch (active.behaviour.kind) {
      case 'terraform':
      case 'dig_down':
        work = 'dig';
        break;
      case 'survey':
        work = 'survey';
        break;
      case 'follow':
      case 'go_to':
      case 'return':
        work = 'travel';
        break;
      default:
        work = 'idle';
        break;
    }
  } else if (state.status === 'running') {
    work = 'travel';
  }
  return {
    sidekick: state.sidekick,
    pose: {
      pos: {
        ts0: state.pose.pos.ts0,
        s: state.pose.pos.s,
        u: state.pose.pos.u,
        h: state.pose.pos.h,
      },
      look: {
        yaw: state.pose.look.yaw,
        pitch: state.pose.look.pitch,
      },
    },
    mode: state.mode,
    work,
    status: state.status,
    ...(reducedMotion !== undefined ? { reducedMotion } : {}),
  };
}

const MAX_SELECTED_EXTENT_M = 10_000;
const MAX_SELECTED_PARTS = 10_000;

function ownDataValue(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return undefined;
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return desc !== undefined && Object.hasOwn(desc, 'value') ? desc.value : undefined;
}

/** Explicitly copies only validated numeric build bounds and part count for `@selected`. */
export function projectSelectedSummary(raw: unknown): ResolvedSidekickRef['selected'] | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const bounds = ownDataValue(raw, 'bounds');
  const sizeS = ownDataValue(bounds, 'sizeS');
  const sizeU = ownDataValue(bounds, 'sizeU');
  const heightM = ownDataValue(bounds, 'heightM');
  const partCount = ownDataValue(raw, 'partCount');
  if (
    typeof sizeS !== 'number' ||
    !Number.isFinite(sizeS) ||
    sizeS <= 0 ||
    sizeS > MAX_SELECTED_EXTENT_M ||
    typeof sizeU !== 'number' ||
    !Number.isFinite(sizeU) ||
    sizeU <= 0 ||
    sizeU > MAX_SELECTED_EXTENT_M ||
    typeof heightM !== 'number' ||
    !Number.isFinite(heightM) ||
    heightM <= 0 ||
    heightM > MAX_SELECTED_EXTENT_M ||
    typeof partCount !== 'number' ||
    !Number.isSafeInteger(partCount) ||
    partCount < 1 ||
    partCount > MAX_SELECTED_PARTS
  ) {
    return undefined;
  }
  return {
    bounds: { sizeS, sizeU, heightM },
    partCount,
  };
}

export interface ProjectedCardRef {
  readonly ref: SidekickRef;
  readonly radiusM: number;
  readonly slopeDeg: number;
  readonly surface: SidekickCardSurface;
  readonly featureKind?: ResolvedSidekickRef['featureKind'];
  readonly selected?: ResolvedSidekickRef['selected'];
}

/** Projects up to 6 resolved refs into card entries, keeping numeric `@selected` summaries only when enabled. */
export function projectCardRefs(
  resolvedRefs: readonly ResolvedSidekickRef[],
  allowSelected: boolean,
): ProjectedCardRef[] {
  const refs: ProjectedCardRef[] = [];
  for (const r of resolvedRefs) {
    if (refs.length >= 6) break;
    if (r.ref === '@selected') {
      if (!allowSelected) continue;
      const selected = projectSelectedSummary(r.selected);
      if (!selected) continue;
      refs.push({
        ref: '@selected',
        radiusM: r.radiusM,
        slopeDeg: r.slopeDeg,
        surface: mapMaterialToCardSurface(r.surface),
        selected,
      });
      continue;
    }
    refs.push({
      ref: r.ref,
      radiusM: r.radiusM,
      slopeDeg: r.slopeDeg,
      surface: mapMaterialToCardSurface(r.surface),
      ...(r.featureKind !== undefined ? { featureKind: r.featureKind } : {}),
    });
  }
  return refs;
}

/** Maps numeric worldgen material IDs onto the closed 7-word context card surface vocabulary. */
export function mapMaterialToCardSurface(materialId: number): SidekickCardSurface {
  switch (materialId) {
    case 0:
      return 'water';
    case 1:
      return 'sand';
    case 2:
      return 'grass';
    case 3:
      return 'rock';
    case 4:
      return 'snow';
    case 5:
      return 'foundation';
    default:
      return 'unknown';
  }
}

interface ModelContextToolLike {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  execute(args: unknown): Promise<unknown>;
}

export interface ModelContextRegisterLike {
  registerTool?(tool: ModelContextToolLike): unknown;
  unregisterTool?(name: string): void;
}

const PLACE_MENTION_RE = /@place:([\p{L}\p{N}_-][\p{L}\p{M}\p{N}_ -]{0,47})/gu;

export interface CollectCandidateRefsOptions {
  /** Include `@selected` when `?flags=sidekick-build` is active (Design 77 §4). */
  readonly includeSelected?: boolean;
}

/** Collects up to six candidate refs (`@target`, `@player`, optional `@selected`, `feature:nearest`, and mentioned `@place:` refs). */
export function collectCandidateRefs(
  text: string,
  options?: CollectCandidateRefsOptions,
): SidekickRef[] {
  const refs: SidekickRef[] = ['@target', '@player', 'feature:nearest'];
  if (options?.includeSelected) refs.push('@selected');
  for (const m of text.matchAll(PLACE_MENTION_RE)) {
    const place = m[1]?.trim();
    if (!place) continue;
    const ref = `@place:${place}` as SidekickRef;
    if (!refs.includes(ref)) refs.push(ref);
    if (refs.length >= 6) break;
  }
  return refs;
}

/** Resolves an active WebMCP `modelContext` when `?flags=webmcp` is opted in (or an override is passed). */
export function resolveSidekickModelContext(
  flags: readonly string[],
  override?: ModelContextRegisterLike | null,
): ModelContextRegisterLike | null {
  if (override !== undefined) return override;
  if (!flags.includes('webmcp')) return null;
  if (typeof navigator !== 'undefined' && 'modelContext' in navigator) {
    const mc = (navigator as Navigator & { modelContext?: ModelContextRegisterLike }).modelContext;
    if (mc && typeof mc.registerTool === 'function') return mc;
  }
  if (typeof document !== 'undefined' && 'modelContext' in document) {
    const mc = (document as Document & { modelContext?: ModelContextRegisterLike }).modelContext;
    if (mc && typeof mc.registerTool === 'function') return mc;
  }
  return null;
}

/** Registers the SK6 WebMCP sidekick tools on `modelContext` and returns a teardown function. */
export function registerSidekickWebMcp(
  modelContext: ModelContextRegisterLike | null,
  ctx: SidekickCapabilityContext,
  onError: (err: unknown, toolName: string) => void,
): () => void {
  if (!modelContext || typeof modelContext.registerTool !== 'function') return () => {};
  const cleanups: Array<() => void> = [];
  const { webMcp } = createSidekickCapabilityTools(ctx);
  for (const tool of webMcp) {
    try {
      const unregister = modelContext.registerTool(tool);
      if (typeof unregister === 'function') {
        cleanups.push(() => {
          (unregister as () => void)();
        });
      } else if (typeof modelContext.unregisterTool === 'function') {
        const toolName = tool.name;
        cleanups.push(() => modelContext.unregisterTool?.(toolName));
      }
    } catch (err) {
      onError(err, tool.name);
    }
  }
  return () => {
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // Ignore teardown errors from third-party modelContext implementations.
      }
    }
  };
}
