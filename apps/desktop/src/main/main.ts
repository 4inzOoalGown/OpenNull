import { app, dialog } from 'electron';
import { BRANDING } from '@browser/shared';
import { prepareApp, startBrowser } from './bootstrap.js';
import { hardenCommandLine } from './command-line.js';

// First of all: switches that would disable a protection are dropped (installed / portable program only).
const { refused } = hardenCommandLine(app.commandLine, app.isPackaged);

if (refused.length > 0) {
  // The sandbox / engine switches already took effect during process start: never run like this.
  const options = refused.map((n) => `--${n}`).join(' ');
  dialog.showErrorBox(
    BRANDING.productName,
    [
      `${BRANDING.productName} startet nicht mit ${options}: diese Option schaltet Schutzfunktionen ab.`,
      `${BRANDING.productName} does not start with ${options}: this option switches off protections.`,
    ].join('\n'),
  );
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  prepareApp();
  startBrowser().catch((error) => {
    console.error('[fatal] startup failed', error);
    app.exit(1);
  });
}
