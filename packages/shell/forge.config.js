const path = require('node:path')
const fs = require('node:fs')

// Webpack externals that the bundled main.js will `require()` at
// runtime. The WebpackPlugin creates an empty node_modules in the
// build dir; we copy these in via the afterCopy hook below so the
// packaged app can resolve them. Keep in sync with webpack.main.config.js.
const RUNTIME_EXTERNALS = [
  'better-sqlite3',
  'bindings',
  'fastify',
  '@fastify/websocket',
  '@fastify/static',
  '@fastify/cors',
  '@xenova/transformers',
  'onnxruntime-node',
  'sharp',
  '@ghostery/adblocker-electron',
  '@ghostery/adblocker',
  // LAN sync: cr-sqlite loadable extension + mDNS discovery.
  '@vlcn.io/crsqlite',
  'bonjour-service',
]

// Walk node_modules from `startDir` upward to find a hoisted dep
// (yarn workspaces install everything at the repo root, not in the
// shell's own node_modules).
function resolveHoisted(name, startDir) {
  let dir = startDir
  while (true) {
    const candidate = path.join(dir, 'node_modules', name)
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

// Recursively copy a package's dependencies too (so better-sqlite3
// brings `bindings`, fastify brings `avvio` + `find-my-way`, etc.).
function copyDepTree(name, srcStart, destNodeModules, seen) {
  if (seen.has(name)) return
  seen.add(name)
  const src = resolveHoisted(name, srcStart)
  if (!src) {
    console.warn(`[forge] external "${name}" not found under ${srcStart}`)
    return
  }
  const dest = path.join(destNodeModules, name)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  if (!fs.existsSync(dest)) {
    fs.cpSync(src, dest, { recursive: true, dereference: true })
  }
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'))
    for (const dep of Object.keys(pj.dependencies || {})) {
      copyDepTree(dep, src, destNodeModules, seen)
    }
  } catch (e) {
    /* skip */
  }
}

module.exports = {
  packagerConfig: {
    name: 'cool',
    executableName: 'cool',
    appBundleId: 'com.cool.browser',
    appCategoryType: 'public.app-category.productivity',
    icon: '../../build/icon',
    // Native binaries can't be dlopen'd from inside an asar archive, so unpack
    // every native addon (*.node) and loadable library (cr-sqlite's *.dylib /
    // *.so / *.dll) to app.asar.unpacked. The require()/__dirname paths stay
    // identical — Electron transparently redirects unpacked files.
    asar: { unpack: '**/*.{node,dylib,so,dll}' },
    extraResource: ['browser/ui', '../../build/icon.png'],
    // Windows resource metadata. Without these, packaged cool.exe still
    // surfaces "Electron" in Task Manager's Description column, in
    // File Explorer right-click → Properties → Details, and anywhere
    // Windows reads VERSIONINFO (e.g. some window managers, automation
    // tools, jump-list grouping fallbacks). The runtime `app.setName`
    // and `setAppUserModelId` calls don't touch the embedded resource —
    // only electron-packager does, via win32metadata at make time.
    win32metadata: {
      CompanyName: 'cool',
      FileDescription: 'cool — graph-native browser',
      ProductName: 'cool',
      InternalName: 'cool',
      OriginalFilename: 'cool.exe',
    },
    // Copy webpack externals (native modules + fastify dynamic-require
    // friends) into the packaged app's node_modules. WebpackPlugin
    // leaves node_modules empty; electron-packager doesn't run an
    // install. Without this the packaged build crashes on first
    // `require('better-sqlite3')`. The auto-unpack-natives plugin then
    // pulls the .node binaries OUT of asar into asar.unpacked so
    // Electron can dlopen them.
    afterCopy: [
      (buildPath, electronVersion, platform, arch, done) => {
        try {
          const projectRoot = path.resolve(__dirname, '..', '..')
          const destNm = path.join(buildPath, 'node_modules')
          fs.mkdirSync(destNm, { recursive: true })
          const seen = new Set()
          for (const name of RUNTIME_EXTERNALS) {
            copyDepTree(name, projectRoot, destNm, seen)
          }
          console.log(`[forge] copied ${seen.size} externals + transitives into ${destNm}`)

          // Copy the built graph UI alongside app.asar so the API host can
          // serve it from <resourcesPath>/ui-graph/. Without this the
          // Fastify static plugin's existsSync() check fails and every
          // /ui/* request 404s — including the chrome's URL-bar overlay.
          // Keep in sync with the packaged-path resolution in main.js
          // (search for `pickPath` + `ui-graph`).
          const graphDistSrc = path.resolve(projectRoot, 'packages', 'ui-graph', 'dist')
          if (fs.existsSync(graphDistSrc)) {
            const graphDistDest = path.resolve(buildPath, '..', 'ui-graph')
            fs.mkdirSync(path.dirname(graphDistDest), { recursive: true })
            fs.cpSync(graphDistSrc, graphDistDest, { recursive: true, dereference: true })
            console.log(`[forge] copied ui-graph/dist → ${graphDistDest}`)
          } else {
            console.warn(
              `[forge] ui-graph/dist not found at ${graphDistSrc} — graph UI will 404 in packaged build. Run \`yarn build:ui-graph\` first.`,
            )
          }

          done()
        } catch (err) {
          done(err)
        }
      },
    ],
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
    // Walks the dep tree at package time and pulls any native modules
    // (better-sqlite3, sharp, onnxruntime-node, etc.) OUT of app.asar
    // into resources/app.asar.unpacked/. Electron can't load .node
    // binaries from inside the compressed asar; without this plugin
    // packaged builds crash on first require with
    // "Cannot find module 'better-sqlite3'".
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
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
