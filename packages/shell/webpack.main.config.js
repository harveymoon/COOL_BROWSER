const CopyWebpackPlugin = require('copy-webpack-plugin')

module.exports = {
  entry: './index.js',
  // Native modules and their direct loaders must be resolved at runtime,
  // not bundled — otherwise __dirname inside the binding loader points
  // into .webpack/ and the .node file can't be found.
  externals: {
    'better-sqlite3': 'commonjs2 better-sqlite3',
    bindings: 'commonjs2 bindings',
    // cr-sqlite is a loadable SQLite extension (.dylib/.so/.dll). Its
    // `extensionPath` is computed from __dirname, so it must resolve from the
    // real node_modules at runtime rather than be bundled into .webpack/.
    '@vlcn.io/crsqlite': 'commonjs2 @vlcn.io/crsqlite',
    // mDNS peer discovery — multicast-dns under the hood uses dynamic requires.
    'bonjour-service': 'commonjs2 bonjour-service',
    // Fastify uses dynamic requires (avvio, find-my-way) that webpack can't statically analyze.
    fastify: 'commonjs2 fastify',
    '@fastify/websocket': 'commonjs2 @fastify/websocket',
    '@fastify/static': 'commonjs2 @fastify/static',
    '@fastify/cors': 'commonjs2 @fastify/cors',
    // Transformers.js pulls onnxruntime-node which loads a .node binary
    // via a dynamic require — webpack can't bundle native binaries.
    // Leave the entire chain external so it resolves at runtime.
    '@xenova/transformers': 'commonjs2 @xenova/transformers',
    'onnxruntime-node': 'commonjs2 onnxruntime-node',
    sharp: 'commonjs2 sharp',
    // Adblocker pulls tldts + filter-engine modules whose internal
    // dynamic requires aren't friendly to webpack; resolving at
    // runtime side-steps the issue entirely.
    '@ghostery/adblocker-electron': 'commonjs2 @ghostery/adblocker-electron',
    '@ghostery/adblocker': 'commonjs2 @ghostery/adblocker',
  },
  module: {
    rules: [],
  },
  resolve: {
    extensions: ['.js', '.ts', '.jsx', '.tsx', '.css', '.json'],
  },
  plugins: [
    new CopyWebpackPlugin({
      patterns: [
        require.resolve('electron-chrome-extensions/preload'),
        require.resolve('electron-chrome-web-store/preload'),
      ],
    }),
  ],
}
