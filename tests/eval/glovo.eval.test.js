// Repeated real Gemini reads of the redrawn Glovo order. `npm run eval -- glovo`
import { it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { getImageChunks, parseReceiptImage } from '../../src/lib/gemini.js';
import { drawGlovo, GLOVO_ITEMS_SUM } from '../helpers/glovo.js';
const RUNS = Number(import.meta.env.EVAL_RUNS || 4);
const MODES = (import.meta.env.EVAL_MODES || 'slices').split(',');
it('glovo order', { timeout: 600000 }, async () => {
  // EVAL_REAL=1 reads a real screenshot kept in tests/eval/data/ (never committed)
  const real = Object.values(import.meta.glob('./data/glovo-real.jpg', { query: '?url', import: 'default', eager: true }))[0];
  const file = import.meta.env.EVAL_REAL === '1'
    ? new File([await (await fetch(real)).blob()], 'glovo.jpg', { type: 'image/jpeg' })
    : await drawGlovo({ type: 'image/jpeg' });
  const out = [];
  const b64 = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result.split(',')[1]); f.readAsDataURL(file); });
  await commands.writeFile('./tests/eval/results/glovo.jpg', b64, 'base64');
  // Gemini's raw fee answers, before the app's own checks, and any second reads
  const raw = [];
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init) => {
    const res = await realFetch(url, init);
    if (String(url).includes('generativelanguage')) {
      const text = (await res.clone().json()).candidates?.[0]?.content?.parts?.[0]?.text;
      try { raw.push({ second: init.body.includes('SECOND READ'), fees: JSON.parse(text).fees }); } catch { /* not JSON */ }
    }
    return res;
  };
  const chunks = await getImageChunks(file);
  await Promise.all(MODES.flatMap(mode => Array.from({ length: RUNS }, async () => {
    const t = performance.now();
    try {
      const got = await parseReceiptImage(chunks, 'en', { mode });
      const sum = got.items.reduce((s, x) => s + x.price * x.quantity - x.discount, 0);
      out.push({ mode, slices: chunks.length, ms: Math.round(performance.now() - t), n: got.items.length, sum: +sum.toFixed(2), total: got.total, ok: Math.abs(sum - GLOVO_ITEMS_SUM) < 0.02,
        items: got.items.map(x => `${x.quantity}x ${x.price} -${x.discount} ${x.raw_name}`) });
    } catch (e) { out.push({ mode, error: e.message }); }
  })));
  await commands.writeFile(`./tests/eval/results/glovo-${import.meta.env.EVAL_LABEL || 'run'}.json`, JSON.stringify(out, null, 1));
  await commands.writeFile(`./tests/eval/results/glovo-${import.meta.env.EVAL_LABEL || 'run'}-raw.json`, JSON.stringify(raw));
  expect(out.length).toBeGreaterThan(0);
});
