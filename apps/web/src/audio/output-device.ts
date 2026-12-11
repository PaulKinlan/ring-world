// Progressive `AudioContext.setSinkId()` capability probe, output-device listing, and sink switcher
// (Refs #4800 Slice 3). Strictly lazy: adds 0 B to bare `/` cold boot.
import { obs } from '@arcward/obs';

/** Canonical silent sink identifier mapping cleanly to Chrome's `{ type: 'none' }` AudioSinkOptions. */
export const SILENT_AUDIO_SINK_ID = 'silent';
export const MAX_AUDIO_SINK_ID_CHARS = 256;
export const MAX_AUDIO_DEVICE_LABEL_CHARS = 160;

export type AudioSinkOptionArg = string | { readonly type: 'none' };

export interface AudioOutputContextLike {
  readonly state?: string;
  readonly sinkId?: unknown;
  setSinkId?(sinkId: AudioSinkOptionArg): Promise<void>;
  addEventListener?(type: string, listener: EventListener): void;
  removeEventListener?(type: string, listener: EventListener): void;
}

export interface AudioMediaDeviceLike {
  readonly deviceId?: string;
  readonly kind?: string;
  readonly label?: string;
  readonly groupId?: string;
}

export interface AudioMediaDevicesLike {
  enumerateDevices?(): Promise<readonly AudioMediaDeviceLike[]>;
  addEventListener?(type: string, listener: EventListener): void;
  removeEventListener?(type: string, listener: EventListener): void;
}

export interface AudioOutputNavigatorLike {
  readonly mediaDevices?: AudioMediaDevicesLike | null;
}

export interface AudioOutputDeviceEntry {
  readonly deviceId: string;
  readonly label: string;
  readonly groupId: string;
  readonly isDefault: boolean;
}

export type SetAudioSinkOutcome =
  | { readonly ok: true; readonly sinkId: string; readonly muted: boolean }
  | {
      readonly ok: false;
      readonly reason: 'unsupported' | 'invalid-sink' | 'closed' | 'error';
      readonly message: string;
    };

function sanitizeControlText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw.charAt(i);
  }
  return out.trim();
}

/** Formats the active `AudioContext.sinkId` property into `'default'`, `'silent'`, or device ID. */
export function readCurrentAudioSinkId(ctx: AudioOutputContextLike | null | undefined): string {
  if (!ctx) return 'default';
  const raw = ctx.sinkId;
  if (raw && typeof raw === 'object' && 'type' in raw) {
    return (raw as { readonly type?: unknown }).type === 'none' ? SILENT_AUDIO_SINK_ID : 'default';
  }
  if (typeof raw === 'string') {
    const clean = sanitizeControlText(raw, MAX_AUDIO_SINK_ID_CHARS);
    return clean.length > 0 ? clean : 'default';
  }
  return 'default';
}

/**
 * Returns `true` when `AudioContext.setSinkId` is available on the given context (or on
 * `globalThis.AudioContext.prototype` when no context is passed, allocating nothing).
 */
export function isAudioOutputSelectionSupported(ctx?: AudioOutputContextLike | null): boolean {
  if (ctx) {
    return typeof ctx.setSinkId === 'function';
  }
  const ctor = (
    globalThis as {
      readonly AudioContext?: { readonly prototype?: { readonly setSinkId?: unknown } };
    }
  ).AudioContext;
  return typeof ctor?.prototype?.setSinkId === 'function';
}

/** Probes enumerated audio output devices cleanly without throwing when permissions/APIs are absent. */
export async function listAudioOutputDevices(
  nav: AudioOutputNavigatorLike | null | undefined = (
    globalThis as { readonly navigator?: AudioOutputNavigatorLike }
  ).navigator,
): Promise<AudioOutputDeviceEntry[]> {
  const md = nav?.mediaDevices;
  if (!md || typeof md.enumerateDevices !== 'function') {
    return [];
  }
  try {
    const raw = await md.enumerateDevices();
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: AudioOutputDeviceEntry[] = [];
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      if (entry?.kind !== 'audiooutput') continue;
      const rawId = typeof entry.deviceId === 'string' ? entry.deviceId : '';
      const deviceId = sanitizeControlText(rawId, MAX_AUDIO_SINK_ID_CHARS);
      if (seen.has(deviceId)) continue;
      seen.add(deviceId);
      const isDefault = deviceId === '' || deviceId === 'default';
      const rawLabel = sanitizeControlText(entry.label, MAX_AUDIO_DEVICE_LABEL_CHARS);
      const label =
        rawLabel || (isDefault ? 'System Default Output' : `Audio Output ${out.length + 1}`);
      const groupId = sanitizeControlText(entry.groupId, MAX_AUDIO_SINK_ID_CHARS);
      out.push({ deviceId, label, groupId, isDefault });
    }
    return out;
  } catch {
    return [];
  }
}

/** Resolves user/UI sink input (`''`, `'default'`, `'silent'`, or hardware deviceId) for `setSinkId()`. */
export function resolveAudioSinkArgument(rawSinkId: unknown):
  | {
      readonly ok: true;
      readonly arg: AudioSinkOptionArg;
      readonly normalizedId: string;
      readonly muted: boolean;
    }
  | {
      readonly ok: false;
      readonly message: string;
    } {
  if (typeof rawSinkId !== 'string') {
    return { ok: false, message: 'Audio sinkId must be a string.' };
  }
  for (let i = 0; i < rawSinkId.length; i++) {
    const code = rawSinkId.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return { ok: false, message: 'Audio sinkId contains disallowed control characters.' };
    }
  }
  const trimmed = rawSinkId.trim();
  if (trimmed.length > MAX_AUDIO_SINK_ID_CHARS) {
    return { ok: false, message: `Audio sinkId exceeds ${MAX_AUDIO_SINK_ID_CHARS} characters.` };
  }
  if (trimmed === '' || trimmed === 'default') {
    return { ok: true, arg: '', normalizedId: 'default', muted: false };
  }
  if (trimmed === SILENT_AUDIO_SINK_ID) {
    return { ok: true, arg: { type: 'none' }, normalizedId: SILENT_AUDIO_SINK_ID, muted: true };
  }
  return { ok: true, arg: trimmed, normalizedId: trimmed, muted: false };
}

/**
 * Switches the target `AudioContext` output device via `setSinkId()`, guarding unsupported runtimes,
 * closed contexts, invalid IDs, and rejected promises cleanly.
 */
export async function setAudioContextSinkId(
  ctx: AudioOutputContextLike | null | undefined,
  sinkId: string,
): Promise<SetAudioSinkOutcome> {
  if (!ctx || typeof ctx.setSinkId !== 'function') {
    return {
      ok: false,
      reason: 'unsupported',
      message: 'AudioContext.setSinkId() is unavailable on this browser.',
    };
  }
  if (ctx.state === 'closed') {
    return {
      ok: false,
      reason: 'closed',
      message: 'Cannot change output sink on a closed AudioContext.',
    };
  }
  const resolved = resolveAudioSinkArgument(sinkId);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: 'invalid-sink',
      message: resolved.message,
    };
  }
  try {
    await ctx.setSinkId(resolved.arg);
    obs.event('audio.output_sink.changed', {
      muted: resolved.muted,
      isDefault: resolved.normalizedId === 'default',
    });
    return { ok: true, sinkId: resolved.normalizedId, muted: resolved.muted };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    obs.error(err, { source: 'audio.output-device.setSinkId' });
    return {
      ok: false,
      reason: 'error',
      message: msg || 'Failed to switch AudioContext output device.',
    };
  }
}

/**
 * Subscribes to `mediaDevices` `'devicechange'` and `AudioContext` `'sinkchange'` events with an
 * idempotent `dispose()` cleanup handle.
 */
export function watchAudioOutputChanges(
  onChange: () => void,
  opts: {
    readonly ctx?: AudioOutputContextLike | null;
    readonly nav?: AudioOutputNavigatorLike | null;
  } = {},
): () => void {
  const nav =
    opts.nav ?? (globalThis as { readonly navigator?: AudioOutputNavigatorLike }).navigator ?? null;
  const md = nav?.mediaDevices ?? null;
  const ctx = opts.ctx ?? null;
  let disposed = false;
  const listener: EventListener = () => {
    if (!disposed) onChange();
  };
  try {
    md?.addEventListener?.('devicechange', listener);
  } catch {
    // Ignore non-EventTarget mediaDevices stubs.
  }
  try {
    ctx?.addEventListener?.('sinkchange', listener);
  } catch {
    // Ignore non-EventTarget context stubs.
  }
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      md?.removeEventListener?.('devicechange', listener);
    } catch {
      // Ignore detach errors.
    }
    try {
      ctx?.removeEventListener?.('sinkchange', listener);
    } catch {
      // Ignore detach errors.
    }
  };
}
