const CopyWebpackPlugin = require('copy-webpack-plugin')

module.exports = {
  entry: './index.js',
  // Native modules and their direct loaders must be resolved at runtime,
  // not bundled — otherwise __dirname inside the binding loader points
  // into .webpack/ and the .node file can't be found.
  externals: {
    'better-sqlite3': 'commonjs2 better-sqlite3',
    bindings: 'commonjs2 bindings',
    // Fastify uses dynamic requires (avvio, find-my-way) that webpack can't statically analyze.
    fastify: 'commonjs2 fastify',
    '@fastify/websocket': 'commonjs2 @fastify/websocket',
    '@fastify/static': 'commonjs2 @fastify/static',
    '@fastify/cors': 'commonjs2 @fastify/cors',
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
