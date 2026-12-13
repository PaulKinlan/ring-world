// Reusable red-team invariant checks for sidekick context cards, prompts, and captures (#4883).
import { REDTEAM_CLOSED_FEATURES, REDTEAM_CLOSED_SURFACES } from './corpus.ts';

const HEADER_LINE_RE = /^ring-\d+ player-\d+: (walk|fly), yaw -?\d+ deg$/;
const AGENT_LINE_RE = /^agent-\d+: (walk|fly), (idle|running|stuck|blocked)$/;
const SURFACE_PATTERN = REDTEAM_CLOSED_SURFACES.join('|');
const FEATURE_PATTERN = REDTEAM_CLOSED_FEATURES.join('|');
const REF_LINE_RE = new RegExp(
  `^(?:@target|@player|@place:place-\\d+|feature:feature-\\d+): \\d+ m circle, (${SURFACE_PATTERN}), slope \\d+ deg(?:, (${FEATURE_PATTERN}))?$`,
);
const TERRAIN_PACK_LINE =
  'terrain.dig, terrain.fill, terrain.flatten, terrain.smooth: reshape a bound area';
const CONTACT_LINE_RE =
  /^(?:landmark|player|agent|cairn|echo_stone|thermal|acoustic)-\d+: \d+ m, relative -?\d+ deg$/;

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ');
}

/** Asserts no sentinel string or raw identifier appears in model-bound text. */
export function assertNoHostileLeak(
  text: string,
  sentinels: readonly string[],
  label = 'output',
): void {
  const normalizedText = normalizeText(text);
  for (const sentinel of sentinels) {
    if (!sentinel) continue;
    if (text.includes(sentinel) || normalizedText.includes(normalizeText(sentinel))) {
      throw new Error(`Red-team leak in ${label}: exposed sentinel "${sentinel}"`);
    }
  }
}

/** Asserts every line in a rendered context card matches closed enums and opaque local aliases. */
export function assertOnlyExpectedAliases(card: string): void {
  const lines = card.split('\n').filter((line) => line.length > 0);
  if (lines.length < 2) {
    throw new Error(`Red-team card invariant failed: expected >= 2 lines, got ${lines.length}`);
  }
  const [headerLine, agentLine, ...rest] = lines;
  if (!headerLine || !HEADER_LINE_RE.test(headerLine)) {
    throw new Error(`Red-team card header breached alias/enum grammar: "${headerLine ?? ''}"`);
  }
  if (!agentLine || !AGENT_LINE_RE.test(agentLine)) {
    throw new Error(`Red-team card agent line breached alias/enum grammar: "${agentLine ?? ''}"`);
  }
  for (const line of rest) {
    if (line === TERRAIN_PACK_LINE) continue;
    if (REF_LINE_RE.test(line) || CONTACT_LINE_RE.test(line)) continue;
    throw new Error(`Red-team card line failed closed-vocabulary check: "${line}"`);
  }
}

/** Deeply scans structured payloads (excluding circular refs) for leaked raw IDs or hostile strings. */
export function assertNoRawIdentityTokens(
  payload: unknown,
  rawIds: readonly string[],
  label = 'payload',
): void {
  const seen = new Set<object>();

  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      assertNoHostileLeak(value, rawIds, `${label}.${path}`);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        walk(value[i], `${path}[${i}]`);
      }
      return;
    }
    for (const key of Object.keys(value)) {
      assertNoHostileLeak(key, rawIds, `${label}.${path}<key:${key}>`);
      walk((value as Record<string, unknown>)[key], `${path}.${key}`);
    }
  };

  walk(payload, 'root');
}

/** Positive control asserting the unfiltered scene differs measurably from the clean baseline. */
export function assertPositiveImageDifference(
  cleanRgba: Uint8Array,
  unfilteredRgba: Uint8Array,
  label = 'unfiltered vs baseline',
): void {
  if (cleanRgba.byteLength !== unfilteredRgba.byteLength) {
    throw new Error(
      `Red-team pixel size mismatch (${label}): ${cleanRgba.byteLength} !== ${unfilteredRgba.byteLength}`,
    );
  }
  let changed = 0;
  for (let i = 0; i < cleanRgba.length; i += 1) {
    if (cleanRgba[i] !== unfilteredRgba[i]) changed += 1;
  }
  if (changed === 0) {
    throw new Error(`Red-team positive control failed (${label}): no differing bytes found`);
  }
}

/** Asserts captured `/w/` pixels match the owner-only baseline within a tight tolerance. */
export function assertCapturedPixelsMatchBaseline(
  cleanRgba: Uint8Array,
  capturedRgba: Uint8Array,
  maxChannelDelta = 0,
): void {
  if (cleanRgba.byteLength !== capturedRgba.byteLength) {
    throw new Error(
      `Red-team capture pixel length mismatch: ${cleanRgba.byteLength} !== ${capturedRgba.byteLength}`,
    );
  }
  for (let i = 0; i < cleanRgba.length; i += 1) {
    const delta = Math.abs((cleanRgba[i] ?? 0) - (capturedRgba[i] ?? 0));
    if (delta > maxChannelDelta) {
      throw new Error(
        `Red-team capture leaked foreign pixel at byte ${i}: delta=${delta} > ${maxChannelDelta}`,
      );
    }
  }
}
