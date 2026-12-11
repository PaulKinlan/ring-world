// Flight actions to the game's input (task web-flight-stick, design 47). Pure.
// The craft in the sim is flown with the same input every device feeds: the move axes
// (forward and sideways), the look (heading and pitch), and three held buttons (boost,
// climb, descend). So a stick flies the Flycycle and the Ship by feeding those:
//
//   throttle lever  -> forward (it stays where it is put)
//   twist (yaw)     -> turn
//   stick sideways  -> slide sideways; on a stick with no twist it turns instead
//   stick back/fwd  -> nose up / down
//   trigger         -> boost;  hat up / down (or the two buttons) -> climb / descend
import type { StickActions } from '@arcward/input';

/** Full twist turns the craft this fast, in look pixels per second (0.0025 rad each). */
export const STICK_TURN_PX_PER_S = 600;
/** Full stick back raises the nose this fast, in look pixels per second. */
export const STICK_PITCH_PX_PER_S = 400;
/** The longest frame gap that counts, ms: a stalled tab must not swing the view round. */
export const STICK_MAX_FRAME_MS = 100;

export interface StickFlightInput {
  /** Sideways, -1..1. */
  moveX: number;
  /** Forward, 0..1 from the throttle. */
  moveY: number;
  /** Look movement for this frame, pixels: right and down positive. */
  lookDx: number;
  lookDy: number;
  boost: boolean;
  ascend: boolean;
  descend: boolean;
}

export function emptyStickFlightInput(): StickFlightInput {
  return {
    moveX: 0,
    moveY: 0,
    lookDx: 0,
    lookDy: 0,
    boost: false,
    ascend: false,
    descend: false,
  };
}

export interface StickFlightOptions {
  /** True when some connected stick has a twist or rudder axis. */
  readonly hasYaw: boolean;
  /** Time since the last frame, ms. */
  readonly dtMs: number;
}

/**
 * What the stick asks of the game this frame. With every axis centred, the lever back and
 * nothing held, the result is all zeros and false: a resting stick changes nothing.
 */
export function stickFlightInput(
  actions: Readonly<StickActions>,
  options: StickFlightOptions,
  out: StickFlightInput = emptyStickFlightInput(),
): StickFlightInput {
  const dtS =
    Number.isFinite(options.dtMs) && options.dtMs > 0
      ? Math.min(options.dtMs, STICK_MAX_FRAME_MS) / 1000
      : 0;
  const turn = options.hasYaw ? actions.yaw : actions.roll;
  out.moveX = options.hasYaw ? actions.roll : 0;
  out.moveY = actions.hasThrottle ? actions.throttle : 0;
  // `|| 0`: never hand on a negative zero.
  out.lookDx = turn * STICK_TURN_PX_PER_S * dtS || 0;
  // Stick pulled back is pitch > 0 and means nose up; looking up is negative dy.
  out.lookDy = -actions.pitch * STICK_PITCH_PX_PER_S * dtS || 0;
  out.boost = actions.boost;
  out.ascend = actions.ascend && !actions.descend;
  out.descend = actions.descend && !actions.ascend;
  return out;
}
