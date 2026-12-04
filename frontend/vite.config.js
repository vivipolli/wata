import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { fileURLToPath } from 'url'
import { recusaDaApiBase } from './src/config/apiBase'

const DIR = path.dirname(fileURLToPath(import.meta.url))

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  // A production build never ships an API address that would send tokens in clear text (src/config/apiBase.ts)
  if (command === 'build') {
    // loadEnv also returns VITE_ variables set in the shell, which take precedence over the env files
    const env = loadEnv(mode, DIR, 'VITE_')
    const recusa = env.VITE_DEMO_ONLY === '1' ? null : recusaDaApiBase(env.VITE_API_BASE_URL)
    if (recusa) throw new Error(recusa)
  }
  return {
  plugins: [react()],
  server: {
    port: 5173,
    // Loopback only: reach it through an SSH/VS Code port forward, never an open port.
    host: '127.0.0.1',
    allowedHosts: ['localhost', '127.0.0.1'],
    // Same origin as the page, like the staging proxy: the refresh cookie (__Host-, SameSite=Strict) is only
    // sent to the page's own origin. The local backend listens on loopback (backend/src/utils/listen.ts).
    proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } }
  },
  build: {
    // The MetaMask SDK is a single third-party chunk (~555 kB) loaded only when the user connects a wallet;
    // it cannot be split further. scripts/check-bundle.mjs fails the build if it, or anything heavy, enters the initial load.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: undefined
      }
    }
  },
  preview: {
    port: 5173,
    host: '127.0.0.1'
  },
  define: {
    'process.env': {},
    global: 'globalThis'
  },
  envPrefix: 'VITE_',
  test: {
    // Every test in the app runs here; none is left outside the runner.
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    // atraso.ts is inert unless ATRASO_MS > 0 (npm run test:atraso)
    setupFiles: ['./src/v2/test/setup.ts', './src/v2/test/atraso.ts']
  },
  resolve: {
    alias: {
      '@': path.resolve(DIR, './src'),
    }
  },
}
})
