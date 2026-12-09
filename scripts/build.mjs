// Builds every bundle of the desktop app:
//   dist/main      – main process + filter compiler (esbuild, CommonJS)
//   dist/preload   – sandbox-compatible single-file preloads (esbuild)
//   dist/renderer  – React UI (Vite)
//   dist/e2e       – end-to-end test runner (only with --e2e)
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectLicenses, renderLicenses } from './third-party-licenses.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'apps', 'desktop');
const dist = join(app, 'dist');
const production = process.argv.includes('--production');
const withE2e = process.argv.includes('--e2e');
const started = Date.now();

rmSync(dist, { recursive: true, force: true });

const common = {
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node24',
  external: ['electron'],
  sourcemap: production ? false : 'linked',
  minify: production,
  legalComments: 'none',
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development') },
  outExtension: { '.js': '.cjs' },
};

// Every module the shipped bundles contain, for the licence file below (the test runner bundle is not shipped).
const bundledModules = new Set();
const shipped = (result) => {
  for (const input of Object.keys(result.metafile.inputs)) bundledModules.add(join(process.cwd(), input)); // metafile paths are relative to the working directory
};

await Promise.all([
  esbuild({ ...common, metafile: true, entryPoints: [join(app, 'src/main/main.ts'), join(app, 'src/main/filter-worker.ts')], outdir: join(dist, 'main') }).then(shipped),
  esbuild({ ...common, metafile: true, target: 'chrome140', entryPoints: [join(app, 'src/preload/content.ts'), join(app, 'src/preload/internal.ts')], outdir: join(dist, 'preload') }).then(shipped),
  // Named entries keep the output flat (dist/e2e/<name>.cjs) although the sources live in different folders;
  // the bundles locate preloads and renderer files relative to their own directory.
  withE2e
    ? esbuild({ ...common, entryPoints: { runner: join(root, 'tests/e2e/runner.ts'), firststart: join(root, 'tests/e2e/firststart.ts'), restart: join(root, 'tests/e2e/restart.ts'), onion: join(root, 'tests/e2e/onion.ts'), proxy: join(root, 'tests/e2e/proxy.ts'), faketor: join(root, 'tests/e2e/fake-tor.ts'), onionlive: join(root, 'tests/e2e/onion-live.ts'), live: join(root, 'tests/e2e/live.ts'), bench: join(root, 'tests/performance/bench.ts') }, outdir: join(dist, 'e2e') })
    : Promise.resolve(),
]);

// Assets that belong inside the application archive: the scriptlet library and, if a
// baseline was built (npm run baseline), its manifest. The baseline's data files stay outside.
mkdirSync(join(dist, 'assets'), { recursive: true });
copyFileSync(join(app, 'assets', 'scriptlets', 'resources.json'), join(dist, 'assets', 'scriptlets.json'));
// Cookie dialog rules of the pinned autoconsent version; the same package's code runs them (content preload).
copyFileSync(join(root, 'node_modules', '@duckduckgo', 'autoconsent', 'rules', 'compact-rules.json'), join(dist, 'assets', 'autoconsent-rules.json'));
const baselineManifest = join(app, 'baseline', 'manifest.json');
if (existsSync(baselineManifest)) copyFileSync(baselineManifest, join(dist, 'assets', 'baseline-manifest.json'));
else if (production) throw new Error('production build without filter baseline – run "npm run baseline" first');

await viteBuild({
  configFile: join(app, 'vite.config.mts'),
  mode: production ? 'production' : 'development',
  logLevel: 'warn',
  plugins: [
    {
      name: 'collect-bundled-modules',
      generateBundle(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue;
          for (const id of chunk.moduleIds ?? Object.keys(chunk.modules ?? {})) bundledModules.add(id);
        }
      },
    },
  ],
});

// MIT, BSD, ISC and MPL ask to keep the licence notices with every copy; the minified bundles drop them.
const packages = collectLicenses(bundledModules);
writeFileSync(join(dist, 'assets', 'THIRD_PARTY_LICENSES.txt'), renderLicenses(packages));
console.log(`third-party licences: ${packages.length} packages (${[...new Set(packages.map((p) => p.license))].sort().join(', ')})`);

console.log(`build finished in ${((Date.now() - started) / 1000).toFixed(1)} s${production ? ' (production)' : ''}`);
