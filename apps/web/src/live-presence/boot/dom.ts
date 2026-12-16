import type { CoExplorerActivityState } from '../activity.ts';
import type { LivePresenceStatus } from '../client.ts';
import type { CoExplorerRosterEntry, PresenceStripClassification } from '../coexplore.ts';
import { formatLivePresenceHealth } from '../health.ts';
import { clearElementChildren, safeCall } from './helpers.ts';
import {
  acquireLivePresenceStyle,
  mountLivePresenceElement,
  releaseLivePresenceStyle,
} from './styles.ts';

interface LivePresenceDomHost {
  readonly doc: Document | null;
  isStopped(): boolean;
  isPillVisible(): boolean;
  isRosterOpen(): boolean;
  isTemporaryHide(): boolean;
  getModeToggleUrl(): string | null;
  getAgentCliJoinCommand(): string | null;
  getActivity(): CoExplorerActivityState;
  getStripClassification(): PresenceStripClassification;
  getRoster(): readonly CoExplorerRosterEntry[];
  onVisClick(): void;
  onAgentsClick(): void;
  onModeToggleClick(): void;
  onRosterClick(): void;
  onCopyInviteClick(): void;
  onCopyCliJoinClick(): void;
}

/** Creates and owns the zero-innerHTML live-presence pill & co-explorer drawer DOM nodes. */
export function createLivePresenceDom(host: LivePresenceDomHost) {
  const { doc } = host;
  let pillEl: HTMLElement | null = null;
  let dotEl: HTMLElement | null = null;
  let labelEl: HTMLElement | null = null;
  let healthEl: HTMLElement | null = null;
  let visBtn: HTMLButtonElement | null = null;
  let agentsBtn: HTMLButtonElement | null = null;
  let modeToggleBtn: HTMLButtonElement | null = null;
  let rosterBtn: HTMLButtonElement | null = null;
  let drawerEl: HTMLElement | null = null;
  let drawerMetaEl: HTMLElement | null = null;
  let activityStripEl: HTMLElement | null = null;
  let rosterListEl: HTMLUListElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let copyInviteBtn: HTMLButtonElement | null = null;
  let copyCliJoinBtn: HTMLButtonElement | null = null;
  let drawerModeBtn: HTMLButtonElement | null = null;
  let copyStatusEl: HTMLElement | null = null;
  let styleAcquired = false;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  const onVisClick = (): void => host.onVisClick();
  const onAgentsClick = (): void => host.onAgentsClick();
  const onModeToggleClick = (): void => host.onModeToggleClick();
  const onRosterClick = (): void => host.onRosterClick();
  const onCopyInviteButtonClick = (): void => host.onCopyInviteClick();
  const onCopyCliJoinButtonClick = (): void => host.onCopyCliJoinClick();

  if (doc && typeof doc.createElement === 'function' && doc.body) {
    acquireLivePresenceStyle(doc);
    styleAcquired = true;

    pillEl = doc.createElement('aside');
    pillEl.className = 'aw-live-presence';
    pillEl.setAttribute('role', 'region');
    pillEl.setAttribute('aria-label', 'Live presence privacy controls');
    pillEl.setAttribute('data-panel', 'live-presence');

    dotEl = doc.createElement('span');
    dotEl.className = 'aw-live-presence__dot';
    dotEl.setAttribute('aria-hidden', 'true');

    labelEl = doc.createElement('span');
    labelEl.className = 'aw-live-presence__label';
    labelEl.setAttribute('aria-live', 'polite');

    healthEl = doc.createElement('span');
    healthEl.className = 'aw-live-presence__health';
    healthEl.setAttribute('role', 'status');
    healthEl.setAttribute('aria-live', 'polite');
    healthEl.setAttribute('aria-atomic', 'true');
    healthEl.setAttribute('data-role', 'link-health');

    visBtn = doc.createElement('button');
    visBtn.type = 'button';
    visBtn.className = 'aw-live-presence__btn';
    visBtn.setAttribute('data-role', 'visibility-toggle');
    visBtn.addEventListener('click', onVisClick);

    agentsBtn = doc.createElement('button');
    agentsBtn.type = 'button';
    agentsBtn.className = 'aw-live-presence__btn';
    agentsBtn.setAttribute('data-role', 'agents-toggle');
    agentsBtn.addEventListener('click', onAgentsClick);

    modeToggleBtn = doc.createElement('button');
    modeToggleBtn.type = 'button';
    modeToggleBtn.className = 'aw-live-presence__btn';
    modeToggleBtn.setAttribute('data-role', 'mode-toggle');
    modeToggleBtn.addEventListener('click', onModeToggleClick);

    rosterBtn = doc.createElement('button');
    rosterBtn.type = 'button';
    rosterBtn.className = 'aw-live-presence__btn';
    rosterBtn.setAttribute('data-role', 'roster-toggle');
    rosterBtn.setAttribute('aria-expanded', 'false');
    rosterBtn.addEventListener('click', onRosterClick);

    drawerEl = doc.createElement('section');
    drawerEl.className = 'aw-live-presence__drawer';
    drawerEl.setAttribute('data-role', 'roster-drawer');
    drawerEl.setAttribute('aria-label', 'Nearby Human and AI Co-Explorers');
    drawerEl.hidden = true;

    const drawerHead = doc.createElement('div');
    drawerHead.className = 'aw-live-presence__drawer-head';
    const drawerTitle = doc.createElement('h3');
    drawerTitle.className = 'aw-live-presence__drawer-title';
    drawerTitle.textContent = 'Shared World Co-Explorers';
    drawerHead.appendChild(drawerTitle);

    drawerMetaEl = doc.createElement('p');
    drawerMetaEl.className = 'aw-live-presence__drawer-meta';
    drawerMetaEl.setAttribute('data-role', 'roster-meta');

    activityStripEl = doc.createElement('div');
    activityStripEl.className = 'aw-live-presence__activity';
    activityStripEl.setAttribute('data-role', 'activity-strip');
    activityStripEl.setAttribute('aria-label', 'Live M3/M4/M5/M6 co-explorer activity');
    activityStripEl.hidden = true;

    rosterListEl = doc.createElement('ul');
    rosterListEl.className = 'aw-live-presence__roster';
    rosterListEl.setAttribute('data-role', 'roster-list');

    emptyEl = doc.createElement('p');
    emptyEl.className = 'aw-live-presence__empty';

    const drawerActions = doc.createElement('div');
    drawerActions.className = 'aw-live-presence__drawer-actions';

    copyInviteBtn = doc.createElement('button');
    copyInviteBtn.type = 'button';
    copyInviteBtn.className = 'aw-live-presence__btn aw-live-presence__btn--primary';
    copyInviteBtn.setAttribute('data-role', 'copy-invite');
    copyInviteBtn.textContent = 'Copy /w/ Invite Link';
    copyInviteBtn.addEventListener('click', onCopyInviteButtonClick);

    copyCliJoinBtn = doc.createElement('button');
    copyCliJoinBtn.type = 'button';
    copyCliJoinBtn.className = 'aw-live-presence__btn';
    copyCliJoinBtn.setAttribute('data-role', 'copy-cli-join');
    copyCliJoinBtn.textContent = 'Copy AI Agent CLI Join';
    copyCliJoinBtn.disabled = host.getAgentCliJoinCommand() === null;
    copyCliJoinBtn.addEventListener('click', onCopyCliJoinButtonClick);

    drawerModeBtn = doc.createElement('button');
    drawerModeBtn.type = 'button';
    drawerModeBtn.className = 'aw-live-presence__btn';
    drawerModeBtn.setAttribute('data-role', 'drawer-mode-toggle');
    drawerModeBtn.addEventListener('click', onModeToggleClick);

    drawerActions.appendChild(copyInviteBtn);
    drawerActions.appendChild(copyCliJoinBtn);
    drawerActions.appendChild(drawerModeBtn);

    copyStatusEl = doc.createElement('p');
    copyStatusEl.className = 'aw-live-presence__copy-status';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');
    copyStatusEl.setAttribute('data-role', 'copy-status');

    drawerEl.appendChild(drawerHead);
    drawerEl.appendChild(drawerMetaEl);
    drawerEl.appendChild(activityStripEl);
    drawerEl.appendChild(rosterListEl);
    drawerEl.appendChild(emptyEl);
    drawerEl.appendChild(drawerActions);
    drawerEl.appendChild(copyStatusEl);

    pillEl.appendChild(dotEl);
    pillEl.appendChild(labelEl);
    pillEl.appendChild(healthEl);
    pillEl.appendChild(visBtn);
    pillEl.appendChild(agentsBtn);
    pillEl.appendChild(modeToggleBtn);
    pillEl.appendChild(rosterBtn);
    pillEl.appendChild(drawerEl);
    mountLivePresenceElement(doc, pillEl);
  }

  const renderDrawer = (st: LivePresenceStatus): void => {
    if (!drawerEl || !drawerMetaEl || !rosterListEl || !emptyEl) return;
    const rosterOpen = host.isRosterOpen();
    drawerEl.hidden = !rosterOpen;
    if (rosterBtn) {
      rosterBtn.setAttribute('aria-expanded', rosterOpen ? 'true' : 'false');
    }
    if (!rosterOpen) return;

    const reg = st.activeRegion ? `(${st.activeRegion.rs}, ${st.activeRegion.ru})` : 'offline';
    const strip = host.getStripClassification();
    const stripSuffix = strip.badgeLabel ? ` · ${strip.badgeLabel}` : '';
    const modeSummary = st.sharedMode
      ? `Shared /w/ · Region ${reg} · ${st.connectedShards} shard(s) · Ring: ${st.ringHumans}H ${st.ringAgents}AI${stripSuffix}`
      : `Solo /r/ (zero network) — switch to Shared /w/ to co-explore with humans & AI agents.${stripSuffix}`;
    drawerMetaEl.textContent = modeSummary;

    if (activityStripEl) {
      const activity = host.getActivity();
      clearElementChildren(activityStripEl);
      if (activity.badges.length === 0) {
        activityStripEl.hidden = true;
      } else {
        activityStripEl.hidden = false;
        if (doc && typeof doc.createElement === 'function') {
          for (const b of activity.badges) {
            const chip = doc.createElement('span');
            chip.className = 'aw-live-presence__activity-chip';
            chip.setAttribute('data-activity-kind', b.kind);
            chip.title = b.detail;
            chip.textContent = `${b.label}: ${b.detail}`;
            activityStripEl.appendChild(chip);
          }
        }
      }
    }

    if (copyCliJoinBtn) {
      copyCliJoinBtn.disabled = host.getAgentCliJoinCommand() === null;
    }

    const roster = host.getRoster();
    clearElementChildren(rosterListEl);
    if (roster.length === 0) {
      emptyEl.hidden = false;
      emptyEl.textContent = !st.sharedMode
        ? 'Presence paused on private /r/. Click Enter /w/ to join the shared world.'
        : st.unavailable
          ? 'Live presence unavailable — exploring solo.'
          : 'No nearby explorers in this 2 km region yet — copy the /w/ invite link or connect an MCP agent.';
      return;
    }

    emptyEl.hidden = true;
    if (!doc || typeof doc.createElement !== 'function') return;
    for (const entry of roster) {
      const li = doc.createElement('li');
      li.className = 'aw-live-presence__row';
      li.setAttribute('data-actor-kind', entry.actorKind);
      if (entry.stripSurface) {
        li.setAttribute('data-option-b-strip', entry.stripSurface);
      }

      const main = doc.createElement('span');
      main.className = 'aw-live-presence__row-main';

      const badge = doc.createElement('span');
      badge.className =
        entry.actorKind === 'agent'
          ? 'aw-live-presence__badge aw-live-presence__badge--agent'
          : 'aw-live-presence__badge aw-live-presence__badge--human';
      badge.textContent = entry.actorKind === 'agent' ? 'AI' : 'Human';

      const name = doc.createElement('span');
      name.className = 'aw-live-presence__row-name';
      const stripTag =
        entry.stripSurface === 'window-strip'
          ? ' · Window'
          : entry.stripSurface === 'land-strip'
            ? ' · Land'
            : '';
      name.textContent = `${entry.displayName} · ${entry.modeLabel}${stripTag}`;

      const dist = doc.createElement('span');
      dist.className = 'aw-live-presence__row-dist';
      dist.textContent = `${entry.distanceLabel} ${entry.cardinal} ${entry.bearingDeg}°`;

      main.appendChild(badge);
      main.appendChild(name);
      li.appendChild(main);
      li.appendChild(dist);
      rosterListEl.appendChild(li);
    }
  };

  const renderPill = (st: LivePresenceStatus): void => {
    if (!pillEl || !dotEl || !labelEl || !healthEl || !visBtn || !agentsBtn) return;
    pillEl.hidden = !host.isPillVisible();
    dotEl.setAttribute('data-state', st.visibility);
    const total = st.nearbyHumans + st.nearbyAgents;
    if (!st.sharedMode) labelEl.textContent = 'Solo /r/ (offline)';
    else if (st.visibility === 'public')
      labelEl.textContent = `Public · ${st.nearbyHumans}H ${st.nearbyAgents}AI`;
    else if (host.isTemporaryHide()) labelEl.textContent = 'Hidden until reload';
    else labelEl.textContent = total > 0 ? `Stealth · ${total} nearby` : 'Stealth';
    const health = formatLivePresenceHealth(st);
    healthEl.hidden = !health.text;
    healthEl.title = health.title;
    if (healthEl.textContent !== health.text) healthEl.textContent = health.text;
    if (health.text) healthEl.setAttribute('data-health', health.tone);
    else healthEl.removeAttribute('data-health');
    visBtn.textContent = st.visibility === 'public' ? 'Hide me' : 'Go Public';
    visBtn.disabled = !st.sharedMode || st.unavailable;
    agentsBtn.textContent = st.hideAgents ? 'AI Hidden' : 'AI Visible';
    agentsBtn.setAttribute('aria-pressed', st.hideAgents ? 'false' : 'true');
    if (modeToggleBtn) {
      modeToggleBtn.textContent = st.sharedMode ? 'Solo /r/' : 'Enter /w/';
      modeToggleBtn.disabled = host.getModeToggleUrl() === null;
    }
    if (drawerModeBtn) {
      drawerModeBtn.textContent = st.sharedMode ? 'Switch to Solo /r/' : 'Enter Shared /w/';
      drawerModeBtn.disabled = host.getModeToggleUrl() === null;
    }
    if (rosterBtn) rosterBtn.textContent = total > 0 ? `Roster (${total})` : 'Roster';
    renderDrawer(st);
  };

  const setCopyStatus = (message: string): void => {
    if (host.isStopped() || !copyStatusEl) return;
    copyStatusEl.textContent = message;
    if (copyResetTimer !== null) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      if (!host.isStopped() && copyStatusEl) copyStatusEl.textContent = '';
    }, 3_500);
  };

  const focusRosterButton = (): void => {
    rosterBtn?.focus?.();
  };

  const destroy = (): void => {
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    safeCall(() => visBtn?.removeEventListener('click', onVisClick));
    safeCall(() => agentsBtn?.removeEventListener('click', onAgentsClick));
    safeCall(() => modeToggleBtn?.removeEventListener('click', onModeToggleClick));
    safeCall(() => drawerModeBtn?.removeEventListener('click', onModeToggleClick));
    safeCall(() => rosterBtn?.removeEventListener('click', onRosterClick));
    safeCall(() => copyInviteBtn?.removeEventListener('click', onCopyInviteButtonClick));
    safeCall(() => copyCliJoinBtn?.removeEventListener('click', onCopyCliJoinButtonClick));
    safeCall(() => pillEl?.remove?.());
    if (styleAcquired && doc) {
      styleAcquired = false;
      safeCall(() => releaseLivePresenceStyle(doc));
    }
    pillEl = null;
    dotEl = null;
    labelEl = null;
    healthEl = null;
    visBtn = null;
    agentsBtn = null;
    modeToggleBtn = null;
    rosterBtn = null;
    drawerEl = null;
    drawerMetaEl = null;
    activityStripEl = null;
    rosterListEl = null;
    emptyEl = null;
    copyInviteBtn = null;
    copyCliJoinBtn = null;
    drawerModeBtn = null;
    copyStatusEl = null;
  };

  return {
    renderDrawer,
    renderPill,
    setCopyStatus,
    focusRosterButton,
    destroy,
  };
}
