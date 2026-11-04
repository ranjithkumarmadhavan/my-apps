// Takes the Play Store phone screenshots (1080x1920) from the local dev server's demo data.
// Start it first (`npm run dev -w spliteasy`), then:
//   node android/spliteasy/store-assets/make-screenshots.mjs
// Uses headless Chrome over the DevTools protocol with a throwaway profile.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://localhost:5174/spliteasy';
const PORT = 9333;
const SHOTS = [
  ['1-groups', '/'],
  ['2-expenses', '/g/1'],
  ['3-balances', '/g/1?tab=balances'],
  ['4-split', '/g/1/expense/3'],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'spliteasy-shots-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });

try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    target = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  if (!target) throw new Error('Chrome did not start');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (pending.has(m.id)) pending.get(m.id)(m);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });

  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await send('Page.navigate', { url: `${BASE}/` });
  await sleep(2500);
  // Seeded local test account from dev/mockApi.js.
  const login = await send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `fetch('/api/auth.php',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'fetch'},body:JSON.stringify({action:'login',email:'demo@spliteasy.test',password:'demo1234'})}).then(r=>r.status)`,
  });
  if (login.result.value !== 200) throw new Error(`login failed: ${login.result.value}`);

  for (const [name, path] of SHOTS) {
    await send('Page.navigate', { url: BASE + path });
    await sleep(3000);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const out = fileURLToPath(new URL(`screenshot-${name}.png`, import.meta.url));
    writeFileSync(out, Buffer.from(data, 'base64'));
    console.log('wrote', out);
  }
  ws.close();
} finally {
  chrome.kill();
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // Chrome may still hold the temp profile; the OS cleans it up later
  }
}
