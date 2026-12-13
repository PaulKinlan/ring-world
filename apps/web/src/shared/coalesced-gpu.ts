// Prototype-safe parser and cloner for `render.gpu_coalesced` events emitted by @arcward/render (#5746).
export const COALESCED_GPU_PASSES_EVENT = 'render.gpu_coalesced';
const MAX_COALESCED_HOSTS = 64;
const MAX_COALESCED_MEMBERS = 64;
const MAX_COALESCED_NAME_CHARS = 64;

export type CoalescedGpuGroups = Record<string, string[]>;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isSafePassName(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= MAX_COALESCED_NAME_CHARS &&
    v !== '__proto__' &&
    v !== 'constructor' &&
    v !== 'prototype'
  );
}

/**
 * Parses `{ groups: Record<string, string[]> }` from a `render.gpu_coalesced` obs event.
 * Returns `undefined` if malformed, `{}` if coalescing cleared, or a sanitized copy.
 */
export function parseCoalescedGpuEvent(data: unknown): CoalescedGpuGroups | undefined {
  if (!isPlainRecord(data) || !Object.hasOwn(data, 'groups')) return undefined;
  const rawGroups = data.groups;
  if (!isPlainRecord(rawGroups)) return undefined;

  const out: CoalescedGpuGroups = {};
  let hosts = 0;
  for (const host of Object.keys(rawGroups)) {
    if (hosts >= MAX_COALESCED_HOSTS) break;
    if (!Object.hasOwn(rawGroups, host) || !isSafePassName(host)) continue;
    const rawMembers = rawGroups[host];
    if (!Array.isArray(rawMembers) || rawMembers.length === 0) continue;

    const clean: string[] = [];
    for (let i = 0; i < rawMembers.length && clean.length < MAX_COALESCED_MEMBERS; i++) {
      const m = rawMembers[i];
      if (isSafePassName(m) && m !== host && !clean.includes(m)) {
        clean.push(m);
      }
    }
    if (clean.length > 0) {
      out[host] = clean;
      hosts++;
    }
  }
  return out;
}

/** Returns a deterministic sorted shallow copy of coalesced host -> member arrays. */
export function cloneCoalescedGroups(
  groups: Readonly<Record<string, readonly string[]>>,
): CoalescedGpuGroups {
  const out: CoalescedGpuGroups = {};
  for (const host of Object.keys(groups).sort()) {
    if (!Object.hasOwn(groups, host) || !isSafePassName(host)) continue;
    const members = groups[host];
    if (members && members.length > 0) {
      out[host] = [...members];
    }
  }
  return out;
}
