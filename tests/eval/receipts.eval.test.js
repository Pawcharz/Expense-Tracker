// Real-receipt eval: runs your saved receipt photos through the app's real
// scanning code (slicing in Chromium + the real Gemini API) and compares the
// result with what you confirmed when you saved them. Nothing is written to
// Supabase. Costs Gemini calls, so it only runs on request: `npm run eval`.
//
// Options (env vars):
//   EVAL_LIMIT=40        max receipts (picked to cover every shape)
//   EVAL_LABEL=baseline  name of the results file in tests/eval/results/
import { it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { getImageChunks, planChunks, parseReceiptImage, RECEIPT_SLICES_MODE } from '../../src/lib/gemini.js';

const manifest = (await import('./data/manifest.json')).default;
const imageUrls = import.meta.glob('./data/images/*', { query: '?url', import: 'default', eager: true });

const LIMIT = Number(import.meta.env.EVAL_LIMIT || 40);
const LABEL = import.meta.env.EVAL_LABEL || 'run';
const LANGUAGE = import.meta.env.EVAL_LANGUAGE || 'pl';
const PRESCALE = import.meta.env.EVAL_PRESCALE === '1';
// EVAL_MODE=slices|ocr-merge, EVAL_SLICE=tall, EVAL_MAX_SLICES=12, EVAL_SHAPES=long,tall
const MODE = import.meta.env.EVAL_MODE || undefined;
const PLAN = {
  ...(import.meta.env.EVAL_SLICE ? { sliceHeight: import.meta.env.EVAL_SLICE } : {}),
  ...(import.meta.env.EVAL_MAX_SLICES ? { maxSlices: Number(import.meta.env.EVAL_MAX_SLICES) } : {}),
};
const SHAPES = import.meta.env.EVAL_SHAPES ? import.meta.env.EVAL_SHAPES.split(',') : null;

async function prescale(file) {
  const bmp = await createImageBitmap(file);
  if (bmp.width <= 1920) return file;
  const k = 1920 / bmp.width;
  const c = document.createElement('canvas');
  c.width = 1920;
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  return new File([out], file.name, { type: 'image/jpeg' });
}

function shapeOf(m) {
  const r = m.ratio;
  if (r == null) return 'unknown';
  if (r < 1) return 'wide';
  if (r <= 2) return 'photo';
  if (r <= 5) return 'tall';
  if (r <= 10.8) return 'long';
  return 'very-long';
}

// Round-robin across shapes so rare shapes (long Glovo screenshots) are
// always included, newest first within each shape.
function pick(list, n) {
  const byShape = {};
  for (const m of list) (byShape[shapeOf(m)] ||= []).push(m);
  const out = [];
  const queues = Object.values(byShape);
  while (out.length < n && queues.some(q => q.length)) {
    for (const q of queues) if (q.length && out.length < n) out.push(q.shift());
  }
  return out;
}

const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const lineTotal = i => (Number(i.price) || 0) * (Number(i.quantity) || 1) - (Number(i.discount) || 0);
const round2 = x => Math.round(x * 100) / 100;

function compare(truth, got) {
  const truthSum = round2(truth.items.reduce((s, i) => s + lineTotal(i), 0));
  const gotSum = round2((got.items || []).reduce((s, i) => s + lineTotal(i), 0));
  const truthCats = truth.items.map(i => i.category).filter(Boolean);
  const gotCats = (got.items || []).map(i => i.category);
  // Category agreement as a multiset overlap (item order may differ).
  const pool = [...gotCats];
  let catHits = 0;
  for (const c of truthCats) { const k = pool.indexOf(c); if (k >= 0) { catHits++; pool.splice(k, 1); } }
  return {
    total_ok: truth.total != null && got.total != null && Math.abs(truth.total - got.total) <= 0.01,
    items_sum_ok: Math.abs(truthSum - gotSum) <= 0.02,
    item_count_truth: truth.items.length,
    item_count_got: (got.items || []).length,
    item_count_ok: truth.items.length === (got.items || []).length,
    date_ok: !!truth.date && !!got.date && truth.date.slice(0, 10) === String(got.date).slice(0, 10),
    currency_ok: !got.currency || truth.currency === got.currency,
    store_ok: !!truth.store && !!got.store && (norm(got.store).includes(norm(truth.store)) || norm(truth.store).includes(norm(got.store))),
    category_agreement: truthCats.length ? +(catHits / truthCats.length).toFixed(2) : null,
    truth_total: truth.total,
    got_total: got.total,
  };
}

const selected = pick(manifest.filter(m => imageUrls[`./data/images/${m.image}`] && (!SHAPES || SHAPES.includes(shapeOf(m)))), LIMIT);
const results = [];

it(`eval ${selected.length} real receipts`, { timeout: 60 * 60 * 1000 }, async () => {
  for (const m of selected) {
    const url = imageUrls[`./data/images/${m.image}`];
    const blob = await (await fetch(url)).blob();
    let file = new File([blob], m.image, { type: blob.type || 'image/jpeg' });
    // EVAL_PRESCALE=1 replays the crop dialog's output (<= 1920 px wide, JPEG 0.85)
    // so scans of big photos can be checked the way the app now produces them.
    if (PRESCALE) file = await prescale(file);
    const row = { id: m.id, shape: shapeOf(m), ratio: m.ratio, width: m.width, height: m.height, bytes: blob.size };
    try {
      const t0 = performance.now();
      const chunks = await getImageChunks(file, PLAN);
      const t1 = performance.now();
      const got = await parseReceiptImage(chunks, LANGUAGE, MODE ? { mode: MODE } : undefined);
      const t2 = performance.now();
      Object.assign(row, {
        slices: chunks.length,
        gemini_calls: chunks.length === 1 || (MODE || RECEIPT_SLICES_MODE) === 'slices' ? 1 : chunks.length + 2,
        coverage: (() => { const p = planChunks(m.width, m.height, PLAN); const l = p.slices.at(-1); return +((l.y + l.height) / p.drawH).toFixed(2); })(),
        prep_ms: Math.round(t1 - t0),
        gemini_ms: Math.round(t2 - t1),
        ...compare(m.truth, got),
        got,
      });
    } catch (e) {
      row.error = String(e?.message || e);
    }
    results.push(row);
    console.log(`${row.shape.padEnd(9)} ${m.id.slice(0, 8)} ${row.error ? 'ERROR ' + row.error : `total ${row.total_ok ? 'ok' : 'WRONG'} items ${row.item_count_got}/${row.item_count_truth} ${row.gemini_ms} ms`}`);
  }

  const ok = results.filter(r => !r.error);
  const rate = k => ok.length ? +(ok.filter(r => r[k]).length / ok.length).toFixed(2) : null;
  const median = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const byShape = {};
  for (const r of ok) (byShape[r.shape] ||= []).push(r);
  const summary = {
    label: LABEL,
    model_url: 'see src/lib/gemini.js',
    when: new Date().toISOString(),
    receipts: results.length,
    errors: results.length - ok.length,
    total_ok: rate('total_ok'),
    items_sum_ok: rate('items_sum_ok'),
    item_count_ok: rate('item_count_ok'),
    date_ok: rate('date_ok'),
    currency_ok: rate('currency_ok'),
    store_ok: rate('store_ok'),
    category_agreement: ok.length ? +(ok.reduce((s, r) => s + (r.category_agreement ?? 0), 0) / ok.length).toFixed(2) : null,
    median_gemini_ms: median(ok.map(r => r.gemini_ms)),
    median_prep_ms: median(ok.map(r => r.prep_ms)),
    by_shape: Object.fromEntries(Object.entries(byShape).map(([k, rs]) => [k, {
      n: rs.length,
      total_ok: +(rs.filter(r => r.total_ok).length / rs.length).toFixed(2),
      median_gemini_ms: median(rs.map(r => r.gemini_ms)),
      gemini_calls: median(rs.map(r => r.gemini_calls)),
    }])),
  };
  console.log(JSON.stringify(summary, null, 2));
  await commands.writeFile(`./tests/eval/results/${LABEL}.json`, JSON.stringify({ summary, results }, null, 2));
  expect(results.length).toBeGreaterThan(0);
});
