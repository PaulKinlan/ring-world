// Runtime flag manifest + lazy chunk loader (#5374).
// Eagerly bundles default-active flags with synchronous `configure()` hooks plus pure
// `configure()`-only boot flags; `apply()`-only default flags load in one background chunk
// during boot, and stateful opt-in flags load only when requested in `?flags=`.

import {
  BOOT_FLAG_DESCRIPTORS,
  type BootFlagDescriptor,
  EAGER_DEFAULT_CONFIGURE_FLAGS,
} from 'virtual:arcward-flag-manifest';
import { parseFlags } from '@arcward/core';
import type { FeatureFlag } from './flag-helpers.ts';

const descriptorByName = new Map<string, BootFlagDescriptor>(
  BOOT_FLAG_DESCRIPTORS.map((d) => [d.name, d]),
);
const resolvedFlags = new Map<string, FeatureFlag>(
  EAGER_DEFAULT_CONFIGURE_FLAGS.map((f) => [f.name, f]),
);
const stubFlags = new WeakSet<FeatureFlag>();
let defaultBundlePromise: Promise<void> | undefined;
let optInBundlePromise: Promise<void> | undefined;

function cacheFlags(flags: readonly FeatureFlag[]): void {
  for (const flag of flags) {
    if (flag && typeof flag === 'object') resolvedFlags.set(flag.name, flag);
  }
}

function ensureDefaultApplyFlags(): Promise<void> {
  if (!defaultBundlePromise) {
    defaultBundlePromise = import('virtual:arcward-default-flags-lazy').then(
      ({ DEFAULT_APPLY_FLAGS }) => cacheFlags(DEFAULT_APPLY_FLAGS),
      (err: unknown) => {
        defaultBundlePromise = undefined;
        throw err;
      },
    );
  }
  return defaultBundlePromise;
}

function ensureOptInLazyFlags(): Promise<void> {
  if (!optInBundlePromise) {
    optInBundlePromise = import('virtual:arcward-optin-flags-lazy').then(
      ({ OPTIN_LAZY_FLAGS }) => cacheFlags(OPTIN_LAZY_FLAGS),
      (err: unknown) => {
        optInBundlePromise = undefined;
        throw err;
      },
    );
  }
  return optInBundlePromise;
}

/**
 * Returns ordered `FeatureFlag` descriptors for synchronous boot resolution (`flagsOn`,
 * `configure()`, `replacesSkeletonHud`, and `sk.flags` naming) without eagerly importing
 * dormant opt-in or `apply()`-only flag files.
 */
export function bootFlagPlaceholders(): readonly FeatureFlag[] {
  return BOOT_FLAG_DESCRIPTORS.map((d) => {
    const loaded = resolvedFlags.get(d.name);
    if (loaded) return loaded;
    const stub: FeatureFlag = {
      name: d.name,
      task: '',
      turnsOn: '',
      ...(d.defaultEnabled ? { defaultEnabled: true } : {}),
      ...(d.replacesSkeletonHud ? { replacesSkeletonHud: true } : {}),
    };
    stubFlags.add(stub);
    return stub;
  });
}

function optInConfigureDescriptors(search: string): BootFlagDescriptor[] {
  if (!search?.includes('flags=')) return [];
  const requested = parseFlags(search);
  const out: BootFlagDescriptor[] = [];
  for (const name of requested) {
    if (name.startsWith('no-') || name.startsWith('-')) continue;
    if (requested.has(`no-${name}`) || requested.has(`-${name}`)) continue;
    if (resolvedFlags.has(name)) continue;
    const desc = descriptorByName.get(name);
    if (desc?.configure) out.push(desc);
  }
  return out;
}

/**
 * True when `?flags=` explicitly requests any opt-in flag that defines `configure()` and is
 * not yet loaded in memory, allowing page entries to preload opt-in flags before `startSkeleton`.
 */
export function needsOptInConfigurePreload(search: string): boolean {
  return optInConfigureDescriptors(search).length > 0;
}

/** Preloads requested opt-in `configure()` flag modules before `startSkeleton` runs. */
export async function preloadOptInConfigureFlags(search: string): Promise<void> {
  if (!needsOptInConfigurePreload(search)) return;
  try {
    await ensureOptInLazyFlags();
  } catch {
    // Allow boot to continue cleanly if the opt-in bundle fails to load.
  }
}

/**
 * Loads the real modules for any active stub flags that define `apply()`, preserving exact
 * `flagsOn` ordering while keeping opt-in flags untouched on bare `/` boots.
 */
export async function resolveActiveLazyFlags(
  on: readonly FeatureFlag[],
  onLoadError?: (err: unknown, flag: FeatureFlag) => void,
): Promise<FeatureFlag[]> {
  let needDefault = false;
  let needOptIn = false;
  let firstDefault: FeatureFlag | undefined;
  let firstOptIn: FeatureFlag | undefined;
  for (const flag of on) {
    if (!stubFlags.has(flag) || resolvedFlags.has(flag.name)) continue;
    const desc = descriptorByName.get(flag.name);
    if (!desc?.apply) continue;
    if (desc.defaultEnabled || desc.isDefault) {
      needDefault = true;
      firstDefault ??= flag;
    } else {
      needOptIn = true;
      firstOptIn ??= flag;
    }
  }
  const tasks: Promise<void>[] = [];
  if (needDefault) {
    tasks.push(
      ensureDefaultApplyFlags().catch((err) => {
        if (firstDefault) onLoadError?.(err, firstDefault);
      }),
    );
  }
  if (needOptIn) {
    tasks.push(
      ensureOptInLazyFlags().catch((err) => {
        if (firstOptIn) onLoadError?.(err, firstOptIn);
      }),
    );
  }
  if (tasks.length > 0) await Promise.all(tasks);
  return on.map((flag) => (stubFlags.has(flag) ? (resolvedFlags.get(flag.name) ?? flag) : flag));
}
