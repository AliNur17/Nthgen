import './styles/tokens.css';
import './styles/app.css';
import './styles/training.css';
import { initPhysics } from './physics/Sim';
import { App } from './app/App';
import { SAMPLE } from './templates/templates';
import { leftRecoveries } from './persistence/ProjectStorage';
import { CHECKLIST } from './app/ProjectManager';
import { h, messagePlaces, toast } from './ui/dom';

messagePlaces();

// a ResizeObserver whose callback changes layout makes the browser report this; it is a notice, not a failure
window.addEventListener('error', e => !e.message?.startsWith('ResizeObserver loop') && toast(`Unexpected error: ${e.message}. Your work is kept in a recovery copy; consider saving.`, 'error', 8000));
window.addEventListener('unhandledrejection', e => toast(`Unexpected error: ${(e.reason as Error)?.message ?? e.reason}`, 'error', 8000));

async function boot() {
  const root = document.getElementById('root')!;
  const loading = document.getElementById('boot')!, say = (text: string) => loading.replaceChildren(h('b', {}, 'Nthgen Lab'), h('span', {}, text)); // the page itself shows it from the first moment
  try { await initPhysics(); }
  catch (e) { say(`The physics engine could not start (${(e as Error).message}). Reload the page; if that does not help, try a recent browser, because Nthgen Lab needs WebAssembly.`); return; }
  try { document.createElement('canvas').getContext('webgl2') ?? (() => { throw new Error('WebGL2 is unavailable'); })(); }
  catch (e) { say(`3D graphics are not available (${(e as Error).message}). Enable hardware acceleration or try another browser.`); return; }
  loading.remove();

  const app = new App();
  app.mount(root);
  // Home lists what was left; the sample with its guided checklist waits behind Home on a first run
  await app.pm.start(await leftRecoveries(), () => { const p = SAMPLE.build('My first walker'); p.editor.checklist = Object.fromEntries(CHECKLIST.map(([k]) => [k, false])); return p; });
}
boot();
