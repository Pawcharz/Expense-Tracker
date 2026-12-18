import { vi } from 'vitest';

// A stand-in for the Gemini REST API. It recognises the app's three request
// types (OCR of one slice, merge of slices, structured parse) and records every
// call. Any request to another host fails the test, so nothing leaves the machine.
export function installFakeGemini({
  parse = () => sampleReceipt(),
  ocr = (i) => `OCR TEXT ${i}`,
  merged = (texts) => `MERGED\n${texts.join('\n')}`,
  failWith = null,          // { status, message } -> HTTP error for every call
  finishReason = 'STOP',
  delayMs = 0,
} = {}) {
  const calls = [];
  let ocrCount = 0;

  const fetchMock = vi.fn(async (url, init) => {
    const href = String(url);
    if (!href.startsWith('https://generativelanguage.googleapis.com/')) {
      throw new Error(`Unexpected network request in test: ${href}`);
    }
    const body = JSON.parse(init.body);
    const parts = body.contents[0].parts;
    const text = parts.find(p => p.text)?.text || '';
    const images = parts.filter(p => p.inline_data).map(p => p.inline_data);
    const cfg = body.generationConfig;

    let type;
    if (cfg.responseSchema) type = 'parse';
    else if (text.startsWith('Extract all text')) type = 'ocr';
    else if (text.includes('raw text extracts')) type = 'merge';
    else type = 'unknown';

    const call = { type, url: href, text, images, generationConfig: cfg };
    calls.push(call);

    if (delayMs) await new Promise(r => setTimeout(r, delayMs));

    if (failWith) {
      return new Response(JSON.stringify({ error: { message: failWith.message } }), { status: failWith.status });
    }

    let out;
    if (type === 'ocr') out = ocr(ocrCount++, call);
    else if (type === 'merge') {
      const sections = text.split(/--- Section \d+ ---\n/).slice(1).map(s => s.trim());
      out = merged(sections, call);
    } else if (type === 'parse') out = JSON.stringify(parse(call));
    else out = '';

    return new Response(JSON.stringify({
      candidates: [{ finishReason, content: { parts: [{ text: out }] } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    fetchMock,
    count: (type) => calls.filter(c => c.type === type).length,
  };
}

export function sampleReceipt(overrides = {}) {
  return {
    store: 'Biedronka',
    date_on_receipt: true,
    date: '2026-12-10T18:42',
    total: 12.47,
    currency: 'PLN',
    kind: 'normal',
    items: [
      { name: 'Mleko', raw_name: 'MLEKO 2% 1L', price: 3.49, discount: 0, quantity: 1, category_group: 'Groceries', category: 'Dairy & Eggs' },
      { name: 'Chleb', raw_name: 'CHLEB ZYTNI x2', price: 4.99, discount: 1.0, quantity: 2, category_group: 'Groceries', category: 'Bread & Bakery' },
    ],
    ...overrides,
  };
}
