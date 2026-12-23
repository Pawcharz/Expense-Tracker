// Builds the app twice (versions "aaaaaaa" and "bbbbbbb") with fake keys, serves
// one, then deploys the other under a running page, like a real release.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const run = promisify(execFile);
const tmp = await mkdtemp(path.join(tmpdir(), 'app-update-'));
const build = (v) => run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', path.join(tmp, v), '--emptyOutDir'], {
  env: { ...process.env, APP_VERSION: v, VITE_SUPABASE_URL: 'https://fake.test.invalid', VITE_SUPABASE_ANON_KEY: 'fake', VITE_GEMINI_API_KEY: 'fake' },
});
const [OLD, NEW] = ['aaaaaaa', 'bbbbbbb'];
await Promise.all([build(OLD), build(NEW)]);

let live = OLD;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  let file = p;
  let body = await readFile(path.join(tmp, live, p)).catch(() => null);
  if (!body) { file = '/index.html'; body = await readFile(path.join(tmp, live, file)); } // like Cloudflare
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(body);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();
let failed = 0;

async function scenario(name, fn) {
  live = OLD;
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 } });
  // Signed in with a made-up session; nothing outside this machine is reachable.
  await ctx.addInitScript(() => {
    const user = { id: 'user-1', email: 'test@test.invalid' };
    localStorage.setItem('sb-fake-auth-token', JSON.stringify({ access_token: 'x', refresh_token: 'x', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
  });
  await ctx.route(u => !u.href.startsWith(base), r => r.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let loads = 0;
  page.on('load', () => loads++);
  try {
    await page.goto(base);
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.waitForTimeout(500);
    if (loads !== 1) throw new Error(`first install reloaded the page (${loads} loads)`);
    await fn(page, () => loads);
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message.split('\n')[0]} ${errors.join('; ')}`);
  }
  await ctx.close();
}
const toFront = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const version = async page => {
  await page.goto(`${base}/settings`);
  return (await page.getByText(/App version/).textContent()).trim().split(' ').pop();
};
const until = async (cond, ms = 10000) => {
  const end = Date.now() + ms;
  while (!(await cond())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)); }
};
const entry = page => page.evaluate(() => document.querySelector('script[type=module][src]').src);

await scenario('coming back to the app switches it to the new version, once', async (page, loads) => {
  const before = await entry(page);
  live = NEW;
  await toFront(page);
  await until(async () => loads() === 2);
  await page.waitForTimeout(1500);
  if (loads() !== 2) throw new Error(`reloaded ${loads() - 1} times`);
  if (await entry(page) === before) throw new Error('still the old files');
  if (await version(page) !== NEW) throw new Error('wrong version in Settings');
});

await scenario('a photo waiting in the crop dialog is not lost', async (page, loads) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[capture]').setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: /Use full image/ }).waitFor();
  live = NEW;
  await toFront(page);
  await page.waitForTimeout(3000);
  if (loads() !== 1) throw new Error('reloaded and lost the photo');
});

await scenario('no reload while the camera or gallery is open', async (page, loads) => {
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => document.querySelector('input[type=file]').click());
  await chooser;
  live = NEW;
  await toFront(page);
  await page.waitForTimeout(3000);
  if (loads() !== 1) throw new Error('reloaded before the photo came back');
});

await scenario('an old page opening a page file that no longer exists recovers', async (page, loads) => {
  live = NEW;
  await page.evaluate(async () => {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const k of await caches.keys()) await caches.delete(k);
  });
  await page.locator('a[href="/history"]').click();
  await until(async () => loads() >= 2);
  await page.waitForTimeout(1500);
  if (loads() !== 2) throw new Error(`reloaded ${loads() - 1} times`);
});

await browser.close();
server.close();
await rm(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
