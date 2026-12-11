// Accessible DOM renderer for `?flags=ring-repairs` (`web-ring-repairs`, #4938):
// - Integrates a "Faults" tab/page directly inside `@arcward/ui`'s `.aw-p-atlas .aw-atlas-sheet`
//   when mounted (and omits/removes it completely on pristine rings).
// - Provides a compact site work prompt, completion banner + "Look at arch" control, and a
//   standalone Faults drawer fallback when `.aw-p-atlas` is not active.
// Zero innerHTML, zero !important, zero .aw-ui[hidden], canonical HUD z-index ladder.
import type { RingFaultId } from '@arcward/core';
import type { FaultRowView, RingRepairsSnapshotView, SiteWorkPromptView } from './model.ts';

export const RING_REPAIRS_STYLE_ID = 'aw-ring-repairs-style';

const CSS = `
.aw-ring-repairs{pointer-events:auto;box-sizing:border-box;max-width:320px;padding:8px 11px;
  font:13px/1.4 system-ui,sans-serif;color:#eef3ff;background:rgb(14 18 28 / .9);
  border:1px solid rgb(156 196 255 / .34);border-radius:10px}
.aw-ring-repairs.aw-ring-repairs-floating{position:fixed;top:12px;right:12px;z-index:var(--aw-z-hud-pill, 15)}
.aw-ring-repairs summary{cursor:pointer;min-height:32px;display:flex;align-items:center;font-weight:600}
.aw-ring-repairs h3,.aw-atlas-faults-page h3{margin:8px 0 4px;font:600 12px/1.4 system-ui,sans-serif;
  letter-spacing:.02em;color:#bfd9ff}
.aw-ring-repairs button,.aw-atlas-faults-tabs button,.aw-atlas-faults-page button{
  min-height:32px;padding:4px 10px;font:inherit;color:inherit;cursor:pointer;
  background:rgb(42 74 128 / .62);border:1px solid rgb(166 204 255 / .46);border-radius:7px}
.aw-ring-repairs button:hover,.aw-atlas-faults-tabs button:hover,.aw-atlas-faults-page button:hover{
  background:rgb(62 102 170 / .78)}
.aw-ring-repairs button:focus-visible,.aw-ring-repairs summary:focus-visible,
.aw-atlas-faults-tabs button:focus-visible,.aw-atlas-faults-page button:focus-visible{
  outline:2px solid #d4e8ff;outline-offset:2px}
.aw-ring-repairs [role=status],.aw-atlas-faults-page [role=status]{margin:6px 0 0;min-height:1.3em;color:#d6f5c9}
.aw-ring-repairs ul,.aw-atlas-faults-page ul{list-style:none;margin:6px 0 2px;padding:0;display:grid;gap:8px}
.aw-ring-repairs li,.aw-atlas-faults-page li{display:grid;gap:3px;padding:6px 8px;
  background:rgb(255 255 255 / .04);border:1px solid rgb(255 255 255 / .09);border-radius:8px}
.aw-repair-row{display:flex;gap:8px;align-items:center;justify-content:space-between}
.aw-repair-meta{font-size:12px;opacity:.88}
.aw-repair-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}
.aw-repair-bar{height:5px;border-radius:99px;background:rgb(255 255 255 / .12);overflow:hidden}
.aw-repair-bar-fill{height:100%;background:#84d8ff;border-radius:99px}
.aw-repair-bar-fill[data-complete="true"]{background:#96f2a6}
.aw-atlas-faults-tabs{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}
.aw-atlas-faults-tabs button[aria-selected="true"]{background:rgb(72 118 196 / .85);border-color:#d4e8ff}
.aw-atlas-faults-page{display:grid;gap:8px}
.aw-ring-repairs [hidden],.aw-atlas-faults-page [hidden],.aw-atlas-faults-tabs [hidden]{display:none}
html.aw-clean .aw-ring-repairs,body.aw-clean .aw-ring-repairs,body:has(.aw-ui.aw-clean) .aw-ring-repairs,
html.aw-clean .aw-atlas-faults-tabs,body.aw-clean .aw-atlas-faults-tabs,body:has(.aw-ui.aw-clean) .aw-atlas-faults-tabs,
html.aw-clean .aw-atlas-faults-page,body.aw-clean .aw-atlas-faults-page,body:has(.aw-ui.aw-clean) .aw-atlas-faults-page{display:none}
@media (forced-colors: active){
  .aw-ring-repairs button:focus-visible,.aw-ring-repairs summary:focus-visible,
  .aw-atlas-faults-tabs button:focus-visible,.aw-atlas-faults-page button:focus-visible{
    outline:2px solid Highlight;outline-offset:2px}
}
`;

export interface RingRepairsUiHandlers {
  onWorkStep(faultId: RingFaultId): void;
  onWaypoint(faultId: RingFaultId): void;
  onLookArch(faultId: RingFaultId): void;
}

export interface RingRepairsUi {
  update(snapshot: RingRepairsSnapshotView): void;
  say(message: string): void;
  showCompletion(faultId: RingFaultId, title: string): void;
  syncAtlasMount(): void;
  destroy(): void;
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildFaultListNode(
  doc: Document,
  rows: readonly FaultRowView[],
  handlers: RingRepairsUiHandlers,
): HTMLElement {
  const ul = createEl(doc, 'ul');
  for (const row of rows) {
    const li = createEl(doc, 'li');
    li.dataset.faultId = row.fault.id;

    const head = createEl(doc, 'div', 'aw-repair-row');
    const title = createEl(doc, 'strong', undefined, row.title);
    const badge = createEl(
      doc,
      'span',
      'aw-repair-meta',
      row.completed ? `${row.scaleLabel} · Repaired` : `${row.scaleLabel} · ${row.percent}%`,
    );
    head.append(title, badge);

    const meta = createEl(
      doc,
      'div',
      'aw-repair-meta',
      `${row.kindLabel} · ${row.distanceLabel} · ${Math.round(row.workDone)}/${Math.round(row.workNeeded)} work`,
    );
    const access = createEl(doc, 'div', 'aw-repair-meta', row.accessNote);

    const bar = createEl(doc, 'div', 'aw-repair-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', `${row.title} repair progress`);
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(Math.round(row.workNeeded)));
    bar.setAttribute('aria-valuenow', String(Math.round(row.workDone)));
    const fill = createEl(doc, 'div', 'aw-repair-bar-fill');
    fill.style.width = `${Math.max(0, Math.min(100, row.percent))}%`;
    fill.dataset.complete = String(row.completed);
    bar.append(fill);

    const actions = createEl(doc, 'div', 'aw-repair-actions');
    const wpBtn = createEl(doc, 'button', undefined, 'Waypoint');
    wpBtn.type = 'button';
    wpBtn.dataset.action = 'waypoint';
    wpBtn.dataset.faultId = row.fault.id;
    wpBtn.setAttribute('aria-label', `Set waypoint for ${row.title}`);
    wpBtn.addEventListener('click', () => handlers.onWaypoint(row.fault.id));
    actions.append(wpBtn);

    if (row.completed) {
      const lookBtn = createEl(doc, 'button', undefined, 'Look at arch');
      lookBtn.type = 'button';
      lookBtn.dataset.action = 'look-arch';
      lookBtn.dataset.faultId = row.fault.id;
      lookBtn.addEventListener('click', () => handlers.onLookArch(row.fault.id));
      actions.append(lookBtn);
    } else if (row.insideSite) {
      const stepBtn = createEl(
        doc,
        'button',
        undefined,
        row.cooldownLeftS > 0
          ? `${row.stepLabel ?? 'Work'} (${Math.max(1, Math.ceil(row.cooldownLeftS))}s)`
          : (row.stepLabel ?? 'Do repair step'),
      );
      stepBtn.type = 'button';
      stepBtn.dataset.action = 'work-list';
      stepBtn.dataset.faultId = row.fault.id;
      stepBtn.addEventListener('click', () => handlers.onWorkStep(row.fault.id));
      actions.append(stepBtn);
    }

    li.append(head, meta, access, bar, actions);
    ul.append(li);
  }
  return ul;
}

function updateSitePromptNode(
  section: HTMLElement,
  titleEl: HTMLElement,
  detailEl: HTMLElement,
  workBtn: HTMLButtonElement,
  prompt: SiteWorkPromptView | null,
): void {
  if (!prompt) {
    section.hidden = true;
    workBtn.hidden = true;
    delete workBtn.dataset.faultId;
    return;
  }
  section.hidden = false;
  titleEl.textContent = `${prompt.title} (${prompt.scaleLabel})`;
  detailEl.textContent =
    prompt.cooldownLeftS > 0
      ? `${Math.round(prompt.workDone)}/${Math.round(prompt.workNeeded)} work (${prompt.percent}%) · next step ready in ${Math.max(1, Math.ceil(prompt.cooldownLeftS))} s`
      : `${Math.round(prompt.workDone)}/${Math.round(prompt.workNeeded)} work (${prompt.percent}%) · +${Math.round(prompt.workPerStep)} per step`;
  workBtn.hidden = false;
  workBtn.dataset.faultId = prompt.faultId;
  workBtn.textContent =
    prompt.cooldownLeftS > 0
      ? `${prompt.actionLabel} (${Math.max(1, Math.ceil(prompt.cooldownLeftS))}s)`
      : prompt.actionLabel;
}

export function mountRingRepairsUi(doc: Document, handlers: RingRepairsUiHandlers): RingRepairsUi {
  if (!doc.getElementById(RING_REPAIRS_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = RING_REPAIRS_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }

  let destroyed = false;
  let lastSnap: RingRepairsSnapshotView | null = null;
  let lastStatus = '';
  let completionTarget: { readonly faultId: RingFaultId; readonly title: string } | null = null;

  // Floating/corner HUD container (only attached when snapshot.hasFaults is true).
  const root = createEl(doc, 'section', 'aw-ring-repairs');
  root.setAttribute('aria-label', 'Ring faults and site repairs');

  const promptSection = createEl(doc, 'div');
  promptSection.dataset.role = 'site-prompt';
  promptSection.hidden = true;
  const promptTitle = createEl(doc, 'h3');
  const promptDetail = createEl(doc, 'p', 'aw-repair-meta');
  const promptWorkBtn = createEl(doc, 'button');
  promptWorkBtn.type = 'button';
  promptWorkBtn.dataset.action = 'work';
  promptWorkBtn.hidden = true;
  promptWorkBtn.addEventListener('click', () => {
    const id = promptWorkBtn.dataset.faultId;
    if (id) handlers.onWorkStep(id);
  });
  promptSection.append(promptTitle, promptDetail, promptWorkBtn);

  const completionSection = createEl(doc, 'div');
  completionSection.dataset.role = 'completion-banner';
  completionSection.hidden = true;
  const completionText = createEl(doc, 'p', 'aw-repair-meta');
  const completionActions = createEl(doc, 'div', 'aw-repair-actions');
  const lookArchBtn = createEl(doc, 'button', undefined, 'Look at arch');
  lookArchBtn.type = 'button';
  lookArchBtn.dataset.action = 'look-arch';
  lookArchBtn.addEventListener('click', () => {
    if (completionTarget) handlers.onLookArch(completionTarget.faultId);
  });
  const dismissBtn = createEl(doc, 'button', undefined, 'Dismiss');
  dismissBtn.type = 'button';
  dismissBtn.addEventListener('click', () => {
    completionTarget = null;
    completionSection.hidden = true;
    syncVisibility();
  });
  completionActions.append(lookArchBtn, dismissBtn);
  completionSection.append(completionText, completionActions);

  const drawer = createEl(doc, 'details');
  drawer.dataset.role = 'faults-drawer';
  const drawerSummary = createEl(doc, 'summary', undefined, 'Faults');
  const drawerSummaryText = createEl(doc, 'p', 'aw-repair-meta');
  const drawerListHost = createEl(doc, 'div');
  drawer.append(drawerSummary, drawerSummaryText, drawerListHost);

  const statusLine = createEl(doc, 'p');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.append(promptSection, completionSection, drawer, statusLine);

  // Atlas Faults tab integration state.
  let atlasSheet: HTMLElement | null = null;
  let activeAtlasTab: 'discoveries' | 'faults' = 'discoveries';
  let atlasTabsEl: HTMLElement | null = null;
  let atlasDiscBtn: HTMLButtonElement | null = null;
  let atlasFaultsBtn: HTMLButtonElement | null = null;
  let atlasFaultsPage: HTMLElement | null = null;
  let atlasSummaryText: HTMLElement | null = null;
  let atlasListHost: HTMLElement | null = null;
  let atlasStatus: HTMLElement | null = null;
  const hiddenByFaults = new Set<HTMLElement>();

  function restoreDiscoveriesChildren(sheet: HTMLElement): void {
    for (const child of hiddenByFaults) {
      if (child.parentElement === sheet) {
        child.hidden = false;
      }
    }
    hiddenByFaults.clear();
  }

  function applyAtlasTabSelection(): void {
    if (!atlasSheet || !atlasTabsEl || !atlasFaultsPage || !atlasDiscBtn || !atlasFaultsBtn) return;
    const showFaults = activeAtlasTab === 'faults';
    atlasDiscBtn.setAttribute('aria-selected', String(!showFaults));
    atlasDiscBtn.tabIndex = showFaults ? -1 : 0;
    atlasFaultsBtn.setAttribute('aria-selected', String(showFaults));
    atlasFaultsBtn.tabIndex = showFaults ? 0 : -1;
    atlasFaultsPage.hidden = !showFaults;

    if (showFaults) {
      for (const child of Array.from(atlasSheet.children)) {
        if (child === atlasTabsEl || child === atlasFaultsPage || !(child instanceof HTMLElement)) {
          continue;
        }
        if (!child.hidden) {
          child.hidden = true;
          hiddenByFaults.add(child);
        }
      }
    } else {
      restoreDiscoveriesChildren(atlasSheet);
    }
  }

  function removeAtlasFaultsDom(): void {
    if (atlasSheet) {
      restoreDiscoveriesChildren(atlasSheet);
    }
    atlasTabsEl?.remove();
    atlasFaultsPage?.remove();
    atlasSheet = null;
    atlasTabsEl = null;
    atlasDiscBtn = null;
    atlasFaultsBtn = null;
    atlasFaultsPage = null;
    atlasSummaryText = null;
    atlasListHost = null;
    atlasStatus = null;
    activeAtlasTab = 'discoveries';
  }

  function ensureAtlasFaultsDom(): HTMLElement | null {
    const sheet = doc.querySelector<HTMLElement>('[data-panel="atlas"] .aw-atlas-sheet');
    if (!sheet) {
      if (atlasSheet) removeAtlasFaultsDom();
      return null;
    }
    if (atlasSheet === sheet && atlasFaultsPage && atlasTabsEl) {
      return sheet;
    }
    removeAtlasFaultsDom();

    const pageId = 'aw-atlas-faults-tabpanel';
    const discBtn = createEl(doc, 'button', undefined, 'Discoveries');
    discBtn.type = 'button';
    discBtn.setAttribute('role', 'tab');
    discBtn.dataset.atlasTab = 'discoveries';
    discBtn.setAttribute('aria-selected', 'true');

    const faultsBtn = createEl(doc, 'button', undefined, 'Faults');
    faultsBtn.type = 'button';
    faultsBtn.setAttribute('role', 'tab');
    faultsBtn.dataset.atlasTab = 'faults';
    faultsBtn.setAttribute('aria-selected', 'false');
    faultsBtn.setAttribute('aria-controls', pageId);

    const tabs = createEl(doc, 'div', 'aw-atlas-faults-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Atlas pages');
    tabs.dataset.ringRepairsTabs = 'true';
    tabs.append(discBtn, faultsBtn);

    const page = createEl(doc, 'section', 'aw-atlas-faults-page');
    page.id = pageId;
    page.setAttribute('role', 'tabpanel');
    page.setAttribute('aria-label', 'Ring faults');
    page.dataset.ringRepairsFaults = 'true';
    page.hidden = true;

    const summary = createEl(doc, 'p', 'aw-repair-meta');
    const listHost = createEl(doc, 'div');
    const status = createEl(doc, 'p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = lastStatus;
    page.append(summary, listHost, status);

    const selectTab = (tab: 'discoveries' | 'faults') => {
      activeAtlasTab = tab;
      applyAtlasTabSelection();
    };
    discBtn.addEventListener('click', () => selectTab('discoveries'));
    faultsBtn.addEventListener('click', () => selectTab('faults'));
    tabs.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const next = activeAtlasTab === 'discoveries' ? 'faults' : 'discoveries';
        selectTab(next);
        (next === 'faults' ? faultsBtn : discBtn).focus();
      }
    });

    sheet.prepend(page);
    sheet.prepend(tabs);
    atlasSheet = sheet;
    atlasTabsEl = tabs;
    atlasDiscBtn = discBtn;
    atlasFaultsBtn = faultsBtn;
    atlasFaultsPage = page;
    atlasSummaryText = summary;
    atlasListHost = listHost;
    atlasStatus = status;
    applyAtlasTabSelection();
    return sheet;
  }

  function attachCornerRootIfNeeded(): void {
    const area = doc.querySelector<HTMLElement>('.aw-area.aw-top-right');
    if (area) {
      root.classList.remove('aw-ring-repairs-floating');
      if (root.parentElement !== area) area.append(root);
    } else {
      root.classList.add('aw-ring-repairs-floating');
      if (root.parentElement !== doc.body) doc.body.append(root);
    }
  }

  function syncVisibility(): void {
    if (destroyed) return;
    if (!lastSnap?.hasFaults) {
      removeAtlasFaultsDom();
      root.remove();
      return;
    }

    const sheet = ensureAtlasFaultsDom();
    const hasPrompt = lastSnap.sitePrompt !== null;
    const hasBanner = completionTarget !== null;
    if (sheet) {
      // Atlas handles Faults list; corner card only shows when at a site prompt, banner, or status.
      drawer.hidden = true;
      if (hasPrompt || hasBanner || lastStatus.length > 0) {
        attachCornerRootIfNeeded();
      } else {
        root.remove();
      }
    } else {
      drawer.hidden = false;
      attachCornerRootIfNeeded();
    }
  }

  function renderSnapshot(snap: RingRepairsSnapshotView): void {
    lastSnap = snap;
    if (!snap.hasFaults) {
      completionTarget = null;
      completionSection.hidden = true;
      updateSitePromptNode(promptSection, promptTitle, promptDetail, promptWorkBtn, null);
      syncVisibility();
      return;
    }

    syncVisibility();

    updateSitePromptNode(promptSection, promptTitle, promptDetail, promptWorkBtn, snap.sitePrompt);

    const summaryStr = `${snap.repairedCount} of ${snap.totalCount} faults repaired (${Math.round(snap.totalWorkDone)}/${Math.round(snap.totalWorkNeeded)} work).`;
    drawerSummary.textContent = `Faults (${snap.repairedCount}/${snap.totalCount})`;
    drawerSummaryText.textContent = summaryStr;
    drawerListHost.replaceChildren(buildFaultListNode(doc, snap.rows, handlers));

    if (atlasFaultsBtn && atlasSummaryText && atlasListHost) {
      atlasFaultsBtn.textContent = `Faults (${snap.repairedCount}/${snap.totalCount})`;
      atlasSummaryText.textContent = summaryStr;
      atlasListHost.replaceChildren(buildFaultListNode(doc, snap.rows, handlers));
      applyAtlasTabSelection();
    }
  }

  const observer =
    typeof MutationObserver !== 'undefined' && doc.body
      ? new MutationObserver(() => {
          if (destroyed || !lastSnap) return;
          if (lastSnap.hasFaults) {
            const hadSheet = atlasSheet !== null;
            const sheetNow = doc.querySelector<HTMLElement>('[data-panel="atlas"] .aw-atlas-sheet');
            if ((sheetNow && sheetNow !== atlasSheet) || (!sheetNow && hadSheet)) {
              renderSnapshot(lastSnap);
            }
          }
        })
      : null;
  if (observer && doc.body) {
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  return {
    update(snapshot) {
      if (!destroyed) renderSnapshot(snapshot);
    },
    say(message) {
      if (destroyed) return;
      lastStatus = message;
      statusLine.textContent = message;
      if (atlasStatus) atlasStatus.textContent = message;
      if (lastSnap?.hasFaults) syncVisibility();
    },
    showCompletion(faultId, title) {
      if (destroyed) return;
      completionTarget = { faultId, title };
      completionText.textContent = `Repaired ${title} — sky arch segment illuminated overhead.`;
      completionSection.hidden = false;
      syncVisibility();
    },
    syncAtlasMount() {
      if (!destroyed && lastSnap) renderSnapshot(lastSnap);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      removeAtlasFaultsDom();
      root.remove();
      doc.getElementById(RING_REPAIRS_STYLE_ID)?.remove();
    },
  };
}
