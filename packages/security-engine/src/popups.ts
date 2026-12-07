import type { BlockedPopup } from '@browser/shared';

export interface PopupContext {
  /** Milliseconds since the last real user input (mouse/keyboard/touch) in the opener. */
  msSinceUserGesture: number;
  /** Popups already opened since that gesture. */
  popupsSinceGesture: number;
  /** The target matched an ad/tracker filter. */
  targetIsAd: boolean;
  /** User explicitly allowed popups for the opener site. */
  siteAllowsPopups: boolean;
  blockAdTargets: boolean;
}

export type PopupVerdict = { allow: true } | { allow: false; reason: BlockedPopup['reason'] };

/** A click or key press "pays" for exactly one popup within this window. */
export const GESTURE_WINDOW_MS = 1500;

/**
 * Popup policy:
 *  - popups without a recent user gesture are blocked (auto-opened ads, timers, onload)
 *  - one popup per gesture; a second one is the classic pop-under pattern
 *  - a popup whose target is a known ad/tracker endpoint is blocked even after a click (click hijacking)
 * Login, OAuth and payment windows are opened by a click and target first-class
 * services, so they pass all three rules.
 */
export function decidePopup(ctx: PopupContext): PopupVerdict {
  if (ctx.siteAllowsPopups) return { allow: true };
  if (ctx.msSinceUserGesture > GESTURE_WINDOW_MS) return { allow: false, reason: 'no-user-gesture' };
  if (ctx.blockAdTargets && ctx.targetIsAd) return { allow: false, reason: 'ad-target' };
  if (ctx.popupsSinceGesture >= 1) return { allow: false, reason: 'rate-limit' };
  return { allow: true };
}
