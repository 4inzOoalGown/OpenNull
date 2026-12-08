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
  files: ['dist/main/**', 'dist/preload/**', 'dist/renderer/**', 'package.json', '!**/*.map'],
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
