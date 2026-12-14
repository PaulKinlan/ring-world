// Pure local drawer history hiding & pre-sync undo button state helpers (#6205).
// Strictly separates local UI feed hiding from authoritative world/server state so
// the player's world overlay never diverges from synced server history.
import {
  classifySharedEditAuthor,
  classifySharedEditCategory,
  type SharedEditOverlayEntry,
} from './types.ts';

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

/** Ref-counted style injector for the Shared Edits HUD stylesheet. */
export function acquireHudStyle(doc: Document, styleAttr: string, css: string): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseHudStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(styleAttr, '1');
  style.textContent = css;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseHudStyle(doc);
}

function releaseHudStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already-detached style nodes.
    }
  }
}

/** Builds one activity feed row node cleanly using DOM APIs (`textContent` only, zero `innerHTML`). */
export function buildDrawerFeedRow(doc: Document, op: SharedEditOverlayEntry): HTMLDivElement {
  const attr = classifySharedEditAuthor(op.authorId, op.authorKind);
  const cat = classifySharedEditCategory(op);
  const row = doc.createElement('div');
  row.className = 'aw-se-feed-item';
  row.setAttribute('data-author-kind', attr.kind);
  row.setAttribute('data-edit-category', cat);

  const badge = doc.createElement('span');
  badge.className =
    attr.kind === 'agent'
      ? 'aw-se-author-badge aw-se-author-badge--agent'
      : 'aw-se-author-badge aw-se-author-badge--human';
  badge.textContent = attr.badgeLabel;

  const text = doc.createElement('span');
  text.className = 'aw-se-feed-text';
  text.textContent = `${op.kind}:${op.action} · ${op.entityId} · ${attr.displayAuthor}`;

  row.appendChild(badge);
  row.appendChild(text);
  return row;
}

export interface LocalHistoryHider {
  hideEntries(entries: readonly SharedEditOverlayEntry[]): number;
  unhideAll(): number;
  filterFeed(entries: readonly SharedEditOverlayEntry[]): SharedEditOverlayEntry[];
  hiddenActiveCount(entries: readonly SharedEditOverlayEntry[]): number;
  reset(): void;
}

function opHistoryKey(op: SharedEditOverlayEntry): string {
  return op.clientOpId || `${op.kind}:${op.action}:${op.entityId}:${op.createdAt}`;
}

/** Tracks locally hidden confirmed drawer feed rows without mutating world overlay ops. */
export function createLocalHistoryHider(): LocalHistoryHider {
  const hiddenKeys = new Set<string>();

  return {
    hideEntries(entries: readonly SharedEditOverlayEntry[]): number {
      let added = 0;
      for (const op of entries) {
        if (op.state !== 'confirmed') continue;
        const key = opHistoryKey(op);
        if (!hiddenKeys.has(key)) {
          hiddenKeys.add(key);
          added += 1;
        }
      }
      return added;
    },
    unhideAll(): number {
      const count = hiddenKeys.size;
      hiddenKeys.clear();
      return count;
    },
    filterFeed(entries: readonly SharedEditOverlayEntry[]): SharedEditOverlayEntry[] {
      if (hiddenKeys.size === 0) return [...entries];
      return entries.filter((op) => op.state !== 'confirmed' || !hiddenKeys.has(opHistoryKey(op)));
    },
    hiddenActiveCount(entries: readonly SharedEditOverlayEntry[]): number {
      if (hiddenKeys.size === 0) return 0;
      let count = 0;
      for (const op of entries) {
        if (op.state === 'confirmed' && hiddenKeys.has(opHistoryKey(op))) count += 1;
      }
      return count;
    },
    reset(): void {
      hiddenKeys.clear();
    },
  };
}

export interface DrawerHistoryUiParams {
  readonly sharedMode: boolean;
  readonly ownPendingCount: number;
  readonly ownConfirmedCount: number;
  readonly visibleConfirmedCount: number;
  readonly hiddenCount: number;
}

export interface DrawerHistoryUiState {
  readonly undoLabel: string;
  readonly undoDisabled: boolean;
  readonly undoTitle: string;
  readonly secondaryLabel: string;
  readonly secondaryDisabled: boolean;
  readonly secondaryTitle: string;
}

/** Safely dispatches a document CustomEvent while isolating synthetic test document errors. */
export function dispatchSharedEditsDocEvent(
  doc: Document | null,
  type: string,
  detail: unknown,
): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(Ev ? new Ev(type, { detail }) : ({ type, detail } as unknown as Event));
  } catch {
    // Isolate synthetic document dispatch errors.
  }
}

/** Clears all child nodes from a drawer container without using `innerHTML`. */
export function clearDrawerChildren(node: HTMLDivElement): void {
  if (typeof node.replaceChildren === 'function') {
    node.replaceChildren();
    return;
  }
  const raw = node as unknown as {
    firstChild?: Node | null;
    removeChild?: (c: Node) => void;
    children?: unknown[];
  };
  if (typeof raw.removeChild === 'function') {
    while (raw.firstChild) raw.removeChild(raw.firstChild);
  } else if (Array.isArray(raw.children)) {
    raw.children.length = 0;
  }
}

/** Resolves drawer button labels & disabled states distinguishing /w/ shared truth from /r/ local mode. */
export function resolveDrawerHistoryUiState(params: DrawerHistoryUiParams): DrawerHistoryUiState {
  if (!params.sharedMode) {
    const hasAnyLocal = params.ownPendingCount + params.ownConfirmedCount > 0;
    return {
      undoLabel: 'Undo Last',
      undoDisabled: !hasAnyLocal,
      undoTitle: 'Undo your most recent local edit on this solo ring',
      secondaryLabel: 'Clear Local Edits',
      secondaryDisabled: !hasAnyLocal,
      secondaryTitle: 'Remove all local edits by you on this solo ring (zero network)',
    };
  }

  const undoLabel =
    params.ownPendingCount > 0 ? `Cancel Pending (${params.ownPendingCount})` : 'Cancel Pending';
  const undoDisabled = params.ownPendingCount === 0;
  const undoTitle =
    params.ownPendingCount > 0
      ? 'Cancel your newest pending edit before it syncs to the server'
      : 'Only unsynced pending edits can be cancelled; synced edits stay on server (admin rollback only)';

  if (params.hiddenCount > 0) {
    return {
      undoLabel,
      undoDisabled,
      undoTitle,
      secondaryLabel: `Show Hidden (${params.hiddenCount})`,
      secondaryDisabled: false,
      secondaryTitle:
        'Restore locally hidden history rows in this drawer (world overlay stays synced)',
    };
  }

  const secondaryLabel =
    params.visibleConfirmedCount > 0
      ? `Hide History (${params.visibleConfirmedCount})`
      : 'Hide History';
  return {
    undoLabel,
    undoDisabled,
    undoTitle,
    secondaryLabel,
    secondaryDisabled: params.visibleConfirmedCount === 0,
    secondaryTitle:
      'Hide synced history from this local drawer list only (world overlay & server edits stay active; rollback is admin-only)',
  };
}
