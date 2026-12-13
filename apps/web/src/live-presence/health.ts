// Pure connection-health display formatting for `?flags=live-presence`.
// Maps `@arcward/transport` `LinkQualitySnapshot` + `ReconnectBackoff` countdown state
// into compact, WCAG 2.2 AA `aria-live="polite"` readouts inside the existing presence pill.
import type { LinkHealthState, LinkQualitySnapshot } from '@arcward/transport';

export type LivePresenceHealthTone = LinkHealthState | 'reconnecting' | 'connecting';

export interface LivePresenceHealthDisplay {
  /** Compact inline readout (`Excellent · 24 ms`, `Good · 68 ms`, `Degraded`, `Reconnecting in 2.4 s…`). */
  readonly text: string;
  /** Semantic tone attribute for WCAG AA styling (`data-health`). */
  readonly tone: LivePresenceHealthTone;
  /** Detailed tooltip summary (RTT, jitter, packet loss, or retry attempt). */
  readonly title: string;
}

export interface LivePresenceHealthInput {
  readonly sharedMode: boolean;
  readonly presenceConnected: boolean;
  readonly connectedShards: number;
  readonly linkQuality: LinkQualitySnapshot;
  readonly reconnecting: boolean;
  readonly reconnectInMs: number | null;
  readonly reconnectAttempt: number;
  readonly unavailable?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function finiteNonNeg(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizeLinkState(raw: unknown): LinkHealthState {
  if (raw === 'offline' || raw === 'degraded' || raw === 'excellent' || raw === 'good') {
    return raw;
  }
  return 'offline';
}

function formatDetailsTitle(q: Record<string, unknown>, state: LinkHealthState): string {
  const parts: string[] = [];
  const sampleCount = finiteNonNeg(own(q, 'sampleCount')) ?? 0;
  const rttMs = finiteNonNeg(own(q, 'rttMs'));
  const jitterMs = finiteNonNeg(own(q, 'jitterMs'));
  const lossPct = finiteNonNeg(own(q, 'packetLossPct'));
  const timeouts = finiteNonNeg(own(q, 'consecutiveTimeouts')) ?? 0;
  if (sampleCount > 0 && rttMs !== null) {
    parts.push(`RTT ${Math.round(rttMs)} ms`);
    if (jitterMs !== null) parts.push(`jitter ${Math.round(jitterMs)} ms`);
  }
  if (lossPct !== null && lossPct > 0) {
    parts.push(`loss ${lossPct.toFixed(1)}%`);
  }
  if (timeouts > 0) {
    parts.push(`${Math.round(timeouts)} missed`);
  }
  return parts.length > 0 ? `Link ${state} (${parts.join(' · ')})` : `Link ${state}`;
}

/**
 * Formats live multiplayer connection health for the existing `.aw-live-presence` pill.
 * Returns empty `text` in solo `/r/` mode so the solo offline badge stays concise.
 */
export function formatLivePresenceHealth(
  input: Readonly<LivePresenceHealthInput>,
): LivePresenceHealthDisplay {
  const safeInput = isPlainObject(input) ? input : null;
  if (!safeInput || own(safeInput, 'sharedMode') !== true) {
    return {
      text: '',
      tone: 'offline',
      title: 'Solo /r/ mode — offline',
    };
  }

  if (own(safeInput, 'unavailable') === true) {
    return {
      text: 'Live presence unavailable — exploring solo',
      tone: 'offline',
      title: 'Live presence unavailable — exploring solo',
    };
  }

  const reconnecting = own(safeInput, 'reconnecting') === true;
  const rawReconnectInMs = own(safeInput, 'reconnectInMs');
  if (reconnecting && typeof rawReconnectInMs === 'number' && Number.isFinite(rawReconnectInMs)) {
    const secs = (Math.max(0, rawReconnectInMs) / 1000).toFixed(1);
    const rawAttempt = own(safeInput, 'reconnectAttempt');
    const attempt =
      typeof rawAttempt === 'number' && Number.isFinite(rawAttempt)
        ? Math.max(1, Math.floor(rawAttempt))
        : 1;
    return {
      text: `Reconnecting in ${secs} s…`,
      tone: 'reconnecting',
      title: `Reconnecting (attempt ${attempt})`,
    };
  }

  const rawQ = own(safeInput, 'linkQuality');
  const q = isPlainObject(rawQ) ? rawQ : null;
  if (!q) {
    return {
      text: 'Offline',
      tone: 'offline',
      title: 'Link offline',
    };
  }
  const state = normalizeLinkState(own(q, 'state'));
  const sampleCount = finiteNonNeg(own(q, 'sampleCount')) ?? 0;
  const rttMs = finiteNonNeg(own(q, 'rttMs'));
  const timeouts = finiteNonNeg(own(q, 'consecutiveTimeouts')) ?? 0;
  const connectedShards = finiteNonNeg(own(safeInput, 'connectedShards')) ?? 0;
  const anyConnected = own(safeInput, 'presenceConnected') === true || connectedShards > 0;

  if (state === 'offline') {
    if (!anyConnected && sampleCount === 0 && timeouts === 0) {
      return {
        text: 'Connecting…',
        tone: 'connecting',
        title: 'Connecting to shared world',
      };
    }
    return {
      text: 'Offline',
      tone: 'offline',
      title: formatDetailsTitle(q, state),
    };
  }

  if (state === 'degraded') {
    const text =
      sampleCount > 0 && rttMs !== null ? `Degraded · ${Math.round(rttMs)} ms` : 'Degraded';
    return {
      text,
      tone: 'degraded',
      title: formatDetailsTitle(q, state),
    };
  }

  if (state === 'excellent') {
    const text =
      sampleCount > 0 && rttMs !== null ? `Excellent · ${Math.round(rttMs)} ms` : 'Excellent';
    return {
      text,
      tone: 'excellent',
      title: formatDetailsTitle(q, state),
    };
  }

  const text = sampleCount > 0 && rttMs !== null ? `Good · ${Math.round(rttMs)} ms` : 'Good';
  return {
    text,
    tone: 'good',
    title: formatDetailsTitle(q, state),
  };
}
