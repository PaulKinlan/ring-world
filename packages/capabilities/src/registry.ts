import { maxQueryLength } from './search.ts';
import { type Args, type InputSchema, validateArgs } from './validate.ts';

export type Surface = 'sidekick' | 'webmcp' | 'remote-mcp';
export interface CapabilitySummary {
  readonly name: string;
  readonly summary: string;
  readonly input: InputSchema;
}
export interface CapabilityMetadata extends CapabilitySummary {
  readonly tags: readonly string[];
  readonly aliases?: readonly string[];
  readonly surfaces: readonly Surface[];
  readonly effect: 'read' | 'self' | 'sidekick' | 'world-edit' | 'social';
  readonly budget: { readonly perMinute: number };
}
export interface Capability<Context = undefined, Result = unknown> extends CapabilityMetadata {
  readonly run: (args: Args, ctx: Context) => Result;
}

export function defineCapability<Context = undefined, Result = unknown>(
  cap: Capability<Context, Result>,
): Capability<Context, Result> {
  if (!cap.name.trim() || !Number.isSafeInteger(cap.budget.perMinute) || cap.budget.perMinute < 1)
    throw new TypeError('Expected a named capability with a positive per-minute budget');
  return cap;
}

// A legacy alias may be identical to its own generated name, but never another tool's.
function generate<C extends CapabilityMetadata, T>(
  caps: readonly C[],
  surface: Surface,
  make: (cap: C, name: string) => T,
): T[] {
  const seen = new Set<string>();
  const tools: T[] = [];
  for (const cap of caps) {
    if (!cap.surfaces.includes(surface)) continue;
    const canonical =
      surface === 'sidekick' ? cap.name : `arcward_${cap.name.replaceAll('.', '_')}`;
    for (const name of new Set([canonical, ...(cap.aliases ?? [])])) {
      if (!name.trim() || seen.has(name))
        throw new TypeError(`Invalid or duplicate tool name: ${name}`);
      seen.add(name);
      tools.push(make(cap, name));
    }
  }
  return tools;
}

function descriptor(cap: CapabilityMetadata, name: string) {
  return { name, description: cap.summary, inputSchema: cap.input };
}
export function toRemoteMcpTools(caps: readonly CapabilityMetadata[]) {
  return generate(caps, 'remote-mcp', descriptor);
}
export function toPromptApiTools(caps: readonly CapabilityMetadata[]) {
  return generate(caps, 'sidekick', descriptor);
}
export function toWebMcpTools<Context = undefined, Result = unknown>(
  caps: readonly Capability<Context, Result>[],
  ...context: [Context] extends [undefined] ? [] : [Context]
) {
  return generate(caps, 'webmcp', (cap, name) => ({
    ...descriptor(cap, name),
    title: cap.summary,
    annotations: { readOnlyHint: cap.effect === 'read' },
    async execute(raw: unknown) {
      const checked = validateArgs(cap, raw);
      if (!checked.ok) throw new TypeError(checked.error);
      return cap.run(checked.args, context[0] as Context);
    },
  }));
}

// Discovery and invocation are separate. The brain never needs the full catalogue.
export const META_TOOLS = [
  {
    name: 'find_tools',
    description: 'Find up to five available tools and their input schemas.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: maxQueryLength },
        limit: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'use_tool',
    description: 'Ask to run a discovered tool with its arguments.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, args: { type: 'object', properties: {} } },
      required: ['name', 'args'],
      additionalProperties: false,
    },
  },
  {
    name: 'sidekick_say',
    description: 'Reply to the player.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
] as const satisfies readonly { name: string; description: string; inputSchema: InputSchema }[];
