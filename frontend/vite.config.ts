import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const backend = process.env.AURAHOME_BACKEND || '127.0.0.1:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'charts', test: /\/node_modules\/(?:recharts|victory-vendor|d3-[^/]+)\// },
            { name: 'konva', test: /\/node_modules\/(?:konva|react-konva)\// },
            { name: 'three-core', test: /\/node_modules\/three\/build\/three\.core\.js$/ },
            { name: 'three-renderer', test: /\/node_modules\/three\/build\/three\.module\.js$/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: `http://${backend}`,
        changeOrigin: true,
      },
      '/ws': {
        target: `ws://${backend}`,
        ws: true,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('error', () => {})
          proxy.on('proxyReqWs', (_proxyReq, _req, socket) => {
            socket.on('error', () => {})
          })
          proxy.on('open', (proxySocket) => {
            proxySocket.on('error', () => {})
          })
        },
      },
    },
  },
})
