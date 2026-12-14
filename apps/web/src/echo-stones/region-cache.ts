import type { EchoCadence, EchoTimbre } from '@arcward/audio';
import type { RingPos } from '@arcward/core';

export type EchoStoneAuthorKind = 'human' | 'agent';
export type UnitNormal3 = readonly [number, number, number];

export interface RemoteEchoStoneRecord {
  readonly seq: number;
  readonly ringKey: string;
  readonly objectId: string;
  readonly rs: number;
  readonly ru: number;
  readonly authorId: string;
  readonly authorKind: EchoStoneAuthorKind;
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly pos: RingPos;
  readonly normal: UnitNormal3;
  readonly audioKey: string | null;
  readonly transcript: string;
  readonly createdSimS: number;
  readonly createdAt: number;
}

export interface ParsedRegionEchoStonesPage {
  readonly ringKey: string;
  readonly rs: number;
  readonly ru: number;
  readonly since: number;
  readonly nextSeq: number;
  readonly stones: readonly RemoteEchoStoneRecord[];
  readonly removedIds: readonly string[];
  readonly nextRemovedSeq: number;
}

export const ECHO_STONE_MAX_CACHED_STONES = 512;

/** Ring-local records and independent per-region creation and removal cursors. */
export class EchoRegionCache {
  readonly stones = new Map<string, RemoteEchoStoneRecord>();
  readonly cursors = new Map<string, number>();
  readonly removalCursors = new Map<string, number>();
  // Protect optimistic placements and late POST replies as well as the remote cache.
  readonly recentlyRemoved = new Set<string>();

  clear(): void {
    this.stones.clear();
    this.cursors.clear();
    this.removalCursors.clear();
    this.recentlyRemoved.clear();
  }

  put(rec: RemoteEchoStoneRecord): boolean {
    if (this.recentlyRemoved.has(rec.objectId)) return false;
    const existing = this.stones.get(rec.objectId);
    if (existing && existing.seq >= rec.seq) return false;
    if (!existing && this.stones.size >= ECHO_STONE_MAX_CACHED_STONES) {
      const oldestKey = this.stones.keys().next().value;
      if (oldestKey !== undefined) this.stones.delete(oldestKey);
    }
    this.stones.set(rec.objectId, rec);
    return true;
  }

  apply(
    key: string,
    page: ParsedRegionEchoStonesPage,
    visible: (rec: RemoteEchoStoneRecord) => boolean,
  ) {
    const nextCursor = Math.max(this.cursors.get(key) ?? 0, page.nextSeq);
    this.cursors.set(key, nextCursor);
    this.removalCursors.set(key, Math.max(this.removalCursors.get(key) ?? 0, page.nextRemovedSeq));
    for (const id of page.removedIds) {
      this.stones.delete(id);
      this.recentlyRemoved.add(id);
      if (this.recentlyRemoved.size > ECHO_STONE_MAX_CACHED_STONES) {
        const oldest = this.recentlyRemoved.values().next().value;
        if (oldest !== undefined) this.recentlyRemoved.delete(oldest);
      }
    }
    let addedVisible = 0;
    for (const rec of page.stones) {
      if (this.put(rec) && visible(rec)) addedVisible++;
    }
    return { nextCursor, addedVisible };
  }
}
