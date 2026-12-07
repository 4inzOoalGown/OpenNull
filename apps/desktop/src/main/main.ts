import { app } from 'electron';
import { prepareApp, startBrowser } from './bootstrap.js';

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  prepareApp();
  startBrowser().catch((error) => {
    console.error('[fatal] startup failed', error);
    app.exit(1);
  });
}
