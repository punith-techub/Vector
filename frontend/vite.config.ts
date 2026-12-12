import react from '@vitejs/plugin-react'
import type { ProxyOptions } from 'vite'
import { defineConfig } from 'vitest/config'

const backend = 'http://127.0.0.1:8000'
const apiProxy: ProxyOptions = {
  target: backend,
  proxyTimeout: 25000,
  configure(proxy) {
    proxy.on('error', (_error, _request, response) => {
      if (!('writeHead' in response) || response.headersSent || response.destroyed) return
      response.writeHead(503, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ detail: 'Vector backend unavailable' }))
    })
  },
}

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: { output: { manualChunks: { 'graph-layout': ['dagre'], 'graph-renderer': ['@xyflow/react'] } } },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: ['..'] },
    proxy: {
      '/api/ws': { target: 'ws://127.0.0.1:8000', ws: true },
      '/api': apiProxy,
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/ws': { target: 'ws://127.0.0.1:8000', ws: true },
      '/api': apiProxy,
    },
  },
  test: {
    environment: 'jsdom',
    restoreMocks: true,
  },
})
