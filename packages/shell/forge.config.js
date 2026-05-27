module.exports = {
  packagerConfig: {
    name: 'cool',
    icon: '../../build/icon',
    asar: true,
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
