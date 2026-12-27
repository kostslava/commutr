import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
const backend=process.env.COMMUTR_BACKEND_URL||'http://localhost:8787';
export default defineConfig({
  server:{watch:{ignored:[/\/video-demo\//]},proxy:{'/api':backend,'/health':backend}},
  preview:{proxy:{'/api':backend,'/health':backend}},
  plugins: [VitePWA({
    registerType: 'autoUpdate',
    injectRegister: false,
    includeAssets: ['commutr-logo.png', 'apple-touch-icon.png', 'green-flow.png'],
    manifest: {
      id: '/', name: 'Commutr', short_name: 'Commutr',
      description: 'A little greener, every journey.',
      start_url: '/', scope: '/', display: 'standalone',
      background_color: '#fff9ee', theme_color: '#fff9ee',
      icons: [
        {src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any'},
        {src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any'},
        {src: '/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable'}
      ]
    },
    workbox: {
      // Explicit because injectRegister:false disables the plugin’s autoUpdate defaults.
      skipWaiting: true,
      clientsClaim: true,
      globPatterns: ['**/*.{js,css,png,svg,woff2}'],
      maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      cleanupOutdatedCaches: true,
      // Nothing under /api is ever cached: points and sessions always come from the server.
      navigateFallback: null,
      runtimeCaching: [
        {urlPattern: ({request,url})=>request.mode==='navigate'&&!/^\/(api|routing|health)(\/|$)/.test(url.pathname),handler:'NetworkFirst',options:{cacheName:'commutr-pages-v2',networkTimeoutSeconds:3,cacheableResponse:{statuses:[200]}}},
        {urlPattern: /^https:\/\/fonts\.googleapis\.com\//, handler: 'StaleWhileRevalidate', options: {cacheName:'google-font-styles'}},
        {urlPattern: /^https:\/\/fonts\.gstatic\.com\//, handler: 'CacheFirst', options: {cacheName:'google-font-files', expiration:{maxEntries:12,maxAgeSeconds:31536000},cacheableResponse:{statuses:[0,200]}}}
      ]
    }
  })]
});
