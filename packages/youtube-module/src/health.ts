import type { PlaybackReport, PlayerProbe } from './diagnostics.js';
import { YOUTUBE_PATCHES, patchCompatibility, type PatchCompatibility, type YouTubePatch } from './patches.js';

/**
 * Health of the patches, judged from what real pages report.
 *
 * Every patch names the checks that show whether it does its job. A check that
 * fails repeatedly suspends the patch for the rest of the session ("rollback to
 * the plain filter engine") – a patch that visibly does not work must not stay
 * in the way, and the user is told instead of being left with a broken player.
 * Suspension is deliberately not permanent: YouTube changes often, and the next
 * start tries again.
 */

export type CheckResult = 'pass' | 'fail' | 'not-applicable';

/** Checks on the page data that is available right away. */
export function evaluateProbe(probe: PlayerProbe): Record<string, CheckResult> {
  return {
    'initial-ad-keys-absent': probe.initialAdKeys.length === 0 ? 'pass' : 'fail',
    'player-ad-keys-absent': probe.playerAdKeys.length === 0 ? 'pass' : 'fail',
  };
}

/** Checks that need a finished observation of one video. */
export function evaluateReport(report: PlaybackReport): Record<string, CheckResult> {
  const watched = report.observedMs >= 8000;
  return {
    ...evaluateProbe(report),
    'no-ad-reached-player': report.adShownMs === 0 && report.adsSkipped === 0 ? 'pass' : 'fail',
    'no-enforcement-message': report.enforcementMessage ? 'fail' : 'pass',
    'no-player-error': report.playerError ? 'fail' : 'pass',
    // Only meaningful when the page was watched long enough and the player existed.
    'playback-started': !watched || report.playerSeenAt === null ? 'not-applicable' : report.firstFrameAt !== null || report.playedSeconds > 0 ? 'pass' : 'fail',
  };
}

export type PatchState = 'active' | 'disabled' | 'suspended' | 'inactive-dependency' | 'incompatible';

export interface PatchStatus {
  id: string;
  state: PatchState;
  compatibility: PatchCompatibility;
  passes: number;
  failures: number;
  /** Failed checks seen most recently. */
  lastFailed: string[];
}

/** Consecutive failing observations after which a patch is suspended. */
export const SUSPEND_AFTER = 3;

interface Counter {
  passes: number;
  failures: number;
  consecutive: number;
  lastFailed: string[];
}

/** Session-scoped bookkeeping. Pure state machine: no timers, no I/O. */
export class PatchHealth {
  private readonly counters = new Map<string, Counter>();
  private readonly suspendedIds = new Set<string>();
  /** Most recent client version seen on a page. */
  clientVersion: string | null = null;

  get suspended(): ReadonlySet<string> {
    return this.suspendedIds;
  }

  /**
   * Feeds check results. Returns the ids of patches that were suspended by this call
   * (the caller recompiles the rules without them).
   * Patches of kind "diagnostic" only observe – they are never suspended.
   */
  record(results: Record<string, CheckResult>, clientVersion: string | null, active: readonly YouTubePatch[]): string[] {
    if (clientVersion) this.clientVersion = clientVersion;
    const newlySuspended: string[] = [];
    for (const patch of active) {
      const relevant = patch.healthChecks.map((id) => [id, results[id]] as const).filter(([, r]) => r === 'pass' || r === 'fail');
      if (relevant.length === 0) continue;
      const counter = this.counters.get(patch.id) ?? { passes: 0, failures: 0, consecutive: 0, lastFailed: [] };
      const failed = relevant.filter(([, r]) => r === 'fail').map(([id]) => id);
      if (failed.length === 0) {
        counter.passes += 1;
        counter.consecutive = 0;
        counter.lastFailed = [];
      } else {
        counter.failures += 1;
        counter.consecutive += 1;
        counter.lastFailed = failed;
        if (patch.kind === 'rules' && counter.consecutive >= SUSPEND_AFTER && !this.suspendedIds.has(patch.id)) {
          this.suspendedIds.add(patch.id);
          newlySuspended.push(patch.id);
        }
      }
      this.counters.set(patch.id, counter);
    }
    return newlySuspended;
  }

  /** The user switched a patch back on: forget its failures and try again. */
  reset(id?: string): void {
    if (id === undefined) {
      this.counters.clear();
      this.suspendedIds.clear();
      return;
    }
    this.counters.delete(id);
    this.suspendedIds.delete(id);
  }

  status(settings: { enabled: boolean; disabledPatches: readonly string[] }): PatchStatus[] {
    const disabled = new Set(settings.disabledPatches);
    const running = new Set<string>();
    return YOUTUBE_PATCHES.map((patch) => {
      const counter = this.counters.get(patch.id);
      const compatibility = patchCompatibility(patch, this.clientVersion);
      let state: PatchState = 'active';
      if (!settings.enabled || disabled.has(patch.id)) state = 'disabled';
      else if (compatibility === 'incompatible') state = 'incompatible';
      else if (this.suspendedIds.has(patch.id)) state = 'suspended';
      else if (!patch.dependsOn.every((id) => running.has(id))) state = 'inactive-dependency';
      if (state === 'active') running.add(patch.id);
      return { id: patch.id, state, compatibility, passes: counter?.passes ?? 0, failures: counter?.failures ?? 0, lastFailed: counter?.lastFailed ?? [] };
    });
  }
}
