import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
const backend=process.env.COMMUTR_BACKEND_URL||'http://localhost:8787';
export default defineConfig({
  build:{rollupOptions:{output:{chunkFileNames:c=>c.moduleIds.some(id=>id.includes('@elevenlabs'))?'assets/voice-[hash].js':'assets/[name]-[hash].js'}}},
  server:{watch:{ignored:[/\/video-demo\//]},proxy:{'/api':backend,'/health':backend}},
  preview:{proxy:{'/api':backend,'/health':backend}},
  plugins: [VitePWA({
    registerType: 'autoUpdate',
    injectRegister: false,
    includeAssets: [],
    includeManifestIcons: false,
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
      // The shell and one Muta sheet. The voice SDK and the other sheets load when used.
      globPatterns: ['index.html','assets/*.{js,css}','green-flow.webp','mockup-logo.png','logo-ripple.svg','mascot/idle.webp'],
      globIgnores: ['assets/voice-*'],
      directoryIndex: null,
      cleanupOutdatedCaches: true,
      // Nothing under /api is ever cached: points and sessions always come from the server.
      navigateFallback: null,
      runtimeCaching: [
        {urlPattern: ({request,url})=>request.mode==='navigate'&&!/^\/(api|routing|health)(\/|$)/.test(url.pathname),handler:'NetworkFirst',options:{cacheName:'commutr-pages-v2',networkTimeoutSeconds:3,cacheableResponse:{statuses:[200]},precacheFallback:{fallbackURL:'/index.html'}}},
        {urlPattern: /^https:\/\/fonts\.googleapis\.com\//, handler: 'StaleWhileRevalidate', options: {cacheName:'google-font-styles'}},
        {urlPattern: /^https:\/\/fonts\.gstatic\.com\//, handler: 'CacheFirst', options: {cacheName:'google-font-files', expiration:{maxEntries:12,maxAgeSeconds:31536000},cacheableResponse:{statuses:[0,200]}}}
      ]
    }
  })]
});
