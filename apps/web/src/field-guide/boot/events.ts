import type { RingPos, RingSpec } from '@arcward/core';
import {
  FIELD_GUIDE_EVENT,
  FIELD_GUIDE_STORAGE_KEY,
  FIELD_GUIDE_WEATHER_EVENT,
  loadDiscoveredMilestones,
  shouldCloseFieldGuideOnEscape,
  shouldToggleFieldGuide,
} from '../entries.ts';
import {
  FIELD_GUIDE_EXPERIENCES_STORAGE_KEY,
  FIELD_GUIDE_SPECIMENS_STORAGE_KEY,
} from '../experience-entries.ts';
import {
  FIELD_GUIDE_ECOLOGY_EVENT,
  FIELD_GUIDE_FAUNA_EVENT,
  FIELD_GUIDE_LIVE_DISCOVERY_EVENTS,
  parseFieldGuideLiveDiscovery,
} from '../live-discoveries.ts';
import {
  FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY,
  loadSpeciesEvidenceStore,
  recordFaunaGuideSnapshot,
  recordSpeciesCallObservation,
  recordSpeciesPhotoObservation,
  updateSpeciesEcologyContext,
} from '../species-evidence.ts';
import { dispatchDocEvent, resolveWeatherSeverity, safeCall } from './helpers.ts';
import {
  AUDIO_CAPTION_CUE_EVENT_NAME,
  FAUNA_GUIDE_EVENT_NAME,
  type FieldGuideEventHost,
  PHOTO_SAVED_EVENT_NAME,
} from './types.ts';

export function attachFieldGuideEvents(host: FieldGuideEventHost): () => void {
  const { app, doc, win, storage, opts, nowMs, seenLiveEvents } = host;

  const onOpenFieldGuide = (ev: Event): void => {
    if (host.isStopped()) return;
    ev.preventDefault?.();
    const openDetail = (ev as CustomEvent<{ open?: unknown } | undefined>).detail?.open;
    if (openDetail === true) host.setOpen(true);
    else host.toggleOpen();
  };
  doc?.addEventListener?.('arcward:open-field-guide', onOpenFieldGuide);

  const onWindowKeyDown = (ev: Event): void => {
    if (host.isStopped()) return;
    const keyEv = ev as KeyboardEvent;
    const dialogEl = host.getDialogEl();
    if (keyEv.code === 'Escape' && host.isOpen()) {
      if (!shouldCloseFieldGuideOnEscape(keyEv, doc, dialogEl)) return;
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      host.setOpen(false);
      return;
    }
    if (!shouldToggleFieldGuide(keyEv, doc, dialogEl)) return;
    keyEv.preventDefault?.();
    host.toggleOpen();
  };
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const onWeather = (ev: Event): void => {
    if (host.isStopped()) return;
    const nextSeverity = resolveWeatherSeverity((ev as CustomEvent<unknown>).detail);
    if (nextSeverity !== null) {
      host.setStormSeverity(nextSeverity);
      host.sampleNow();
    }
  };
  win?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather);
  doc?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather);

  const onStorage = (ev: Event): void => {
    if (host.isStopped()) return;
    const storageEv = ev as StorageEvent;
    if (storageEv.storageArea != null && storage != null && storageEv.storageArea !== storage) {
      return;
    }
    if (
      storageEv.key !== null &&
      storageEv.key !== FIELD_GUIDE_STORAGE_KEY &&
      storageEv.key !== FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY &&
      storageEv.key !== FIELD_GUIDE_EXPERIENCES_STORAGE_KEY &&
      storageEv.key !== FIELD_GUIDE_SPECIMENS_STORAGE_KEY
    ) {
      return;
    }
    const discovered = loadDiscoveredMilestones(storage);
    host.setDiscovered(discovered);
    host.setSpeciesStateRaw({
      ...host.getSpeciesState(),
      store: loadSpeciesEvidenceStore(storage),
    });
    host.hydratePersistedWave40Discoveries();
    host.render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, {
      open: host.isOpen(),
      context: host.getLatest(),
      discovered: host.getDiscovered(),
    });
  };
  win?.addEventListener?.('storage', onStorage);

  const onLiveDiscovery = (ev: Event): void => {
    if (host.isStopped() || !ev) return;
    if (seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail;
    const speciesState = host.getSpeciesState();
    if (ev.type === FIELD_GUIDE_FAUNA_EVENT && detail && typeof detail === 'object') {
      const rec = detail as Record<string, unknown>;
      host.persistSpeciesState(
        recordSpeciesCallObservation(speciesState, {
          kind:
            typeof rec.kind === 'string'
              ? rec.kind
              : typeof rec.callKind === 'string'
                ? rec.callKind
                : 'call',
          direction: typeof rec.direction === 'string' ? rec.direction : null,
          distanceM: typeof rec.nearestDistM === 'number' ? rec.nearestDistM : null,
          caption: typeof rec.message === 'string' ? rec.message : null,
          speciesId: typeof rec.speciesId === 'number' ? rec.speciesId : null,
          speciesKey: typeof rec.speciesKey === 'string' ? rec.speciesKey : null,
          speciesName:
            typeof rec.speciesName === 'string'
              ? rec.speciesName
              : typeof rec.species === 'string'
                ? rec.species
                : null,
          nearbyActiveSpecies: Array.isArray(rec.nearbyActiveSpecies)
            ? (rec.nearbyActiveSpecies as {
                speciesId?: number;
                speciesKey?: string;
                speciesName?: string;
              }[])
            : host.getLastNearbyActiveSpecies(),
          cooledDown: rec.cooledDown === true,
          tsMs: typeof rec.tsMs === 'number' ? rec.tsMs : nowMs(),
        }),
      );
    } else if (ev.type === FIELD_GUIDE_ECOLOGY_EVENT && detail && typeof detail === 'object') {
      const rec = detail as Record<string, unknown>;
      const migs =
        typeof opts.readUpcomingMigrations === 'function'
          ? opts.readUpcomingMigrations()
          : undefined;
      host.persistSpeciesState(
        updateSpeciesEcologyContext(speciesState, {
          seasonQuarter:
            typeof rec.seasonQuarter === 'string' ? (rec.seasonQuarter as never) : undefined,
          seasonPhaseDeg: typeof rec.seasonPhaseDeg === 'number' ? rec.seasonPhaseDeg : null,
          seasonPeriodGameS:
            typeof rec.seasonPeriodGameS === 'number' ? rec.seasonPeriodGameS : null,
          upcomingMigrations: migs,
        }),
      );
    }
    const parsed = parseFieldGuideLiveDiscovery(ev.type, detail);
    if (!parsed) {
      host.render();
      return;
    }
    host.appendLiveDiscovery(parsed);
    host.render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, {
      open: host.isOpen(),
      context: host.getLatest(),
      discovered: host.getDiscovered(),
      liveDiscoveries: host.getLiveDiscoveries(),
    });
  };
  for (const eventName of FIELD_GUIDE_LIVE_DISCOVERY_EVENTS) {
    doc?.addEventListener?.(eventName, onLiveDiscovery, { passive: true });
    win?.addEventListener?.(eventName, onLiveDiscovery, { passive: true });
  }

  const onFaunaGuideEvent = (ev: Event): void => {
    if (host.isStopped() || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail as Record<string, unknown> | undefined;
    if (detail?.active !== true || !Array.isArray(detail.species)) return;
    const activeList = detail.species as {
      id: number;
      name?: string;
      discovered: boolean;
      creatureCount: number;
      behavior: never;
    }[];
    host.setLastNearbyActiveSpecies(
      activeList
        .filter((s) => s && typeof s.id === 'number' && s.creatureCount > 0)
        .map((s) => ({
          speciesId: s.id,
          ...(typeof s.name === 'string' ? { speciesName: s.name } : {}),
        })),
    );
    const speciesState = host.getSpeciesState();
    host.persistSpeciesState(
      recordFaunaGuideSnapshot(speciesState, activeList, {
        location: host.getLatest().stripInfo.label,
        seasonQuarter: speciesState.currentSeasonQuarter,
        tsMs: nowMs(),
      }),
    );
    host.render();
  };
  doc?.addEventListener?.(FAUNA_GUIDE_EVENT_NAME, onFaunaGuideEvent, { passive: true });

  const onAudioCaptionCue = (ev: Event): void => {
    if (host.isStopped() || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const rec = (ev as CustomEvent<unknown>).detail as Record<string, unknown> | undefined;
    if (!rec || typeof rec.kind !== 'string' || !rec.kind.startsWith('fauna-call')) return;
    host.persistSpeciesState(
      recordSpeciesCallObservation(host.getSpeciesState(), {
        kind: rec.kind.slice('fauna-call-'.length) || 'call',
        direction: typeof rec.direction === 'string' ? rec.direction : null,
        caption: typeof rec.label === 'string' ? rec.label : null,
        nearbyActiveSpecies: host.getLastNearbyActiveSpecies(),
        tsMs: typeof rec.tsMs === 'number' ? rec.tsMs : nowMs(),
      }),
    );
    host.render();
  };
  doc?.addEventListener?.(AUDIO_CAPTION_CUE_EVENT_NAME, onAudioCaptionCue, { passive: true });

  const onPhotoSaved = (ev: Event): void => {
    if (host.isStopped() || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const rec = (ev as CustomEvent<unknown>).detail as Record<string, unknown> | undefined;
    const candidates = typeof opts.readPhotoSubjects === 'function' ? opts.readPhotoSubjects() : [];
    const spec = (rec?.spec as RingSpec | undefined) ?? app.spec;
    const speciesState = host.getSpeciesState();
    const rk = speciesState.ringIdentity?.ringKey;
    const pos = rec?.pos as RingPos | undefined;
    const lookRaw = rec?.look as readonly [number, number] | undefined;
    if (!spec || !rk || !pos || !Array.isArray(lookRaw) || candidates.length === 0) return;
    const capObj = rec?.caption as { title?: string } | undefined;
    const res = recordSpeciesPhotoObservation(speciesState, {
      photoId: typeof rec?.filename === 'string' ? rec.filename : `photo-${nowMs()}`,
      camera: {
        ringKey: rk,
        pos,
        look: { yaw: lookRaw[0] ?? 0, pitch: lookRaw[1] ?? 0 },
        circumferenceM: spec.circumferenceM,
        sampleGroundH: opts.readGroundH
          ? (ts0, s, u) => opts.readGroundH?.({ ts0, s, u, h: pos.h })
          : undefined,
      },
      candidates,
      sector: capObj?.title || host.getLatest().ringName,
      timeS: typeof rec?.timeS === 'number' ? rec.timeS : 0,
      tsMs: nowMs(),
    });
    if (res.recorded) {
      host.persistSpeciesState(res.state);
      host.render();
    }
  };
  doc?.addEventListener?.(PHOTO_SAVED_EVENT_NAME, onPhotoSaved, { passive: true });

  return () => {
    for (const eventName of FIELD_GUIDE_LIVE_DISCOVERY_EVENTS) {
      safeCall(() => doc?.removeEventListener?.(eventName, onLiveDiscovery));
      safeCall(() => win?.removeEventListener?.(eventName, onLiveDiscovery));
    }
    safeCall(() => doc?.removeEventListener?.(FAUNA_GUIDE_EVENT_NAME, onFaunaGuideEvent));
    safeCall(() => doc?.removeEventListener?.(AUDIO_CAPTION_CUE_EVENT_NAME, onAudioCaptionCue));
    safeCall(() => doc?.removeEventListener?.(PHOTO_SAVED_EVENT_NAME, onPhotoSaved));
    safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
    safeCall(() => doc?.removeEventListener?.('arcward:open-field-guide', onOpenFieldGuide));
    safeCall(() => win?.removeEventListener?.('storage', onStorage));
    safeCall(() => win?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
    safeCall(() => doc?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
  };
}
