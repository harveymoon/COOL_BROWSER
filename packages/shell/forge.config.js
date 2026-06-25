module.exports = {
  packagerConfig: {
    name: 'cool',
    icon: '../../build/icon',
    // Native binaries can't be dlopen'd from inside an asar archive, so unpack
    // every native addon (*.node) and loadable library (cr-sqlite's *.dylib /
    // *.so / *.dll) to app.asar.unpacked. The require()/__dirname paths stay
    // identical — Electron transparently redirects unpacked files.
    asar: { unpack: '**/*.{node,dylib,so,dll}' },
    extraResource: ['browser/ui', '../../build/icon.png'],
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin', 'win32'],
    },
    {
      name: '@electron-forge/maker-dmg',
      platforms: ['darwin'],
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-webpack',
      config: {
        mainConfig: './webpack.main.config.js',
        renderer: {
          config: './webpack.renderer.config.js',
          entryPoints: [
            {
              name: 'browser',
              preload: {
                js: './preload.ts',
              },
            },
          ],
        },
        devServer: {
          // Silence the noisy ws://0.0.0.0:3000/ws HMR-client spam in the
          // chrome UI's console. We don't HMR the preload anyway — restart
          // with `yarn start` to pick up changes. `client: false` removes the
          // HMR runtime entirely; `webSocketURL: false` is not a valid schema
          // value for webpack-dev-server.
          hot: false,
          liveReload: false,
          client: false,
        },
      },
    },
  ].filter(Boolean),
}
