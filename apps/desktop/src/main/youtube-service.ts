import {
  PatchHealth, YOUTUBE_MODULE_LIST_ID, YOUTUBE_PATCHES, activePatches, evaluateProbe, evaluateReport, isYouTubeHost, moduleRules, sanitizeProbe, sanitizeReport,
  type PlaybackReport,
} from '@browser/youtube-module';
import type { YouTubeModuleStatus } from '@browser/shared';
import type { Services } from './services.js';

const MAX_REPORTS = 50;

/**
 * Browser-side half of the YouTube compatibility module.
 *
 * - decides which patches are active (settings, dependencies, suspended ones) and hands their rules
 *   to the filter engine as one built-in, trusted list;
 * - receives what YouTube pages report, judges patch health from it and suspends a patch that
 *   keeps failing (the engine is recompiled without it – the plain filter lists stay in force);
 * - keeps the optional diagnostics: in memory only, never from private windows, gone on exit.
 */
export class YouTubeService {
  readonly health = new PatchHealth();
  private reports: PlaybackReport[] = [];
  /** Counts for the lifetime of this session, shown in the diagnostics. */
  private totals = { pages: 0, adsReachedPlayer: 0, enforcementMessages: 0, playerErrors: 0 };

  /** `testing` lets the end-to-end tests point the module at a local stand-in for YouTube. */
  constructor(private readonly services: Services, private readonly testing: { hosts: string[]; rewrite: (rule: string) => string } | null = null) {}

  isYouTubeHost(host: string): boolean {
    return isYouTubeHost(host, this.testing?.hosts);
  }

  private moduleSettings(): { enabled: boolean; disabledPatches: readonly string[] } {
    const settings = this.services.settings.get();
    // The module is part of ad blocking: switched off with it.
    return { enabled: settings.youtube.module && settings.adblock.enabled, disabledPatches: settings.youtube.disabledPatches };
  }

  /** Built-in lists for the filter compiler. */
  builtinLists(): { id: string; text: string }[] {
    const text = moduleRules(this.moduleSettings(), this.health.suspended, this.testing?.rewrite);
    return text ? [{ id: YOUTUBE_MODULE_LIST_ID, text }] : [];
  }

  isPatchActive(id: string): boolean {
    return activePatches(this.moduleSettings(), this.health.suspended).some((p) => p.id === id);
  }

  private judge(results: ReturnType<typeof evaluateProbe>, clientVersion: string | null): void {
    const suspended = this.health.record(results, clientVersion, activePatches(this.moduleSettings(), this.health.suspended));
    if (suspended.length > 0) {
      console.warn(`[youtube] patch suspended after repeated failures: ${suspended.join(', ')}`);
      // Recompile without the suspended rules; the general lists keep working meanwhile.
      this.services.adblock.onSettingsChanged();
    }
    this.services.windows.broadcast('youtube-status', this.status());
  }

  /** Page data read right after the player configuration is available. */
  onProbe(input: unknown): void {
    const probe = sanitizeProbe(input);
    this.judge(evaluateProbe(probe), probe.clientVersion);
  }

  /** One finished observation of a video. `keep` is false for private windows and when diagnostics are off. */
  onReport(input: unknown, keep: boolean): void {
    const report = sanitizeReport(input);
    this.totals.pages += 1;
    if (report.adShownMs > 0 || report.adsSkipped > 0) this.totals.adsReachedPlayer += 1;
    if (report.enforcementMessage) this.totals.enforcementMessages += 1;
    if (report.playerError) this.totals.playerErrors += 1;
    if (keep && this.services.settings.get().youtube.diagnostics) {
      this.reports.unshift(report);
      if (this.reports.length > MAX_REPORTS) this.reports.length = MAX_REPORTS;
    }
    this.judge(evaluateReport(report), report.clientVersion);
  }

  /** The user changed the module settings: a patch that was switched back on gets a fresh start. */
  onSettingsChanged(previouslyDisabled: readonly string[]): void {
    const now = new Set(this.services.settings.get().youtube.disabledPatches);
    for (const id of previouslyDisabled) if (!now.has(id)) this.health.reset(id);
    if (!this.services.settings.get().youtube.diagnostics) this.reports = [];
  }

  resetPatch(id: string): void {
    this.health.reset(id);
    this.services.adblock.onSettingsChanged();
    this.services.windows.broadcast('youtube-status', this.status());
  }

  clearReports(): void {
    this.reports = [];
    this.totals = { pages: 0, adsReachedPlayer: 0, enforcementMessages: 0, playerErrors: 0 };
    this.services.windows.broadcast('youtube-status', this.status());
  }

  status(): YouTubeModuleStatus {
    const settings = this.services.settings.get();
    const states = new Map(this.health.status(this.moduleSettings()).map((s) => [s.id, s]));
    return {
      enabled: settings.youtube.module,
      adblockEnabled: settings.adblock.enabled,
      diagnostics: settings.youtube.diagnostics,
      clientVersion: this.health.clientVersion,
      totals: { ...this.totals },
      patches: YOUTUBE_PATCHES.map((patch) => {
        const s = states.get(patch.id)!;
        return {
          id: patch.id, title: patch.title, description: patch.description, affects: patch.affects, kind: patch.kind, preventive: patch.preventive,
          conditions: patch.conditions, dependsOn: [...patch.dependsOn], security: patch.security, sideEffects: patch.sideEffects, testStatus: patch.testStatus,
          verifiedFrom: patch.clientVersions.verifiedFrom, verifiedTo: patch.clientVersions.verifiedTo,
          state: s.state, compatibility: s.compatibility, passes: s.passes, failures: s.failures, lastFailed: s.lastFailed,
        };
      }),
      reports: settings.youtube.diagnostics ? this.reports.slice(0, MAX_REPORTS) : [],
    };
  }
}
