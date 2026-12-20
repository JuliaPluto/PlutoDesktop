import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { PublisherGitHub } from '@electron-forge/publisher-github';
import { WebpackPlugin } from '@electron-forge/plugin-webpack';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

import { mainConfig } from './webpack.main.config';
import { rendererConfig } from './webpack.renderer.config';
import generateAssets from './scripts/generateAssets.js';
import fixSquirrelReleases from './scripts/fixSquirrelReleases.js';

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    // PlutoDesktop.exe, not the default "Pluto.jl Desktop.exe": Squirrel's
    // delta updates fail on any changed file with a space in its name
    // (https://github.com/Squirrel/Squirrel.Windows/issues/1898), and the exe
    // changes in every build. Renamed in 1.1.1-build002. Don't change it again:
    // existing installs' shortcuts, .jl associations and taskbar pins point at
    // the exe by name.
    executableName: 'PlutoDesktop',
    // App icon embedded in the executable (Windows .ico, macOS .icns; the
    // extension is picked per platform). Without this the exe keeps Electron's
    // default icon, which Windows then shows in the Start menu, taskbar,
    // desktop shortcut and for associated .jl files (which use `<exe>,0`).
    icon: './assets/icon',
    extraResource: [
      // Julia + the pre-instantiated Pluto depot, ends up at
      // <resources>/generated_assets (see GENERATED_ASSETS_PATH in src/paths.ts).
      './generated_assets',
      // Static assets (run_pluto.jl, env_for_julia, icons, ...), ends up at
      // <resources>/assets (see RESOURCES_PATH in src/paths.ts).
      './assets',
    ],
    // Stage the package directly in out/ instead of in %TEMP% followed by a
    // directory rename. @electron/packager 20 (Forge 8) renames with a bare
    // fs.rename and no retry, which fails with EPERM on Windows when antivirus
    // is still scanning the freshly copied ~600 MB sysimage.
    tmpdir: false,
  },
  rebuildConfig: {},
  hooks: {
    generateAssets: generateAssets,
    // Rewrites RELEASES so delta updates work through update.electronjs.org.
    postMake: fixSquirrelReleases,
  },
  makers: [
    new MakerSquirrel({
      // Fixed name (instead of the default, which includes the version) so that
      // https://github.com/JuliaPluto/PlutoDesktop/releases/latest/download/PlutoSetup.exe
      // is a permanent download link.
      setupExe: 'PlutoSetup.exe',
      setupIcon: './assets/icon.ico',
      // Shown in Windows "Apps & features"; must be a URL, not a local path.
      iconUrl:
        'https://raw.githubusercontent.com/JuliaPluto/PlutoDesktop/main/assets/icon.ico',
      // Diff against the latest release to also produce a -delta.nupkg. This
      // needs the postMake hook (scripts/fixSquirrelReleases.js): without it,
      // update.electronjs.org can't serve the multi-line RELEASES file.
      remoteReleases:
        'https://github.com/JuliaPluto/PlutoDesktop/releases/latest/download',
    }),
    new MakerZIP({}, ['darwin']),
    // Without an explicit icon the Linux installers fall back to the installer
    // tool's default (Electron) icon.
    new MakerRpm({ options: { icon: './assets/icon.png' } }),
    new MakerDeb({ options: { icon: './assets/icon.png' } }),
  ],
  publishers: [
    new PublisherGitHub({
      repository: {
        owner: 'JuliaPluto',
        name: 'PlutoDesktop',
      },
      // Draft or prerelease-flagged releases are invisible to
      // update.electronjs.org and to the /releases/latest download link.
      draft: false,
      prerelease: false,
      generateReleaseNotes: true,
    }),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new WebpackPlugin({
      // default port 3000 is popular and often taken by other dev servers
      port: 3010,
      mainConfig,
      renderer: {
        config: rendererConfig,
        entryPoints: [
          {
            html: './src/index.html',
            js: './src/renderer.ts',
            name: 'main_window',
            preload: {
              js: './src/preload.ts',
            },
          },
        ],
      },
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
