import { defineConfig } from 'vite';

// The live app's API only answers its own site, so local dev and preview pass
// the public bus feed through. vercel.json has the same rule for a deploy.
const proxy = {
  '/live-buses': { target: 'https://commutr-psi.vercel.app', changeOrigin: true, rewrite: () => '/api/buses/live' },
};
export default defineConfig({
  server: { proxy, fs: { allow: ['..'] } }, // ../backend/src/scoring is imported, never copied
  preview: { proxy },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
