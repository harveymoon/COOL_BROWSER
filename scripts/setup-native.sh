#!/usr/bin/env bash
# Restore the native artifacts that `yarn install` clobbers on this machine:
#   1. better-sqlite3 — reinstalls prebuild for the node ABI, but the app runs
#      under Electron's ABI, so it must be rebuilt against Electron headers.
#   2. @vlcn.io/crsqlite — its install script is broken on node >= 22 (uses the
#      old `assert { type: 'json' }` import syntax), so the prebuilt .dylib is
#      never downloaded. We fetch it directly from the official release.
#
# Run this once after every `yarn install`. Adjust ELECTRON_VERSION / arch when
# upgrading Electron.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ELECTRON_VERSION="${ELECTRON_VERSION:-37.1.0}"
CRSQLITE_VERSION="${CRSQLITE_VERSION:-0.16.3}"

# Map uname -m to the names used by each project's release artifacts.
case "$(uname -m)" in
  arm64|aarch64) GYP_ARCH="arm64"; CRSQLITE_ARCH="aarch64" ;;
  x86_64)        GYP_ARCH="x64";   CRSQLITE_ARCH="x86_64"  ;;
  *) echo "unsupported arch: $(uname -m)" >&2; exit 1 ;;
esac

echo "==> Rebuilding better-sqlite3 against Electron ${ELECTRON_VERSION} (${GYP_ARCH})"
rm -rf "$ROOT/node_modules/better-sqlite3/build"
( cd "$ROOT/node_modules/better-sqlite3" \
  && HOME="$HOME/.electron-gyp" "$ROOT/node_modules/.bin/node-gyp" rebuild --release \
       --target="$ELECTRON_VERSION" --arch="$GYP_ARCH" \
       --dist-url=https://electronjs.org/headers )

echo "==> Downloading cr-sqlite ${CRSQLITE_VERSION} loadable extension (${CRSQLITE_ARCH})"
CRDIR="$ROOT/node_modules/@vlcn.io/crsqlite/dist"
mkdir -p "$CRDIR"
curl -sSL -o "$CRDIR/crsqlite.zip" \
  "https://github.com/vlcn-io/cr-sqlite/releases/download/v${CRSQLITE_VERSION}/crsqlite-darwin-${CRSQLITE_ARCH}.zip"
( cd "$CRDIR" && unzip -o crsqlite.zip >/dev/null && rm -f crsqlite.zip )

echo "==> Native artifacts restored. better_sqlite3.node + crsqlite.dylib are in place."
