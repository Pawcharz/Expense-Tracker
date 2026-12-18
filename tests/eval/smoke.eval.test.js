// One real Gemini call on a drawn test receipt: checks the key works and the
// API is reachable from the test browser. `npm run eval -- smoke`
import { it, expect } from 'vitest';
import { getImageChunks, parseReceiptImage } from '../../src/lib/gemini.js';

it('real Gemini reads a drawn receipt', { timeout: 120000 }, async () => {
  const lines = ['SKLEP TESTOWY', '2026-12-10 18:42', '', 'MLEKO 2% 1L        3.49', 'CHLEB ZYTNI  2 x 4.99  9.98', 'RABAT CHLEB       -1.00', '', 'SUMA PLN          12.47'];
  const c = document.createElement('canvas');
  c.width = 600; c.height = 60 + lines.length * 40;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#000'; ctx.font = '26px monospace';
  lines.forEach((l, i) => ctx.fillText(l, 30, 50 + i * 40));
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  const chunks = await getImageChunks(new File([blob], 'smoke.png', { type: 'image/png' }));
  const t0 = performance.now();
  const got = await parseReceiptImage(chunks, 'pl');
  console.log(`Gemini ${Math.round(performance.now() - t0)} ms`, JSON.stringify(got));
  expect(got.total).toBeCloseTo(12.47, 2);
});
