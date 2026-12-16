import type { Ground, RingPos } from '@arcward/core';

export const SCENIC_TOUR_FLAG = 'scenic-tour';
export const SCENIC_TOUR_HOTKEY_CODE = 'KeyU';

export const RIM_MARGIN_M = 160;
export const CYLINDER_MAX_H_FRAC = 0.85;
export const CYLINDER_AXIAL_CORE_H_FRAC = 0.82;
export const CYLINDER_MAX_U_FRAC = 0.42;

export type ScenicCylinderWorldKind = 'oneill-continuous' | 'oneill-banded';
export type ScenicAltitudeProfile = 'ridge-skim' | 'vista-cruise' | 'high-panorama';

export const SCENIC_ALTITUDE_PROFILES: readonly ScenicAltitudeProfile[] = Object.freeze([
  'ridge-skim',
  'vista-cruise',
  'high-panorama',
]);

export const SCENIC_ALTITUDE_PROFILE_LABELS: Readonly<Record<ScenicAltitudeProfile, string>> =
  Object.freeze({
    'ridge-skim': 'Ridge Skim',
    'vista-cruise': 'Vista Cruise',
    'high-panorama': 'High Panorama',
  });

export const SCENIC_ALTITUDE_PROFILE_SCALES: Readonly<Record<ScenicAltitudeProfile, number>> =
  Object.freeze({
    'ridge-skim': 0.62,
    'vista-cruise': 1.0,
    'high-panorama': 1.55,
  });

export interface ScenicTourStop {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly pos: RingPos;
  /** `[yawRad, pitchRad]` camera orientation at this stop. */
  readonly look: readonly [number, number];
  /** Seconds to pause calmly at this viewpoint before transiting. */
  readonly dwellS: number;
  /** Seconds to glide smoothly from this stop to the next stop. */
  readonly transitS: number;
}

export interface ScenicGeneratorStopCopy {
  readonly label: string;
  readonly subtitle: string;
  readonly aglM: number;
}

export interface ScenicGeneratorTourProfile {
  readonly generatorId: string;
  readonly title: string;
  readonly stops: readonly [
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
  ];
}

export interface ScenicCylinderTourRoute {
  readonly kind: ScenicCylinderWorldKind;
  readonly generatorId: string;
  readonly title: string;
  readonly altitudeProfile: ScenicAltitudeProfile;
  readonly stops: readonly ScenicTourStop[];
}

export interface ScenicStopRoutePayload {
  readonly generatorId: string;
  readonly title: string;
  readonly altitudeProfile: ScenicAltitudeProfile;
  readonly stops: readonly ScenicTourStop[];
}

export interface BuildScenicTourOptions {
  readonly ground?: Ground | null;
  readonly altitudeProfile?: ScenicAltitudeProfile;
}

export interface ScenicLegMetrics {
  readonly distanceM: number;
  readonly etaS: number;
}

export interface ScenicTourShareUrlOptions {
  readonly baseHref?: string;
  readonly pathname?: string;
  readonly stopIndex?: number;
  readonly pace?: string;
  readonly altitudeProfile?: ScenicAltitudeProfile;
}
