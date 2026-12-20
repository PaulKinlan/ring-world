import type { FeatureKind, ResolvedSidekickRef, SidekickState } from '@arcward/core';
import type { AgentPose, AgentRadarItem } from '@arcward/sim';

const surfaces = ['grass', 'sand', 'rock', 'snow', 'water', 'foundation', 'unknown'] as const;
const features = [
  'peak',
  'ridge',
  'canyon',
  'basin',
  'vista',
  'shore',
  'waterfall',
] as const satisfies readonly FeatureKind[];
const contacts = ['landmark', 'explorer', 'cairn', 'echo_stone', 'thermal', 'acoustic'] as const;

/** Project before calling: resolve ring-specific material numbers to surface classes,
 * omit labels, task payloads, radar summaries and all other free text. */
export interface CardInput {
  pose: Pick<AgentPose, 'mode' | 'yawDeg'> & { ringKey: string };
  sidekick: Pick<SidekickState, 'ownerId' | 'sidekick' | 'mode' | 'status'>;
  refs: readonly (Pick<
    ResolvedSidekickRef,
    'ref' | 'radiusM' | 'slopeDeg' | 'featureKind' | 'selected'
  > & {
    surface: (typeof surfaces)[number];
  })[];
  perception: readonly Pick<
    AgentRadarItem,
    'kind' | 'id' | 'actorKind' | 'distM' | 'relBearingDeg'
  >[];
  packs: { digHeld: boolean };
}

function check(valid: boolean): asserts valid {
  if (!valid) throw new TypeError('Invalid context card');
}

// Snapshot only own data properties. Never coerce, call accessors or echo rejected values.
function record<T extends object>(value: T, fields: readonly (keyof T)[]): T {
  check(
    typeof value === 'object' &&
      value !== null &&
      Object.getPrototypeOf(value) === Object.prototype,
  );
  const result = Object.create(null) as T;
  for (const key of Reflect.ownKeys(value)) {
    check(fields.includes(key as keyof T));
    const property = Object.getOwnPropertyDescriptor(value, key);
    check(property !== undefined && Object.hasOwn(property, 'value'));
    result[key as keyof T] = property.value;
  }
  return result;
}

function list<T>(value: readonly T[], limit: number): T[] {
  check(
    Array.isArray(value) &&
      value.length <= limit &&
      Reflect.ownKeys(value).length === value.length + 1,
  );
  return Array.from({ length: value.length }, (_, i) => {
    const item = Object.getOwnPropertyDescriptor(value, i);
    check(item !== undefined && Object.hasOwn(item, 'value'));
    return item.value as T;
  });
}

function word(value: string, choices: readonly string[]): string {
  check(choices.includes(value));
  return value;
}

const MAX_SELECTED_EXTENT_M = 10_000;
const MAX_SELECTED_PARTS = 10_000;

function number(value: number, min: number, max: number): number {
  check(Number.isFinite(value) && value >= min && value <= max);
  return Math.round(value);
}

function extent(value: number): number {
  check(Number.isFinite(value) && value > 0 && value <= MAX_SELECTED_EXTENT_M);
  return Math.round(value * 10) / 10 || 0.1;
}

function partCount(value: number): number {
  check(Number.isSafeInteger(value) && value >= 1 && value <= MAX_SELECTED_PARTS);
  return value;
}

function id(value: string): string {
  check(typeof value === 'string' && value.length > 0 && value.length <= 256);
  return value;
}

/** One builder per owner/session. Discard on reset; never recycle an alias mid-session. */
export function createContextCardBuilder() {
  const aliases = new Map<string, string>();
  const counts = new Map<string, number>();
  return (input: CardInput): string => {
    const data = record(input, ['pose', 'sidekick', 'refs', 'perception', 'packs']);
    const pose = record(data.pose, ['ringKey', 'mode', 'yawDeg']);
    const state = record(data.sidekick, ['ownerId', 'sidekick', 'mode', 'status']);
    const { digHeld } = record(data.packs, ['digHeld']);
    check(typeof digHeld === 'boolean');
    // Commit new handles only after the entire input passes validation.
    const pending = new Map<string, string>();
    const next = new Map(counts);
    function alias(kind: string, raw: string): string {
      const key = `${kind}:${id(raw)}`;
      const known = aliases.get(key) ?? pending.get(key);
      if (known) return known;
      check(aliases.size + pending.size < 4096);
      const n = (next.get(kind) ?? 0) + 1;
      next.set(kind, n);
      const handle = `${kind}-${n}`;
      pending.set(key, handle);
      return handle;
    }
    function binding(ref: string): string {
      if (ref === '@target' || ref === '@player' || ref === '@selected') return ref;
      check(typeof ref === 'string');
      if (ref.startsWith('@place:')) return `@place:${alias('place', ref.slice(7))}`;
      check(ref.startsWith('feature:'));
      return `feature:${alias('feature', ref.slice(8))}`;
    }
    const modes = ['walk', 'fly'];
    const lines = [
      `${alias('ring', pose.ringKey)} ${alias('player', state.ownerId)}: ${word(pose.mode, modes)}, yaw ${number(pose.yawDeg, -360, 360)} deg`,
      `${alias('agent', state.sidekick)}: ${word(state.mode, modes)}, ${word(state.status, ['idle', 'running', 'stuck', 'blocked'])}`,
    ];
    for (const item of list(data.refs, 6)) {
      const ref = record(item, [
        'ref',
        'radiusM',
        'slopeDeg',
        'surface',
        'featureKind',
        'selected',
      ]);
      const boundRef = binding(ref.ref);
      const feature = ref.featureKind === undefined ? '' : `, ${word(ref.featureKind, features)}`;
      let selected = '';
      if (ref.ref === '@selected') {
        check(ref.selected !== undefined);
        const summary = record(ref.selected, ['bounds', 'partCount']);
        const bounds = record(summary.bounds, ['sizeS', 'sizeU', 'heightM']);
        const parts = partCount(summary.partCount);
        selected = `, build ${extent(bounds.sizeS)}x${extent(bounds.sizeU)}x${extent(bounds.heightM)} m, ${parts} ${parts === 1 ? 'part' : 'parts'}`;
      } else {
        check(ref.selected === undefined);
      }
      lines.push(
        `${boundRef}: ${number(ref.radiusM, 0, 100000)} m circle, ${word(ref.surface, surfaces)}, slope ${number(ref.slopeDeg, 0, 90)} deg${feature}${selected}`,
      );
    }
    if (digHeld)
      lines.push(
        'terrain.dig, terrain.fill, terrain.flatten, terrain.smooth: reshape a bound area',
      );
    const radar = list(data.perception, 64).map((item) => {
      const hit = record(item, ['kind', 'id', 'actorKind', 'distM', 'relBearingDeg']);
      const kind = word(hit.kind, contacts);
      if (hit.actorKind !== undefined) word(hit.actorKind, ['human', 'agent']);
      const namespace =
        kind === 'explorer' ? (hit.actorKind === 'agent' ? 'agent' : 'player') : kind;
      return {
        namespace,
        raw: id(hit.id),
        distance: number(hit.distM, 0, 1e9),
        bearing: number(hit.relBearingDeg, -180, 180),
      };
    });
    // Fixed vocabulary is ASCII. Reserve two characters per estimated token;
    // always keep complete bindings and discard distant contacts first.
    let card = lines.join('\n');
    for (const hit of radar.sort((a, b) => a.distance - b.distance).slice(0, 12)) {
      const line = `${alias(hit.namespace, hit.raw)}: ${hit.distance} m, relative ${hit.bearing} deg`;
      if (card.length + 1 + line.length > 1200) break;
      card += `\n${line}`;
    }
    for (const [key, handle] of pending) aliases.set(key, handle);
    for (const [key, count] of next) counts.set(key, count);
    return card;
  };
}

/** Single turn. For multi-turn plans, retain a session builder instead. */
export function buildContextCard(input: CardInput): string {
  return createContextCardBuilder()(input);
}
