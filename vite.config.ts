import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** The physics engine comes as text inside its script, once for the page and again for the training workers. The served
 *  site loads the same engine as a file beside it instead, which the browser downloads once. */
const engineAsFile = (): Plugin => ({
  name: 'engine-as-file', apply: 'build',
  transform(code, id) {
    if (!/rapier3d-compat[\\/]dist[\\/]rapier\.mjs$/.test(id.split('?')[0])) return null;
    const text = /[\w$]+\.toByteArray\("AGFzbQ[A-Za-z0-9+/=]+"\)\.buffer/;
    if (!text.test(code)) { this.warn('The physics engine was not found in its script, so it stays inside it.'); return null; }
    return { code: code.replace(text, () => "new URL('./rapier_wasm3d_bg.wasm', import.meta.url)"), map: null };
  },
});

// `npm run build` → dist/ (serve it). `npm run build:single` → dist-single/index.html that opens from disk
// (training then runs on the main thread because browsers block module workers on file://).
export default defineConfig(({ mode }) => ({
  base: './',
  // the single file has no files beside it, so it does not link to the icon and manifest
  plugins: mode === 'single' ? [viteSingleFile(), { name: 'no-side-files', transformIndexHtml: (html: string) => html.replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, '') }] : [engineAsFile()],
  publicDir: mode === 'single' ? false : 'public',
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist', chunkSizeWarningLimit: 8000 },
  worker: { format: 'es', plugins: () => (mode === 'single' ? [] : [engineAsFile()]) },
  // pre-bundle up front: a mid-session re-optimisation stalls the training workers' module imports in dev
  optimizeDeps: { include: ['three', 'three/addons/controls/OrbitControls.js', 'three/addons/controls/TransformControls.js', '@dimforge/rapier3d-compat'] },
  // a test may take this long because a laptop on battery or a busy computer needs many times the usual time; only a test that hangs reaches it
  test: { environment: 'node', testTimeout: 180_000, hookTimeout: 180_000 },
}));
