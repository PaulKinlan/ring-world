import {
  type Args,
  type Capability,
  defineCapability,
  type InputSchema,
  type Schema,
} from '../index.ts';

// Temporary contract constants until #7210 and #7219 expose @arcward/core here.
const BLUEPRINT_MAX_PARTS = 512;
const BLUEPRINT_MAX_FOOTPRINT_M = 64;
const BLUEPRINT_GRID_M = 2;
const BLUEPRINT_MAX_HEIGHT_M = 32;
const BLUEPRINT_STEP_H_M = 1.5;

const kinds = ['timber-beam', 'stone-wall', 'roof-slate', 'alloy-strut', 'shelter-beacon'] as const;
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
const tags: Schema = {
  type: 'array',
  maxItems: 16,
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
    mat: integer,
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
    tags,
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
    cells: integer,
    turns: { type: 'integer', enum: [1, 2, 3] },
    mat: integer,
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
    const field = parameter[args.op as keyof typeof parameter];
    if (
      Object.keys(args).length !== 3 ||
      !Object.hasOwn(args, field) ||
      (field === 'cells' && (!id(args.cells) || args.cells === 0)) ||
      (field === 'mat' && !id(args.mat))
    )
      throw new TypeError('Invalid modification');
  }
  if (name === 'build.place_blueprint') {
    const { parts } = args.blueprint as {
      parts: { s: number; u: number; h: number; mat?: number }[];
    };
    if (
      parts.some(
        (p) =>
          !Number.isSafeInteger(p.s) ||
          !Number.isSafeInteger(p.u) ||
          Math.abs(p.h) * BLUEPRINT_STEP_H_M > BLUEPRINT_MAX_HEIGHT_M ||
          (p.mat !== undefined && !id(p.mat)),
      )
    )
      throw new TypeError('Invalid part');
  }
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
    effect: name === 'build.save' ? 'local' : 'world-edit',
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
