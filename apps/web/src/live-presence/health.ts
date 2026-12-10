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
}

function finiteNonNeg(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function formatDetailsTitle(q: LinkQualitySnapshot): string {
  const parts: string[] = [];
  const sampleCount = finiteNonNeg(q.sampleCount) ?? 0;
  const rttMs = finiteNonNeg(q.rttMs);
  const jitterMs = finiteNonNeg(q.jitterMs);
  const lossPct = finiteNonNeg(q.packetLossPct);
  const timeouts = finiteNonNeg(q.consecutiveTimeouts) ?? 0;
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
  return parts.length > 0 ? `Link ${q.state} (${parts.join(' · ')})` : `Link ${q.state}`;
}

/**
 * Formats live multiplayer connection health for the existing `.aw-live-presence` pill.
 * Returns empty `text` in solo `/r/` mode so the solo offline badge stays concise.
 */
export function formatLivePresenceHealth(
  input: Readonly<LivePresenceHealthInput>,
): LivePresenceHealthDisplay {
  if (!input?.sharedMode) {
    return {
      text: '',
      tone: 'offline',
      title: 'Solo /r/ mode — offline',
    };
  }

  if (input.reconnecting && input.reconnectInMs !== null && Number.isFinite(input.reconnectInMs)) {
    const secs = (Math.max(0, input.reconnectInMs) / 1000).toFixed(1);
    const attempt =
      typeof input.reconnectAttempt === 'number' && Number.isFinite(input.reconnectAttempt)
        ? Math.max(1, Math.floor(input.reconnectAttempt))
        : 1;
    return {
      text: `Reconnecting in ${secs} s…`,
      tone: 'reconnecting',
      title: `Reconnecting (attempt ${attempt})`,
    };
  }

  const q = input.linkQuality;
  if (!q) {
    return {
      text: 'Offline',
      tone: 'offline',
      title: 'Link offline',
    };
  }
  const sampleCount = finiteNonNeg(q.sampleCount) ?? 0;
  const rttMs = finiteNonNeg(q.rttMs);
  const timeouts = finiteNonNeg(q.consecutiveTimeouts) ?? 0;
  const anyConnected = input.presenceConnected || input.connectedShards > 0;

  if (q.state === 'offline') {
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
      title: formatDetailsTitle(q),
    };
  }

  if (q.state === 'degraded') {
    const text =
      sampleCount > 0 && rttMs !== null ? `Degraded · ${Math.round(rttMs)} ms` : 'Degraded';
    return {
      text,
      tone: 'degraded',
      title: formatDetailsTitle(q),
    };
  }

  if (q.state === 'excellent') {
    const text =
      sampleCount > 0 && rttMs !== null ? `Excellent · ${Math.round(rttMs)} ms` : 'Excellent';
    return {
      text,
      tone: 'excellent',
      title: formatDetailsTitle(q),
    };
  }

  const text = sampleCount > 0 && rttMs !== null ? `Good · ${Math.round(rttMs)} ms` : 'Good';
  return {
    text,
    tone: 'good',
    title: formatDetailsTitle(q),
  };
}
