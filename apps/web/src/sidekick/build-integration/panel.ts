import { type Blueprint, parseFlags } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../../app.ts';
import sidekick, { type ActiveSidekick, subscribeSidekick } from '../../flags/sidekick.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../../keyboard-guards.ts';
import { createOnDeviceBrain } from '../brain/index.ts';
import { mountSidekickCost } from '../cost/index.ts';
import { mountSidekickJobs } from '../jobs/index.ts';
import { mountBlueprintLibrary } from '../library/index.ts';
import { commandId, runWish, type Wish } from './run.ts';

export function connect(app: App) {
  // Explicit flags are applied by the skeleton. For a direct build-only URL the
  // worker has sidekick enabled but the page still needs the base flag's mount.
  const base = parseFlags(location.search).has('sidekick') ? undefined : sidekick.apply?.(app);
  let off: (() => void) | undefined;
  const unsubscribe = subscribeSidekick(app, (session) => {
    off?.();
    off = session ? mountBuild(app, session) : undefined;
  });
  return () => {
    unsubscribe();
    off?.();
    base?.();
  };
}

export function mountBuild(app: App, session: ActiveSidekick): () => void {
  const { controller, simWorker } = session;
  const { ownerId, sidekick } = controller;
  const { flags } = app;
  const panel = controller.getPanelElement();
  if (
    !panel ||
    !ownerId ||
    !sidekick ||
    !app.sim ||
    !simWorker ||
    !app.spec ||
    app.address.shared ||
    !flags.includes('sidekick-build') ||
    !flags.includes('sidekick')
  )
    return () => {};
  const options = { ownerId, sidekick, flags, panel };
  const events = new AbortController();
  const { signal } = events;
  const brain = createOnDeviceBrain();
  const meter = mountSidekickCost(options);
  const doc = panel.ownerDocument;
  const form = doc.createElement('form');
  form.style.cssText = 'display:grid;gap:.4em;margin-block:.75em';
  const label = doc.createElement('label');
  label.textContent = 'Build at the reticle';
  const input = doc.createElement('input');
  input.name = 'wish';
  input.maxLength = 1024;
  input.required = true;
  input.placeholder = 'Build a tower';
  input.style.cssText = 'inline-size:100%;block-size:44px;font:inherit;box-sizing:border-box';
  label.style.display = 'grid';
  label.append(input);
  const choice = doc.createElement('label');
  const hosted = doc.createElement('input');
  hosted.type = 'checkbox';
  hosted.disabled = ownerId.startsWith('local-');
  choice.append(
    hosted,
    hosted.disabled
      ? 'Hosted builds unavailable offline'
      : 'Use hosted planner · sends wish and site summary; “fix” also sends build views',
  );
  const submit = doc.createElement('button');
  submit.textContent = 'Build';
  const hint = doc.createElement('small');
  hint.textContent =
    'Move 40 m from spawn and aim at clear ground within 28 m. Alt+Y pins a build for @selected.';
  const clear = doc.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear selection';
  clear.addEventListener(
    'click',
    () => {
      if (app.spec && !app.address.shared)
        simWorker.postMessage({
          __arcwardSidekickSelect: true,
          ownerId,
          sidekick,
          ringKey: ringKey(app.spec),
          op: 'clear',
        });
    },
    { signal },
  );
  const status = doc.createElement('div');
  status.setAttribute('role', 'status');
  form.append(label, choice, submit, hint, clear, status);
  panel.append(form);
  const wishes = new Map<string, Wish>();
  let last: Blueprint | undefined;
  let tail = Promise.resolve();
  const cards = mountSidekickJobs({
    ...options,
    renderCost: meter.renderCost,
    onStop(id) {
      const wish = wishes.get(id);
      if (!wish) return;
      wish.abort.abort();
      wish.job.phase = 'stopped';
      cards.update(wish.job);
    },
    onUndo(id) {
      const wish = wishes.get(id);
      if (!wish) return;
      wish.abort.abort();
      for (const command of wish.commands.slice().reverse()) controller.undo(command);
      wishes.delete(id);
      status.textContent = 'Undo requested.';
      cards.update({ ...wish.job, phase: 'stopped', partsPlaced: 0 });
    },
  });
  const library = doc.createElement('section');
  panel.append(library);
  const unmount = mountBlueprintLibrary(library, {
    ...options,
    lastJob: () => last,
    place: (bp) => queue('Place blueprint', bp),
  });
  function queue(request: string, blueprint?: Blueprint) {
    if (!request || signal.aborted || app.address.shared || !app.spec) return false;
    const id = commandId();
    const wish: Wish = {
      job: {
        ownerId: options.ownerId,
        sidekick: options.sidekick,
        id,
        taskId: crypto.randomUUID(),
        request,
        phase: 'waiting',
        partsPlaced: 0,
        stepsSkipped: 0,
      },
      hosted: !blueprint && hosted.checked && !hosted.disabled,
      abort: new AbortController(),
      commands: [],
      ...(blueprint ? { blueprint } : {}),
    };
    wishes.set(id, wish);
    cards.enqueue(wish.job);
    tail = tail
      .then(async () => {
        if (wish.abort.signal.aborted) return;
        status.textContent = '';
        await runWish(wish, {
          app,
          session,
          brain,
          meter,
          update: cards.update,
          completed: (bp) => {
            last = bp;
          },
          save() {
            const button = library.querySelector<HTMLButtonElement>('details button');
            if (!last || !button) return false;
            button.click();
            return true;
          },
        });
        if (!wish.abort.signal.aborted && wish.job.phase === 'failed')
          status.textContent = wish.hosted
            ? 'Could not build. Check hosted availability and aim at clear ground.'
            : 'Aim at clear ground away from spawn. Try “Build a tower” or use the hosted planner.';
      })
      .catch(() => {
        if (!wish.abort.signal.aborted) cards.update({ ...wish.job, phase: 'failed' });
      });
    return true;
  }
  const warm = () => void meter.onWishOpen(hosted.checked && !hosted.disabled);
  input.addEventListener('focus', warm, { signal });
  hosted.addEventListener('change', warm, { signal });
  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault();
      if (queue(input.value.trim())) input.value = '';
    },
    { signal },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (
        e.code !== 'KeyY' ||
        !e.altKey ||
        e.shiftKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.repeat ||
        e.isComposing ||
        e.defaultPrevented ||
        isEditableKeyTarget(e.composedPath()[0] ?? e.target) ||
        isEditableKeyTarget(doc.activeElement) ||
        hasOpenModalDialog(doc) ||
        !app.spec ||
        app.address.shared
      )
        return;
      e.preventDefault();
      simWorker.postMessage({
        __arcwardSidekickSelect: true,
        ownerId,
        sidekick,
        ringKey: ringKey(app.spec),
        op: 'select',
      });
    },
    { signal },
  );
  const offRing = app.onRingChange?.(() => {
    for (const wish of wishes.values()) wish.abort.abort();
    wishes.clear();
    last = undefined;
  });
  return () => {
    events.abort();
    offRing?.();
    for (const wish of wishes.values()) wish.abort.abort();
    unmount();
    library.remove();
    cards.dispose();
    meter.dispose();
    brain.dispose();
    form.remove();
  };
}
