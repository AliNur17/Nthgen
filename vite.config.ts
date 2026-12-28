import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `npm run build` → dist/ (serve it). `npm run build:single` → dist-single/index.html that opens from disk
// (training then runs on the main thread because browsers block module workers on file://).
export default defineConfig(({ mode }) => ({
  base: './',
  // the single file has no files beside it, so it does not link to the icon and manifest
  plugins: mode === 'single' ? [viteSingleFile(), { name: 'no-side-files', transformIndexHtml: (html: string) => html.replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, '') }] : [],
  publicDir: mode === 'single' ? false : 'public',
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist', chunkSizeWarningLimit: 8000 },
  worker: { format: 'es' },
  // pre-bundle up front: a mid-session re-optimisation stalls the training workers' module imports in dev
  optimizeDeps: { include: ['three', 'three/addons/controls/OrbitControls.js', 'three/addons/controls/TransformControls.js', '@dimforge/rapier3d-compat'] },
  test: { environment: 'node' },
}));
