/**
 * Applies procedural cosmetic rules (:has-text, :upward, :remove, …) that plain
 * CSS cannot express. The rule format and the evaluator belong to the Ghostery
 * engine; another engine would bring its own version of this file.
 *
 * Cost control: rules are host-specific (usually a handful per site), runs are
 * throttled, and the interval backs off automatically when a run is slow.
 */
import { handlePseudoDirective, querySelectorAll, type AST } from '@ghostery/adblocker-extended-selectors';

interface ExtendedRule {
  ast: AST;
  attribute?: string;
  directive?: AST;
}

const MAX_RUNS = 200;

function isRule(value: unknown): value is ExtendedRule {
  return typeof value === 'object' && value !== null && typeof (value as ExtendedRule).ast === 'object' && (value as ExtendedRule).ast !== null;
}

export function startExtendedRules(input: unknown[]): void {
  const rules = input.filter(isRule);
  if (rules.length === 0) return;
  let interval = 300;
  let runs = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let observer: MutationObserver | null = null;

  const run = () => {
    timer = null;
    const root = document.documentElement;
    if (!root) return;
    runs += 1;
    const started = performance.now();
    for (const rule of rules) {
      let elements: Element[];
      try {
        elements = querySelectorAll(root, rule.ast);
      } catch {
        continue;
      }
      for (const element of elements) {
        if (rule.directive) handlePseudoDirective(element, rule.directive);
        // The matching "[attribute] { … }" style rule arrives with the normal stylesheet.
        else if (rule.attribute && !element.hasAttribute(rule.attribute)) element.setAttribute(rule.attribute, '');
      }
    }
    const cost = performance.now() - started;
    if (cost > 30) interval = Math.min(interval * 2, 5000);
    if (runs >= MAX_RUNS) observer?.disconnect();
  };
  const schedule = () => {
    if (timer === null && runs < MAX_RUNS) timer = setTimeout(run, interval);
  };
  const start = () => {
    run();
    observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  window.addEventListener('pagehide', () => observer?.disconnect(), { once: true });
}
