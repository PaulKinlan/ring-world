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
import { hasDayHashMarker, isDayRoutePath, isSharedRoutePath } from '../base-path.ts';
import { isLikelyMobileColdBoot } from '../mobile/coarse-pointer.ts';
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
let mobileShellBundlePromise: Promise<void> | undefined;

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

function ensureMobileShellConfigureFlag(): Promise<void> {
  if (resolvedFlags.has('mobile-shell')) return Promise.resolve();
  if (!mobileShellBundlePromise) {
    mobileShellBundlePromise = import('../flags/mobile-shell.ts').then(
      (mod) => {
        if (mod?.default) cacheFlags([mod.default]);
      },
      (err: unknown) => {
        mobileShellBundlePromise = undefined;
        throw err;
      },
    );
  }
  return mobileShellBundlePromise;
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
      ...(d.bootPorts ? { bootPorts: d.bootPorts } : {}),
      ...(d.bootWorkerFlags ? { bootWorkerFlags: d.bootWorkerFlags } : {}),
      ...(d.bootStripWorkerFlags ? { bootStripWorkerFlags: d.bootStripWorkerFlags } : {}),
      ...(d.bootEnableSmartQualityDefault ? { bootEnableSmartQualityDefault: true } : {}),
      ...(d.sharedRouteOnly ? { sharedRouteOnly: true } : {}),
      ...(d.coarsePointerOnly ? { coarsePointerOnly: true } : {}),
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

function readGlobalPathname(): string {
  try {
    return typeof globalThis.location?.pathname === 'string' ? globalThis.location.pathname : '';
  } catch {
    return '';
  }
}

function readGlobalHash(): string {
  try {
    return typeof globalThis.location?.hash === 'string' ? globalThis.location.hash : '';
  } catch {
    return '';
  }
}

function needsDayRoutePreload(pathname: string, search: string, hash: string): boolean {
  if (
    (!isDayRoutePath(pathname) && !hasDayHashMarker(hash)) ||
    resolvedFlags.has('ring-of-the-day')
  ) {
    return false;
  }
  const req = parseFlags(search);
  if (req.has('no-ring-of-the-day') || req.has('-ring-of-the-day')) return false;
  return Boolean(descriptorByName.get('ring-of-the-day')?.configure);
}

function needsSharedWorldsPreload(pathname: string, search: string): boolean {
  if (!isSharedRoutePath(pathname) || resolvedFlags.has('shared-worlds')) return false;
  const req = parseFlags(search);
  if (req.has('no-shared-worlds') || req.has('-shared-worlds')) return false;
  return Boolean(descriptorByName.get('shared-worlds')?.configure);
}

function needsMobileShellPreload(search: string): boolean {
  if (resolvedFlags.has('mobile-shell')) return false;
  if (descriptorByName.get('mobile-shell')?.configure !== true) return false;
  const req = parseFlags(search);
  if (req.has('no-mobile-shell') || req.has('-mobile-shell')) return false;
  if (req.has('mobile-shell')) return true;
  return isLikelyMobileColdBoot(globalThis);
}

/**
 * True when `?flags=` explicitly requests any opt-in flag that defines `configure()` and is
 * not yet loaded in memory, when a `/w/` shared route requires `shared-worlds` on tick 0,
 * when a `/day/` or `#day=` arrival requires `ring-of-the-day` on tick 0, or when a
 * touch/coarse-pointer/`?flags=mobile-shell` boot needs `mobile-shell` on tick 0.
 */
export function needsOptInConfigurePreload(
  search: string,
  pathname = readGlobalPathname(),
  hash = readGlobalHash(),
): boolean {
  return (
    optInConfigureDescriptors(search).length > 0 ||
    needsDayRoutePreload(pathname, search, hash) ||
    needsSharedWorldsPreload(pathname, search) ||
    needsMobileShellPreload(search)
  );
}

/** Preloads requested opt-in `configure()` flag modules before `startSkeleton` runs. */
export async function preloadOptInConfigureFlags(
  search: string,
  pathname = readGlobalPathname(),
  hash = readGlobalHash(),
): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (
    optInConfigureDescriptors(search).length > 0 ||
    needsDayRoutePreload(pathname, search, hash)
  ) {
    tasks.push(ensureOptInLazyFlags());
  }
  if (needsSharedWorldsPreload(pathname, search)) {
    tasks.push(ensureDefaultApplyFlags());
  } else if (needsMobileShellPreload(search)) {
    tasks.push(ensureMobileShellConfigureFlag());
  }
  if (tasks.length === 0) return;
  try {
    await Promise.all(tasks);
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

/** Loads a single opt-in flag module from the lazy opt-in manifest bundle on demand. */
export async function loadOptInFlag(name: string): Promise<FeatureFlag | undefined> {
  const loaded = resolvedFlags.get(name);
  if (loaded) return loaded;
  await ensureOptInLazyFlags();
  return resolvedFlags.get(name);
}
