/**
 * Packaging configuration. The application bundles all JavaScript with esbuild /
 * Vite, so only dist/ is shipped – no node_modules at runtime.
 *
 * Branding (name, ids) comes from package.json and packages/shared/src/branding.ts.
 * Builds are NOT code signed: there is no signing certificate yet (see docs/SECURITY.md).
 */
const pkg = require('./package.json');

module.exports = {
  appId: 'org.opennull.browser',
  productName: pkg.productName,
  copyright: 'OpenNull contributors',
  directories: { output: '../../release', buildResources: 'build' },
  // dist/assets holds the verified scriptlet library and the baseline manifest; both must sit inside the
  // archive (covered by its integrity check) – src/main/paths.ts looks for them there.
  files: ['dist/main/**', 'dist/preload/**', 'dist/renderer/**', 'dist/assets/**', 'package.json', '!**/*.map'],
  // The filter baseline's data (lists and compiled engines, verified against the manifest) is too large for the
  // archive: <install dir>/resources/baseline. Without it the browser has no protection until lists are downloaded.
  extraResources: [
    { from: 'baseline', to: 'baseline', filter: ['manifest.json', 'engine-*.bin', 'lists/*.txt.gz'] },
    // GPL-3.0 section 4 and the licences of the shipped components: the texts travel with every package.
    { from: '../../LICENSE', to: 'licenses/LICENSE.txt' },
    { from: '../../THIRD_PARTY_NOTICES.md', to: 'licenses/THIRD_PARTY_NOTICES.md' },
    // Written by scripts/build.mjs: full notices of the npm packages inside the bundles.
    { from: 'dist/assets/THIRD_PARTY_LICENSES.txt', to: 'licenses/THIRD_PARTY_LICENSES.txt' },
    // OpenNull Onion: the official Tor Expert Bundle (tor.exe, geoip, licences), fetched and
    // hash-checked by scripts/fetch-tor.mjs.
    { from: 'vendor/tor', to: 'tor', filter: ['tor/tor.exe', 'data/geoip', 'data/geoip6', 'docs/*.txt', 'BUNDLE.json'] },
  ],
  asar: true,
  compression: 'normal',
  npmRebuild: false,
  publish: null,
  // Hardening of the Electron runtime itself.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }],
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: false,
    artifactName: '${productName}-${version}-${arch}-setup.${ext}',
  },
  portable: { artifactName: '${productName}-${version}-${arch}-portable.${ext}' },
  // Prepared for later; not built or tested yet.
  linux: { target: ['AppImage', 'deb'], category: 'Network;WebBrowser', artifactName: '${productName}-${version}-${arch}.${ext}' },
  mac: { target: ['dmg'], category: 'public.app-category.productivity', hardenedRuntime: true },
};
