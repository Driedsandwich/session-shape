import { defineConfig } from 'vite';
import thirdPartyNotices from './scripts/third-party-notices.mjs';
export default defineConfig({
  base: '/session-shape/',
  // Writes THIRD_PARTY_NOTICES.txt with the license texts of the bundled packages.
  plugins: [thirdPartyNotices()],
  // Vite's preload polyfill uses fetch; a single bundled entry needs no polyfill.
  build: { modulePreload: false },
  server: { hmr: false },
});
