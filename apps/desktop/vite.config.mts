import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: join(here, 'src/renderer'),
  // Relative URLs so the bundle works on every internal host (scheme://settings/, scheme://chrome/, …).
  base: './',
  plugins: [react()],
  build: {
    outDir: join(here, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: false,
    // The internal CSP forbids inline scripts.
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { chrome: join(here, 'src/renderer/chrome.html'), page: join(here, 'src/renderer/page.html') },
    },
  },
});
