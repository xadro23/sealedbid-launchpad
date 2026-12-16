import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' so the static build works on GitHub Pages project sites
// (https://<user>.github.io/<repo>/) and any other static host sub-path.
export default defineConfig({
  plugins: [react()],
  base: './',
  optimizeDeps: {
    // The Zama SDK ships WASM + a web worker; let Vite serve it as-is in dev.
    exclude: ['@zama-fhe/sdk'],
  },
});
