import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The CAPA issue panel: same sources and packages as the ClosedLoop page, its own entry and build
// folder (static/capa-panel/build, the capa-panel resource in manifest.yml).
export default defineConfig({
  root: 'panel',
  base: './',
  plugins: [react()],
  build: { outDir: '../../capa-panel/build', emptyOutDir: true },
});
