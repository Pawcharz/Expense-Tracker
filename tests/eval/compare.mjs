#!/usr/bin/env node
// Compare two eval runs on the same receipts: node tests/eval/compare.mjs baseline-main my-run
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');
const [a, b] = process.argv.slice(2).map(n => JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), 'utf8')));
const keys = ['total_ok', 'items_sum_ok', 'item_count_ok', 'date_ok', 'currency_ok', 'store_ok', 'category_agreement', 'median_gemini_ms', 'errors'];
console.log(`${'metric'.padEnd(20)} ${a.summary.label.padStart(16)} ${b.summary.label.padStart(16)}`);
for (const k of keys) console.log(`${k.padEnd(20)} ${String(a.summary[k]).padStart(16)} ${String(b.summary[k]).padStart(16)}`);
console.log('\nby shape: total_ok / median ms / calls');
for (const s of new Set([...Object.keys(a.summary.by_shape), ...Object.keys(b.summary.by_shape)])) {
  const f = x => x ? `${x.total_ok} / ${x.median_gemini_ms} / ${x.gemini_calls}` : '-';
  console.log(`${s.padEnd(20)} ${f(a.summary.by_shape[s]).padStart(16)} ${f(b.summary.by_shape[s]).padStart(16)}`);
}
const byId = Object.fromEntries(a.results.map(r => [r.id, r]));
console.log('\nreceipts that changed:');
for (const r of b.results) {
  const o = byId[r.id];
  if (!o) continue;
  const diff = ['total_ok', 'items_sum_ok', 'item_count_ok'].filter(k => o[k] !== r[k]);
  if (diff.length || o.slices !== r.slices || o.error !== r.error) {
    console.log(`${r.shape.padEnd(9)} ${r.id.slice(0, 8)} slices ${o.slices}->${r.slices} ` +
      diff.map(k => `${k} ${o[k]}->${r[k]}`).join(', ') +
      ` total ${o.got_total}->${r.got_total} (truth ${r.truth_total}) ${o.gemini_ms}->${r.gemini_ms} ms ${r.error || ''}`);
  }
}
