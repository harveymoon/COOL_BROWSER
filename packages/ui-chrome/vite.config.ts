import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// Bundle into the shell's chrome-extension UI directory.
// The shell's main process loads chrome-extension://<webui-id>/index.html.
const OUT_DIR = resolve(__dirname, '../shell/browser/ui')

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: OUT_DIR,
    emptyOutDir: false, // preserve manifest.json + new-tab.html written by other tooling
    sourcemap: true,
    rollupOptions: {
      // Single-page bundle. Vite generates index.html as the entry.
      input: resolve(__dirname, 'index.html'),
      output: {
        // Stable file names so chrome-extension caching is predictable.
        entryFileNames: 'assets/chrome.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  base: './',
})
