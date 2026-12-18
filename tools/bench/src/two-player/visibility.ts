// Two-player visibility action parsing and state machine (#6198).
// `live-presence/boot.ts` toggles button text (`Hide me` when public, `Go Public` when stealth)
// rather than setting `aria-pressed` on the visibility toggle.

type VisibilityState = 'public' | 'stealth';

export interface VisibilityButtonSnapshot {
  readonly state: VisibilityState | null;
  readonly disabled: boolean;
}

interface VisibilityController {
  readState: () => Promise<VisibilityButtonSnapshot | null>;
  clickToggle: () => Promise<void>;
}

interface EnsureVisibilityResult {
  readonly visibilityStart: VisibilityState | null;
  readonly visibilityAfter: VisibilityState | null;
  readonly clickedGoPublic: boolean;
}

interface EnsureVisibilityOptions {
  readonly deadlineMs: number;
  readonly pollIntervalMs?: number;
  readonly clickSettleMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_POLL_INTERVAL_MS = 150;
const CLICK_SETTLE_POLL_MS = 100;
const DEFAULT_CLICK_SETTLE_MS = 5_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Interprets the visibility toggle button's action label into current player visibility.
 * `Hide me` means the player is currently `public`; `Go Public` means `stealth`;
 * anything else is `null` (`unknown`) so callers never mis-click an unfamiliar state.
 */
export function parseVisibilityActionText(
  rawText: string | null | undefined,
): VisibilityState | null {
  if (typeof rawText !== 'string') return null;
  const normalized = rawText.replace(/\s+/g, ' ').trim().toLowerCase();
  if (normalized === 'hide me') return 'public';
  if (normalized === 'go public') return 'stealth';
  return null;
}

/** Builds a visibility snapshot from the visibility toggle button's text and disabled state. */
export function parseVisibilityButtonState(
  rawText: string | null | undefined,
  disabled: boolean,
): VisibilityButtonSnapshot {
  return {
    state: parseVisibilityActionText(rawText),
    disabled,
  };
}

async function pollSnapshot(
  deadlineMs: number,
  intervalMs: number,
  now: () => number,
  sleep: (ms: number) => Promise<void>,
  read: () => Promise<VisibilityButtonSnapshot | null>,
  accept: (snap: VisibilityButtonSnapshot | null) => boolean,
): Promise<{ readonly ready: boolean; readonly snapshot: VisibilityButtonSnapshot | null }> {
  let latest: VisibilityButtonSnapshot | null = null;
  while (now() < deadlineMs) {
    latest = await read();
    if (accept(latest)) return { ready: true, snapshot: latest };
    const remaining = deadlineMs - now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  }
  latest = await read();
  return { ready: accept(latest), snapshot: latest };
}

/** Wait through hydration without clicking: only an enabled public toggle proves a mismatch. */
export async function waitForReloadStealth(
  read: VisibilityController['readState'],
  opts: Pick<EnsureVisibilityOptions, 'deadlineMs' | 'now' | 'sleep'>,
): Promise<void> {
  const { ready, snapshot } = await pollSnapshot(
    opts.deadlineMs,
    DEFAULT_POLL_INTERVAL_MS,
    opts.now ?? Date.now,
    opts.sleep ?? defaultSleep,
    read,
    (button) => button?.state === 'stealth' && !button.disabled,
  );
  if (ready) return;
  if (snapshot?.state === 'public' && !snapshot.disabled) {
    throw new Error('B lost stealth preference on reload: toggle shows public');
  }
  const reason = !snapshot
    ? 'toggle missing or unreadable'
    : snapshot.disabled
      ? `toggle disabled (state: ${snapshot.state ?? 'unknown'})`
      : 'unknown toggle label';
  throw new Error(`B visibility UI timeout on reload: ${reason}`);
}

/**
 * Ensures a player is in `public` visibility, clicking the toggle only when the button
 * explicitly shows `'Go Public'` (`stealth`). Never clicks on `'public'` (`'Hide me'`) or
 * unknown/disabled states.
 */
export async function ensurePublicVisibilityState(
  controller: VisibilityController,
  opts: EnsureVisibilityOptions,
): Promise<EnsureVisibilityResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const pollIntervalMs = Math.max(1, opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const clickSettleMs = Math.max(1, opts.clickSettleMs ?? DEFAULT_CLICK_SETTLE_MS);

  const initial = await pollSnapshot(
    opts.deadlineMs,
    pollIntervalMs,
    now,
    sleep,
    () => controller.readState(),
    (info) => info !== null && !info.disabled && info.state !== null,
  );

  const visibilityStart = initial.snapshot?.state ?? null;
  if (!initial.ready || initial.snapshot?.state !== 'stealth') {
    return {
      visibilityStart,
      visibilityAfter: visibilityStart,
      clickedGoPublic: false,
    };
  }

  await controller.clickToggle();
  const settleDeadline = Math.min(opts.deadlineMs, now() + clickSettleMs);
  const settled = await pollSnapshot(
    settleDeadline,
    CLICK_SETTLE_POLL_MS,
    now,
    sleep,
    () => controller.readState(),
    (info) => info?.state === 'public',
  );

  return {
    visibilityStart,
    visibilityAfter: settled.snapshot?.state ?? null,
    clickedGoPublic: true,
  };
}
