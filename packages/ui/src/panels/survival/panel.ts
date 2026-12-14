// Dormant opt-in Survival Cues, Check yourself view, and Blackout overlay
// (`docs/tasks/ui-survival-cues.md`, #5963, `?flags=survival`, design 75 SM3).
// Zero DOM nodes, zero `<style>` injection, and zero per-frame work until activated.
// Zero `@arcward/sim` imports (Layer 6 UI).
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import { acquireSurvivalHeadStyle, releaseSurvivalHeadStyle, SURVIVAL_HUD_CSS } from './styles.ts';
import {
  CUE_SEVERITY_RANK,
  formatPackSummary,
  formatSurvivalAlertLabel,
  formatSurvivalCue,
  formatSurvivalStatBadge,
  normalizeSurvivalHudDetail,
  resolveNormalizedCues,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
  type SurvivalActionKind,
  type SurvivalCueEntry,
  type SurvivalCuesApi,
  type SurvivalCuesOptions,
  type SurvivalHazardFlags,
  type SurvivalHudDetail,
  type SurvivalNeedCueLevel,
  type SurvivalNeedKey,
} from './types.ts';

export { SURVIVAL_HUD_CSS };

export type SurvivalPanelHandle = SurvivalCuesApi;

interface MeterRowDom {
  readonly row: HTMLElement;
  readonly fill: HTMLElement;
  readonly pct: HTMLElement;
  readonly tier: HTMLElement;
  lastPct: number;
  lastTier: string;
  lastVisible: boolean;
}

const NEED_ORDER: readonly SurvivalNeedKey[] = ['hydration', 'nutrition', 'warmth', 'air'];

const HAZARD_LABELS: ReadonlyArray<readonly [keyof SurvivalHazardFlags, string]> = [
  ['dehydrated', 'Thirsty'],
  ['hungry', 'Hungry'],
  ['chilled', 'Chilled'],
  ['hypoxia', 'Thin Air'],
  ['overheated', 'Overheated'],
  ['fallImpact', 'Fall Shock'],
  ['incapacitated', 'Incapacitated'],
];

/**
 * Mounts the dormant Survival Cues layer, Check yourself view, and Blackout overlay inside `root`.
 * Zero DOM nodes and zero `<style>` injection until activated via `SURVIVAL_HUD_EVENT`,
 * `openCheckYourself()`, or `showBlackout()`.
 */
export function mountSurvivalCues(
  root: HTMLElement,
  opts: SurvivalCuesOptions = {},
): SurvivalCuesApi {
  const doc = root.ownerDocument ?? document;
  root.hidden = true;
  root.replaceChildren();

  let built = false;
  let headStyleOwned = false;
  let destroyed = false;
  let alwaysMeters = Boolean(opts.alwaysMeters ?? opts.defaultAlwaysMeters ?? false);
  let checkOpen = alwaysMeters;
  let manualBlackout = false;
  let blackoutWakeLabel = opts.wakeLabel?.trim() || 'Last Camp';

  const prevCues: Record<SurvivalNeedKey, SurvivalNeedCueLevel> = {
    hydration: 'none',
    nutrition: 'none',
    warmth: 'none',
    air: 'none',
  };

  let lastAlert = '';
  let lastShelter = '';
  let lastEnv = '';
  let lastPack = '';
  let lastHazardKey = '';
  let lastCueKey = '';
  let lastLive = '';
  let lastDrinkDisabled = false;
  let lastEatDisabled = false;
  let lastRestDisabled = false;
  let lastDown = false;

  let cueBarEl: HTMLElement | null = null;
  let cueTierEl: HTMLElement | null = null;
  let cueTextEl: HTMLElement | null = null;
  let cueCaptionEl: HTMLElement | null = null;
  let checkCardEl: HTMLElement | null = null;
  let alertEl: HTMLElement | null = null;
  let shelterEl: HTMLElement | null = null;
  let envEl: HTMLElement | null = null;
  let packEl: HTMLElement | null = null;
  let hazardsEl: HTMLElement | null = null;
  let drinkBtn: HTMLButtonElement | null = null;
  let eatBtn: HTMLButtonElement | null = null;
  let restBtn: HTMLButtonElement | null = null;
  let alwaysMetersBtn: HTMLButtonElement | null = null;
  let closeCheckBtn: HTMLButtonElement | null = null;
  let blackoutEl: HTMLElement | null = null;
  let blackoutNoteEl: HTMLElement | null = null;
  let respawnBtn: HTMLButtonElement | null = null;
  let liveEl: HTMLElement | null = null;

  let hydrationMeter: MeterRowDom | null = null;
  let nutritionMeter: MeterRowDom | null = null;
  let warmthMeter: MeterRowDom | null = null;
  let airMeter: MeterRowDom | null = null;
  let healthMeter: MeterRowDom | null = null;

  function emitAction(action: SurvivalActionKind): void {
    if (destroyed) return;
    opts.onAction?.(action);
    const detail: SurvivalActionDetail = { action };
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(SURVIVAL_ACTION_EVENT, { detail }));
      }
    } catch {
      // Isolate throwing host listeners so action buttons remain responsive.
    }
  }

  function createMeterRow(label: string): MeterRowDom {
    const fill = h('div', { class: 'aw-survival-fill', 'data-tier': 'OK' });
    const pct = h('span', { class: 'aw-survival-pct' }, '100%');
    const tier = h('span', { class: 'aw-survival-tier', 'data-tier': 'OK' }, 'OK');
    const row = h(
      'div',
      { class: 'aw-survival-meter-row' },
      h('span', { class: 'aw-survival-meter-label' }, label),
      h('div', { class: 'aw-survival-bar' }, fill),
      pct,
      tier,
    );
    return { row, fill, pct, tier, lastPct: -1, lastTier: '', lastVisible: true };
  }

  function updateMeter(meter: MeterRowDom | null, value: number, visible = true): void {
    if (!meter) return;
    if (meter.lastVisible !== visible) {
      meter.lastVisible = visible;
      meter.row.hidden = !visible;
    }
    if (!visible) return;
    const pctNum = Math.round(value);
    const badge = formatSurvivalStatBadge(value);
    if (meter.lastPct !== pctNum) {
      meter.lastPct = pctNum;
      meter.fill.style.width = `${pctNum}%`;
      setText(meter.pct, `${pctNum}%`);
    }
    if (meter.lastTier !== badge) {
      meter.lastTier = badge;
      setAttr(meter.fill, 'data-tier', badge);
      setAttr(meter.tier, 'data-tier', badge);
      setText(meter.tier, badge);
    }
  }

  function announce(text: string): void {
    if (!liveEl || text === lastLive) return;
    lastLive = text;
    setText(liveEl, text);
  }

  function renderActiveCue(entry: SurvivalCueEntry | null): void {
    if (!cueBarEl || !cueTierEl || !cueTextEl || !cueCaptionEl) return;
    if (!entry) {
      if (lastCueKey !== '') {
        lastCueKey = '';
        cueBarEl.hidden = true;
      }
      return;
    }
    const key = `${entry.need}:${entry.level}`;
    if (lastCueKey !== key) {
      lastCueKey = key;
      cueBarEl.hidden = false;
      setAttr(cueBarEl, 'data-cue-level', entry.level);
      setText(cueTierEl, entry.tierLabel);
      setText(cueTextEl, entry.text);
      setText(cueCaptionEl, entry.caption);
    }
  }

  function syncAlwaysMetersControl(): void {
    if (alwaysMetersBtn) {
      setAttr(alwaysMetersBtn, 'aria-pressed', alwaysMeters ? 'true' : 'false');
    }
    if (closeCheckBtn) {
      closeCheckBtn.hidden = alwaysMeters;
    }
    if (checkCardEl) {
      checkCardEl.hidden = !(alwaysMeters || checkOpen);
    }
  }

  function syncBlackoutView(show: boolean, wakeLabel: string): void {
    if (!blackoutEl || !blackoutNoteEl || !respawnBtn) return;
    blackoutEl.hidden = !show;
    respawnBtn.hidden = !show;
    if (show) {
      setText(
        blackoutNoteEl,
        `You blacked out. Wake at ${wakeLabel}; your pack remains where you fell.`,
      );
      setText(respawnBtn, `Wake at ${wakeLabel}`);
    }
  }

  function buildDom(): void {
    if (built) return;
    built = true;
    headStyleOwned = acquireSurvivalHeadStyle(doc);

    cueTierEl = h('span', { class: 'aw-survival-cue-tier' }, 'NOTICE');
    cueTextEl = h('span', { class: 'aw-survival-cue-text' }, '');
    cueCaptionEl = h('div', { class: 'aw-survival-cue-caption' }, '');
    cueBarEl = h(
      'div',
      { class: 'aw-survival-cue-bar', hidden: true },
      h('div', { class: 'aw-survival-cue-top' }, cueTierEl, cueTextEl),
      cueCaptionEl,
    );

    alertEl = h('span', { class: 'aw-survival-alert', 'data-alert': 'nominal' }, 'Nominal');
    shelterEl = h('span', { class: 'aw-survival-shelter' }, 'Open Air');
    const head = h(
      'div',
      { class: 'aw-survival-head' },
      h('span', { class: 'aw-survival-title' }, 'Check yourself'),
      h('div', { class: 'aw-survival-badges' }, shelterEl, alertEl),
    );
    envEl = h('div', { class: 'aw-survival-env' }, '18°C · Air 100%');
    packEl = h('div', { class: 'aw-survival-pack' }, 'Pack: ready for the trip');

    hydrationMeter = createMeterRow('Water');
    nutritionMeter = createMeterRow('Food');
    warmthMeter = createMeterRow('Warmth');
    airMeter = createMeterRow('Air');
    healthMeter = createMeterRow('Health');
    const meters = h(
      'div',
      { class: 'aw-survival-meters' },
      hydrationMeter.row,
      nutritionMeter.row,
      warmthMeter.row,
      airMeter.row,
      healthMeter.row,
    );

    hazardsEl = h('div', { class: 'aw-survival-hazards', hidden: true });

    drinkBtn = h(
      'button',
      { type: 'button', class: 'aw-survival-btn', 'data-action': 'drink' },
      'Drink',
    ) as HTMLButtonElement;
    drinkBtn.addEventListener('click', () => emitAction('drink'));

    eatBtn = h(
      'button',
      { type: 'button', class: 'aw-survival-btn', 'data-action': 'eat' },
      'Eat',
    ) as HTMLButtonElement;
    eatBtn.addEventListener('click', () => emitAction('eat'));

    restBtn = h(
      'button',
      { type: 'button', class: 'aw-survival-btn', 'data-action': 'rest-warm' },
      'Rest',
    ) as HTMLButtonElement;
    restBtn.addEventListener('click', () => emitAction('rest-warm'));

    alwaysMetersBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-survival-btn',
        'data-action': 'toggle-always-meters',
        'data-aw-kind': 'toggle',
        'aria-pressed': alwaysMeters ? 'true' : 'false',
      },
      'Always show meters',
    ) as HTMLButtonElement;
    alwaysMetersBtn.addEventListener('click', () => {
      setAlwaysMeters(!alwaysMeters);
      emitAction('toggle-always-meters');
    });

    closeCheckBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-survival-btn',
        'data-action': 'close-check',
        hidden: alwaysMeters,
      },
      'Close',
    ) as HTMLButtonElement;
    closeCheckBtn.addEventListener('click', () => {
      openCheckYourself(false);
    });

    const actionsRow = h(
      'div',
      { class: 'aw-survival-actions' },
      drinkBtn,
      eatBtn,
      restBtn,
      alwaysMetersBtn,
      closeCheckBtn,
    );

    checkCardEl = h(
      'div',
      { class: 'aw-survival-check-card', hidden: !(alwaysMeters || checkOpen) },
      head,
      envEl,
      packEl,
      meters,
      hazardsEl,
      actionsRow,
    );

    blackoutNoteEl = h('p', { class: 'aw-survival-blackout-note' }, '');
    respawnBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-survival-respawn',
        'data-action': 'respawn',
        hidden: true,
      },
      `Wake at ${blackoutWakeLabel}`,
    ) as HTMLButtonElement;
    respawnBtn.addEventListener('click', () => emitAction('respawn'));

    blackoutEl = h(
      'div',
      { class: 'aw-survival-blackout', hidden: true, role: 'status' },
      h('div', { class: 'aw-survival-blackout-title' }, 'You blacked out'),
      blackoutNoteEl,
      respawnBtn,
    );

    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    root.append(cueBarEl, checkCardEl, blackoutEl, liveEl);
  }

  function applySnapshot(rawDetail: SurvivalHudDetail): void {
    if (destroyed) return;
    const detail = normalizeSurvivalHudDetail(rawDetail);
    if (!detail) return;
    if (!detail.active) {
      manualBlackout = false;
      root.hidden = true;
      return;
    }
    if (detail.visible === false) {
      if (!manualBlackout) root.hidden = true;
      return;
    }
    buildDom();
    root.hidden = false;
    if (typeof detail.alwaysMeters === 'boolean' && detail.alwaysMeters !== alwaysMeters) {
      setAlwaysMeters(detail.alwaysMeters);
    }

    const nextCues = resolveNormalizedCues(detail);
    let newestCue: SurvivalCueEntry | null = null;
    let anyCueActive = false;
    for (let i = 0; i < NEED_ORDER.length; i++) {
      const need = NEED_ORDER[i] as SurvivalNeedKey;
      const nextLevel = nextCues[need];
      if (nextLevel !== 'none') anyCueActive = true;
      if (
        CUE_SEVERITY_RANK[nextLevel] > CUE_SEVERITY_RANK[prevCues[need]] &&
        nextLevel !== 'none'
      ) {
        const entry = formatSurvivalCue(need, nextLevel);
        newestCue = entry;
        opts.onCue?.(entry);
      }
      prevCues[need] = nextLevel;
    }
    if (newestCue) {
      renderActiveCue(newestCue);
      announce(`${newestCue.tierLabel}: ${newestCue.text}. ${newestCue.caption}`);
    } else if (!anyCueActive) {
      renderActiveCue(null);
    }

    if (alertEl && lastAlert !== detail.alert) {
      lastAlert = detail.alert;
      setAttr(alertEl, 'data-alert', detail.alert);
      setText(alertEl, formatSurvivalAlertLabel(detail.alert));
    }
    const nextShelter = detail.pressurized
      ? 'Pressurized'
      : detail.sheltered
        ? 'Sheltered'
        : 'Open Air';
    if (shelterEl && lastShelter !== nextShelter) {
      lastShelter = nextShelter;
      setText(shelterEl, nextShelter);
    }
    const airPct = Math.round(detail.airDensity * 100);
    const dampLabel = detail.wetness >= 0.4 ? ' · Wet' : detail.wetness >= 0.15 ? ' · Damp' : '';
    const tempC = Math.round(detail.ambientTempC) || 0;
    const nextEnv = `${tempC}°C · Air ${airPct}%${dampLabel}`;
    if (envEl && lastEnv !== nextEnv) {
      lastEnv = nextEnv;
      setText(envEl, nextEnv);
    }
    const nextPack = formatPackSummary(detail);
    if (packEl && lastPack !== nextPack) {
      lastPack = nextPack;
      setText(packEl, nextPack);
    }

    updateMeter(hydrationMeter, detail.hydration);
    updateMeter(nutritionMeter, detail.nutrition);
    updateMeter(warmthMeter, detail.warmth);
    updateMeter(airMeter, detail.air);
    updateMeter(
      healthMeter,
      detail.health,
      detail.health < 99.5 || detail.needsRespawn || detail.hazards.incapacitated,
    );

    const activeHazards: string[] = [];
    for (const [key, label] of HAZARD_LABELS) {
      if (detail.hazards[key]) activeHazards.push(label);
    }
    const nextHazardKey = activeHazards.join(',');
    if (hazardsEl && nextHazardKey !== lastHazardKey) {
      lastHazardKey = nextHazardKey;
      if (activeHazards.length === 0) {
        hazardsEl.hidden = true;
        hazardsEl.replaceChildren();
      } else {
        hazardsEl.hidden = false;
        hazardsEl.replaceChildren(
          ...activeHazards.map((lbl) => h('span', { class: 'aw-survival-hazard-chip' }, lbl)),
        );
      }
    }

    const down = detail.needsRespawn || detail.hazards.incapacitated;
    if (detail.wakeLabel) blackoutWakeLabel = detail.wakeLabel;
    if (down !== lastDown) {
      lastDown = down;
      if (down) {
        syncBlackoutView(true, blackoutWakeLabel);
        announce(`You blacked out. Wake at ${blackoutWakeLabel} available.`);
      } else if (!manualBlackout) {
        syncBlackoutView(false, blackoutWakeLabel);
      }
    }

    const dDrink = down || detail.hydration >= 99.5;
    if (drinkBtn && lastDrinkDisabled !== dDrink) {
      lastDrinkDisabled = dDrink;
      drinkBtn.disabled = dDrink;
    }
    const dEat = down || detail.nutrition >= 99.5;
    if (eatBtn && lastEatDisabled !== dEat) {
      lastEatDisabled = dEat;
      eatBtn.disabled = dEat;
    }
    if (restBtn && lastRestDisabled !== down) {
      lastRestDisabled = down;
      restBtn.disabled = down;
    }

    syncAlwaysMetersControl();
  }

  function setAlwaysMeters(on: boolean): void {
    if (destroyed) return;
    alwaysMeters = Boolean(on);
    checkOpen = alwaysMeters;
    if (alwaysMeters && !built) {
      buildDom();
      root.hidden = false;
    }
    if (built) {
      syncAlwaysMetersControl();
    }
  }

  function openCheckYourself(open = true): void {
    if (destroyed) return;
    checkOpen = Boolean(open);
    if (checkOpen) {
      buildDom();
      root.hidden = false;
    }
    if (built) {
      syncAlwaysMetersControl();
    }
  }

  function showBlackout(wakeLabel: string): void {
    if (destroyed) return;
    manualBlackout = true;
    blackoutWakeLabel =
      typeof wakeLabel === 'string' && wakeLabel.trim().length > 0 ? wakeLabel.trim() : 'Last Camp';
    buildDom();
    root.hidden = false;
    syncBlackoutView(true, blackoutWakeLabel);
    announce(`You blacked out. Wake at ${blackoutWakeLabel} available.`);
  }

  function onSurvivalEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const clean = normalizeSurvivalHudDetail((ev as CustomEvent).detail);
    if (!clean) return;
    applySnapshot(clean);
  }

  try {
    doc.addEventListener(SURVIVAL_HUD_EVENT, onSurvivalEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(SURVIVAL_READY_EVENT));
    }
  } catch {
    // Isolate throwing replay listeners on mount.
  }

  return {
    setAlwaysMeters,
    openCheckYourself,
    showBlackout,
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM updates (event-driven only).
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      manualBlackout = false;
      try {
        doc.removeEventListener(SURVIVAL_HUD_EVENT, onSurvivalEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      if (headStyleOwned) {
        headStyleOwned = false;
        releaseSurvivalHeadStyle(doc);
      }
      root.replaceChildren();
      root.hidden = true;
      cueBarEl = null;
      cueTierEl = null;
      cueTextEl = null;
      cueCaptionEl = null;
      checkCardEl = null;
      alertEl = null;
      shelterEl = null;
      envEl = null;
      packEl = null;
      hazardsEl = null;
      drinkBtn = null;
      eatBtn = null;
      restBtn = null;
      alwaysMetersBtn = null;
      closeCheckBtn = null;
      blackoutEl = null;
      blackoutNoteEl = null;
      respawnBtn = null;
      liveEl = null;
      hydrationMeter = null;
      nutritionMeter = null;
      warmthMeter = null;
      airMeter = null;
      healthMeter = null;
    },
  };
}

/**
 * Compatibility wrapper preserving `mountSurvivalPanel(host)` for `lazy.ts` and showcase tabs,
 * backed by the refactored Check yourself view (`defaultAlwaysMeters: true`).
 */
export function mountSurvivalPanel(host: HTMLElement): SurvivalPanelHandle {
  return mountSurvivalCues(host, { defaultAlwaysMeters: true });
}

const panel: Panel = {
  id: 'survival',
  area: 'bottom-left',
  order: 66,
  mount({ el }) {
    return mountSurvivalPanel(el);
  },
};

export default panel;
