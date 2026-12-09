import { webFrame } from 'electron';

/**
 * The cosmetic stylesheets this content script put into the frame (user origin, so the page can
 * neither read nor remove them). They are remembered so that `without()` can ask a question about
 * the page as the page itself would show it.
 */
export class UserStyles {
  private readonly sheets: { css: string; key: string }[] = [];
  /** `without()` re-parses every sheet twice; past this many calls it is no longer done. */
  private budget = 400;

  insert(css: string): void {
    if (!css) return;
    this.sheets.push({ css, key: webFrame.insertCSS(css, { cssOrigin: 'user' }) });
  }

  get empty(): boolean {
    return this.sheets.length === 0;
  }

  get exhausted(): boolean {
    return this.budget <= 0;
  }

  /**
   * Runs `fn` with our stylesheets taken out and puts them back before returning. Everything happens
   * in one synchronous run of script, and the browser does not render a frame in the middle of one:
   * the page is never shown without its filters. `fn` must be synchronous.
   */
  without<T>(fn: () => T): T {
    this.budget -= 1;
    for (const sheet of this.sheets) webFrame.removeInsertedCSS(sheet.key);
    try {
      return fn();
    } finally {
      for (const sheet of this.sheets) sheet.key = webFrame.insertCSS(sheet.css, { cssOrigin: 'user' });
    }
  }
}
