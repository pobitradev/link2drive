/* Link2Drive — browser QA screenshots (not part of npm test).
 * Serves the site with dummy Google env (so the UI shows its configured
 * state), drives headless Chrome over CDP, and captures desktop + mobile
 * in dark + light, including the #demo progress state.
 * Usage: node tests/qa-shots.mjs   → writes ../qa-v10/*.png
 */
import { spawn } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(root, 'qa-v10');
await mkdir(outDir, { recursive: true });

const PORT = 8377;
const CDP = 9223;
const CHROME = '/home/hatch/.cache/cft/chrome/linux-158.0.8127.36/chrome-linux64/chrome';

const server = spawn(process.execPath, [path.join(here, 'dev-server.mjs')], {
  env: {
    ...process.env, PORT: String(PORT),
    GOOGLE_CLIENT_ID: 'qa-dummy-client-id', GOOGLE_CLIENT_SECRET: 'qa-dummy-secret',
    GOOGLE_REDIRECT_URI: 'http://localhost:' + PORT + '/api/auth-callback',
  },
  stdio: 'ignore',
});
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + CDP, '--user-data-dir=/tmp/l2d-chrome-qa',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 15000) {
  const t0 = Date.now();
  for (;;) { try { const v = await fn(); if (v) return v; } catch (e) {} if (Date.now() - t0 > timeout) throw new Error('timeout'); await sleep(250); }
}

let ws, msgId = 0;
const pending = new Map();
function send(method, params = {}, sessionId) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}
const loadWaiters = [];
function waitLoad() { return new Promise((r) => loadWaiters.push(r)); }

try {
  const version = await waitFor(async () => {
    const r = await fetch('http://127.0.0.1:' + CDP + '/json/version');
    return r.ok ? r.json() : null;
  });
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    }
    if (m.method === 'Page.loadEventFired') loadWaiters.splice(0).forEach((r) => r());
  });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);

  async function shot(name, url, opts = {}) {
    if (opts.mobile) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
      }, sessionId);
    } else {
      await send('Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
      }, sessionId);
    }
    // Set the theme BEFORE the full navigation so the pre-paint init
    // script picks it up; every shot uses a unique query string so the
    // navigation is a real load (hash-only navs never re-run app.js,
    // which the #demo states depend on).
    await send('Runtime.evaluate', {
      expression: opts.theme
        ? `localStorage.setItem('l2d-theme', ${JSON.stringify(opts.theme)})`
        : `localStorage.removeItem('l2d-theme')`,
    }, sessionId);
    const loaded = waitLoad();
    await send('Page.navigate', { url }, sessionId);
    await Promise.race([loaded, sleep(4000)]);
    await sleep(900);
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(path.join(outDir, name), Buffer.from(data, 'base64'));
    console.log('wrote', name);
  }

  const baseUrl = 'http://localhost:' + PORT;
  await shot('desktop-dark.png', baseUrl + '/?qa=dd');
  await shot('desktop-dark-demo.png', baseUrl + '/?qa=ddd#demo');
  await shot('desktop-light.png', baseUrl + '/?qa=dl', { theme: 'light' });
  await shot('mobile-dark.png', baseUrl + '/?qa=md', { mobile: true });
  await shot('mobile-dark-demo.png', baseUrl + '/?qa=mdd#demo', { mobile: true });
  await shot('mobile-light.png', baseUrl + '/?qa=ml', { mobile: true, theme: 'light' });
  await shot('mobile-dark-done.png', baseUrl + '/?qa=mdn#demo-done', { mobile: true });

  await send('Target.closeTarget', { targetId });
} finally {
  chrome.kill('SIGKILL');
  server.kill('SIGKILL');
}
console.log('QA screenshots done');
