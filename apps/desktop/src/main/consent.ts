import { readFileSync } from 'node:fs';
import { ipcMain } from 'electron';
import { filterCompactRules, type CompactCMPRuleset, type IndexedCMPRuleset } from '@duckduckgo/autoconsent';
import { IPC_CONTENT_CONSENT_REPORT, IPC_CONTENT_CONSENT_RULES, hostnameOf, isHttpUrl, type CookieBannerResult, type Settings, type SiteSettings } from '@browser/shared';
import type { Services } from './services.js';
import type { Tab } from './tab.js';

/**
 * Cookie dialogs (DuckDuckGo autoconsent, rules shipped with the application).
 *
 * The content script runs the rules in the page; this side decides where they run, hands out the
 * rules for the calling frame and keeps what the script reports for the shield menu. Only "reject"
 * is ever asked for: the script is configured with autoAction 'optOut' and without the heuristic
 * mode, so it never clicks a button merely because it is the only one.
 */

/** Whether the content script of a frame of `tab` on `host` answers cookie dialogs. */
export function consentWanted(settings: Settings, site: SiteSettings, tab: Tab): boolean {
  if (!settings.privacy.rejectCookieBanners || site.cookieBanners === false) return false;
  // "Display only": no JavaScript and no cookies, so there is no dialog to answer and no answer could be kept.
  return !(tab.window.scope === 'onion' && settings.onion.strict);
}

export class ConsentRules {
  private rules: IndexedCMPRuleset | null = null;
  private failed = false;
  /** The common case (no site-specific rule matches) – built once instead of per page. */
  private genericOnly: CompactCMPRuleset | null = null;

  constructor(private readonly path: string) {}

  private load(): IndexedCMPRuleset | null {
    if (this.rules || this.failed) return this.rules;
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as IndexedCMPRuleset;
      if (parsed.v !== 1 || !Array.isArray(parsed.r) || !Array.isArray(parsed.s) || typeof parsed.index !== 'object') throw new Error('unexpected format');
      this.rules = parsed;
    } catch (error) {
      // Without rules nothing is answered; filter lists may still hide the dialogs.
      this.failed = true;
      console.error('[consent] rules not loaded', error);
    }
    return this.rules;
  }

  forFrame(url: string, mainFrame: boolean): CompactCMPRuleset | null {
    const rules = this.load();
    if (!rules) return null;
    const filtered = filterCompactRules(rules, { url, mainFrame });
    if (!mainFrame) return filtered;
    const genericCount = rules.index.genericRuleRange[1] - rules.index.genericRuleRange[0];
    if (filtered.r.length !== genericCount) return filtered;
    this.genericOnly ??= filtered;
    return this.genericOnly;
  }

  get ruleCount(): number {
    return this.load()?.r.length ?? 0;
  }
}

const RESULT_STATES: Record<string, CookieBannerResult['state'] | undefined> = { popupFound: 'found', optOutResult: undefined, autoconsentDone: 'rejected' };

export function installConsentIpc(services: Services, rules: ConsentRules): void {
  ipcMain.handle(IPC_CONTENT_CONSENT_RULES, (event): CompactCMPRuleset | null => {
    const tab = services.windows.tabByWebContentsId(event.sender.id);
    const frame = event.senderFrame;
    if (!tab || tab.kind !== 'web' || !frame || !isHttpUrl(frame.url)) return null;
    const mainFrame = frame === event.sender.mainFrame;
    const pageHost = hostnameOf(mainFrame ? frame.url : tab.pageContext.pageUrl || frame.url);
    if (!consentWanted(services.settings.get(), services.siteSettings.get(pageHost), tab)) return null;
    return rules.forFrame(frame.url, mainFrame);
  });

  const budget = new Map<number, { windowStart: number; count: number }>();
  ipcMain.on(IPC_CONTENT_CONSENT_REPORT, (event, report: unknown) => {
    const tab = services.windows.tabByWebContentsId(event.sender.id);
    const frame = event.senderFrame;
    if (!tab || tab.kind !== 'web' || !frame || !isHttpUrl(frame.url)) return;
    const now = Date.now();
    const used = budget.get(event.sender.id) ?? { windowStart: now, count: 0 };
    if (now - used.windowStart > 60_000) {
      used.windowStart = now;
      used.count = 0;
    }
    used.count += 1;
    if (budget.size > 500) budget.clear();
    budget.set(event.sender.id, used);
    if (used.count > 60) return;

    const r = (typeof report === 'object' && report !== null ? report : {}) as Record<string, unknown>;
    if (typeof r.type !== 'string' || !Object.hasOwn(RESULT_STATES, r.type)) return;
    if (typeof r.cmp !== 'string' || !/^[\w .:/-]{1,80}$/.test(r.cmp)) return;
    // A rule that can only hide its dialog ("cosmetic") reports done as well – nothing was rejected there.
    const state = r.type === 'optOutResult' ? (r.result === true ? null : 'failed') : r.type === 'autoconsentDone' && r.isCosmetic === true ? 'hidden' : RESULT_STATES[r.type];
    // A successful opt-out step is followed by "autoconsentDone" unless the rule is an intermediate one.
    if (!state) return;
    tab.noteCookieBanner({ cmp: r.cmp, state });
  });
}
