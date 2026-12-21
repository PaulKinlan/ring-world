import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type BuildingPartKind,
  isBuildStep,
} from '@arcward/core';
import { type Capability, defineCapability } from '../registry.ts';
import type { Args, InputSchema, Schema } from '../validate.ts';

// Core exports the union, not a runtime enum. Keep the schema exhaustive.
const kinds = Object.keys({
  'timber-beam': true,
  'stone-wall': true,
  'roof-slate': true,
  'alloy-strut': true,
  'shelter-beacon': true,
  floor: true,
  stair: true,
  'door-frame': true,
  'window-wall': true,
  arch: true,
  post: true,
  fence: true,
  railing: true,
  'bridge-deck': true,
  lamp: true,
  'roof-ridge': true,
  ramp: true,
  column: true,
  platform: true,
  canopy: true,
} satisfies Record<BuildingPartKind, true>);
type Edit = 'build.place_blueprint' | 'build.modify' | 'build.from_library' | 'build.layout_script';

/** The caller binds handles to the current owner and task, never to other players' data. */
export interface BuildContext {
  describe(
    target: '@selected' | '@target',
  ): Promise<readonly { kind: string }[]> | readonly { kind: string }[];
  submit(name: Edit | 'build.save', args: Args): unknown;
}

function object(
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): InputSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}
function strings(...values: string[]): Schema {
  return { type: 'string', enum: values };
}
const kind = strings(...kinds);
const at = strings('@target', '@player');
const integer: Schema = { type: 'integer' };
// Enums reject invalid requests; minimum/maximum would silently clamp them.
const material: Schema = { type: 'integer', enum: [0, 1, 2] };
const maxVerticalCells = Math.floor(BLUEPRINT_MAX_HEIGHT_M / BLUEPRINT_STEP_H_M);
const cells: Schema = {
  type: 'integer',
  enum: Array.from({ length: BLUEPRINT_MAX_FOOTPRINT_M / BLUEPRINT_GRID_M }, (_, i) => i + 1),
};
const tags: Schema = {
  type: 'array',
  maxItems: 32,
  items: { type: 'string', minLength: 1, maxLength: 64 },
  description: 'Private tags supplied by the owner only.',
};
const part = object(
  {
    kind,
    s: integer,
    u: integer,
    h: integer,
    rot: { type: 'integer', enum: [0, 1, 2, 3] },
    mat: material,
  },
  ['kind', 's', 'u', 'h', 'rot'],
);
const blueprint = object(
  {
    v: { type: 'integer', enum: [1] },
    parts: { type: 'array', items: part, minItems: 1, maxItems: BLUEPRINT_MAX_PARTS },
    footprintM: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: {
        type: 'integer',
        enum: Array.from(
          { length: BLUEPRINT_MAX_FOOTPRINT_M / BLUEPRINT_GRID_M },
          (_, i) => (i + 1) * BLUEPRINT_GRID_M,
        ),
      },
    },
    // No tags: on a placement they would come from the caller, not the owner (77 §4).
  },
  ['v', 'parts', 'footprintM'],
);

const parameter = {
  taller: 'cells',
  shorter: 'cells',
  wider: 'cells',
  rotate: 'turns',
  swap_material: 'mat',
  remove_group: 'group',
} as const;
const modify = object(
  {
    target: strings('@selected'),
    op: strings(...Object.keys(parameter)),
    cells,
    turns: { type: 'integer', enum: [1, 2, 3] },
    mat: material,
    group: kind,
  },
  ['target', 'op'],
);

// validateArgs clamps numeric bounds. Never silently remap handles or material IDs.
function id(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function checkRequest(name: Edit | 'build.save', args: Args) {
  if (name === 'build.modify') {
    const step = { ...args, kind: 'modify' } as const;
    if (Object.keys(args).length !== 3 || !isBuildStep(step))
      throw new TypeError('Invalid modification');
    if ((step.op === 'taller' || step.op === 'shorter') && step.cells > maxVerticalCells)
      throw new TypeError('Resize exceeds blueprint height');
  }
  if (name === 'build.place_blueprint' && !isBuildStep({ ...args, kind: 'place' }))
    throw new TypeError('Invalid blueprint placement');
  if (
    (name === 'build.from_library' && !id(args.id)) ||
    (name === 'build.layout_script' && !id(args.scriptId))
  )
    throw new TypeError('Invalid owner-local handle');
}

const surfaces = ['sidekick', 'webmcp', 'remote-mcp'] as const;
function request(name: Edit | 'build.save', summary: string, tags: string[], input: InputSchema) {
  return defineCapability<BuildContext>({
    name,
    summary,
    tags,
    input,
    surfaces,
    // Saving touches only the owner's private library, never the shared world.
    effect: name === 'build.save' ? 'self' : 'world-edit',
    budget: { perMinute: 6 },
    run(args, ctx) {
      checkRequest(name, args);
      return ctx.submit(name, args);
    },
  });
}

/** Design 77 §4. No registration or effect execution at module load. */
export function buildCapabilities(flags: {
  sidekick: boolean;
  'sidekick-build': boolean;
}): Capability<BuildContext>[] {
  if (!flags.sidekick || !flags['sidekick-build']) return [];
  return [
    request(
      'build.place_blueprint',
      'Queue a blueprint at a bound site.',
      ['tower', 'wall', 'bridge', 'construct'],
      object({ blueprint, at }),
    ),
    defineCapability<BuildContext>({
      name: 'build.describe',
      summary: 'Count parts by kind in the selected or targeted build.',
      tags: ['inspect', 'size', 'measure'],
      surfaces,
      effect: 'read',
      budget: { perMinute: 30 },
      input: object({ target: strings('@target', '@selected') }),
      async run(args, ctx) {
        const parts = await ctx.describe(args.target as '@target' | '@selected');
        return kinds.flatMap((kind) => {
          const count = parts.filter((part) => part.kind === kind).length;
          return count ? [{ kind, count }] : [];
        });
      },
    }),
    request(
      'build.modify',
      'Change @selected: cells for resizing, turns for rotate, mat for swap_material, group for remove_group.',
      ['taller', 'wider', 'shorter', 'rotate', 'material', 'remove'],
      modify,
    ),
    request(
      'build.save',
      'Save the last build in your private library.',
      ['keep', 'store'],
      object({ tags }, []),
    ),
    request(
      'build.from_library',
      'Place a saved blueprint by owner-local ID.',
      ['reuse', 'load'],
      object({ at, id: integer }),
    ),
    request(
      'build.layout_script',
      'Place the sandbox output of a layout script bound to this task by ID.',
      ['village', 'generate'],
      object({ at, scriptId: integer }),
    ),
  ];
}
