import { describe, it, expect, afterEach } from 'vitest';
import { vi } from 'vitest';
import {
  parseReceiptImage,
  parseBankStatementImage,
  categorizeTransactions,
} from '../../src/lib/gemini.js';
import { installFakeGemini, sampleReceipt } from '../helpers/fakeGemini.js';

const OCR = { mode: 'ocr-merge' };
const chunk = (tag = 'a') => ({ base64: btoa(`img-${tag}`), mimeType: 'image/jpeg' });

afterEach(() => vi.unstubAllGlobals());

describe('parseReceiptImage: single image', () => {
  it('makes exactly one structured call with the image attached', async () => {
    const g = installFakeGemini();
    const data = await parseReceiptImage([chunk()], 'pl');
    expect(g.calls).toHaveLength(1);
    const [c] = g.calls;
    expect(c.type).toBe('parse');
    expect(c.images).toHaveLength(1);
    expect(c.generationConfig.responseMimeType).toBe('application/json');
    expect(c.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(c.text).toContain('OUTPUT LANGUAGE: Polish');
    expect(c.url).toContain('key=fake-gemini-key');
    expect(data.items).toHaveLength(2);
    expect(data.total).toBe(12.47);
  });

  it('asks for English names when the language is en', async () => {
    const g = installFakeGemini();
    await parseReceiptImage([chunk()], 'en');
    expect(g.calls[0].text).toContain('OUTPUT LANGUAGE: English');
  });

  it('drops a date Gemini made up when no date is printed', async () => {
    installFakeGemini({ parse: () => sampleReceipt({ date_on_receipt: false, date: '2026-01-01T00:00' }) });
    const data = await parseReceiptImage([chunk()]);
    expect(data.date).toBeNull();
  });

  it('falls back to kind "normal" for an unknown kind', async () => {
    installFakeGemini({ parse: () => sampleReceipt({ kind: 'weird' }) });
    const data = await parseReceiptImage([chunk()]);
    expect(data.kind).toBe('normal');
  });

  it('keeps a missing currency as null so Review can default it', async () => {
    installFakeGemini({ parse: () => sampleReceipt({ currency: null }) });
    const data = await parseReceiptImage([chunk()]);
    expect(data.currency).toBeNull();
  });

  it('handles a receipt with no items', async () => {
    installFakeGemini({ parse: () => sampleReceipt({ items: [], total: null }) });
    const data = await parseReceiptImage([chunk()]);
    expect(data.items).toEqual([]);
  });
});

describe('parseReceiptImage: several slices, default one-call path', () => {
  for (const n of [2, 3, 6, 10]) {
    it(`${n} slices -> ONE structured call with all ${n} images in order`, async () => {
      const g = installFakeGemini();
      const chunks = Array.from({ length: n }, (_, i) => chunk(i));
      const data = await parseReceiptImage(chunks, 'pl');
      expect(g.calls).toHaveLength(1);
      const [c] = g.calls;
      expect(c.type).toBe('parse');
      expect(c.images.map(i => i.data)).toEqual(chunks.map(ch => ch.base64));
      expect(c.text).toContain(`The receipt is given as ${n} images`);
      expect(c.text).toContain('count every purchased line exactly ONCE');
      expect(c.text).toContain('OUTPUT LANGUAGE: Polish');
      expect(c.generationConfig.maxOutputTokens).toBe(65536);
      expect(data.total).toBe(12.47);
    });
  }

  it('error is reported as is', async () => {
    installFakeGemini({ failWith: { status: 500, message: 'boom' } });
    await expect(parseReceiptImage([chunk(0), chunk(1)])).rejects.toThrow('boom');
  });

  it('prompt tells Gemini to leave out items that were not charged', async () => {
    const g = installFakeGemini();
    await parseReceiptImage([chunk()]);
    expect(g.calls[0].text).toMatch(/Leave out items that were NOT charged/);
  });
});

describe('parseReceiptImage: several slices, older OCR -> merge -> parse path', () => {
  for (const n of [2, 3, 6, 12]) {
    it(`${n} slices -> ${n} OCR calls, 1 merge, 1 parse, in that order`, async () => {
      const g = installFakeGemini();
      const chunks = Array.from({ length: n }, (_, i) => chunk(i));
      await parseReceiptImage(chunks, 'pl', OCR);
      expect(g.count('ocr')).toBe(n);
      expect(g.count('merge')).toBe(1);
      expect(g.count('parse')).toBe(1);
      expect(g.calls.at(-1).type).toBe('parse');
      expect(g.calls.at(-2).type).toBe('merge');
      // Every OCR call carries exactly one slice image; merge and parse carry none.
      for (const c of g.calls.filter(c => c.type === 'ocr')) expect(c.images).toHaveLength(1);
      expect(g.calls.at(-1).images).toHaveLength(0);
      expect(g.calls.at(-1).generationConfig.maxOutputTokens).toBe(Math.min(32768 * n, 65536));
    });
  }

  it('merges the OCR texts top to bottom in slice order', async () => {
    const g = installFakeGemini({ ocr: (i) => `SLICE-${i}` });
    await parseReceiptImage([chunk(0), chunk(1), chunk(2)], 'en', OCR);
    const merge = g.calls.find(c => c.type === 'merge');
    const order = ['SLICE-0', 'SLICE-1', 'SLICE-2'].map(s => merge.text.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(merge.text).toContain('3 raw text extracts');
  });

  it('sends the merged text, not the raw slices, to the parser', async () => {
    const g = installFakeGemini({ merged: () => 'THE MERGED RECEIPT' });
    await parseReceiptImage([chunk(0), chunk(1)], 'en', OCR);
    expect(g.calls.at(-1).text).toContain('Receipt text:\nTHE MERGED RECEIPT');
  });
});

describe('Gemini errors reach the user as readable messages', () => {
  it('HTTP error with a message', async () => {
    installFakeGemini({ failWith: { status: 429, message: 'Quota exceeded' } });
    await expect(parseReceiptImage([chunk()])).rejects.toThrow('Quota exceeded');
  });

  it('output cut off (MAX_TOKENS) -> "too long" advice', async () => {
    installFakeGemini({ finishReason: 'MAX_TOKENS' });
    await expect(parseReceiptImage([chunk()])).rejects.toThrow(/too long/);
  });

  it('error in a multi-slice scan stops before parsing', async () => {
    const g = installFakeGemini({ failWith: { status: 500, message: 'boom' } });
    await expect(parseReceiptImage([chunk(0), chunk(1)], 'en', OCR)).rejects.toThrow('boom');
    expect(g.count('parse')).toBe(0);
  });

  it('empty answer', async () => {
    installFakeGemini({ ocr: () => '' });
    await expect(parseReceiptImage([chunk(0), chunk(1)], 'en', OCR)).rejects.toThrow('Empty response');
  });
});

describe('parseBankStatementImage (shares slicing and Gemini code with receipts)', () => {
  const statement = {
    currency: 'PLN',
    transactions: [
      { merchant: 'Żabka', raw_description: 'ZABKA Z1234', date_on_screen: true, date: '2026-12-10T12:00', time_on_screen: false, amount: -12.5, is_expense: true, is_own_transfer: false, currency: null, category_group: 'Groceries', category: 'Pantry & Dry Goods', kind: 'normal' },
      { merchant: 'Savings', raw_description: 'Przelew własny', date_on_screen: false, date: '2026-01-01T00:00', time_on_screen: true, amount: 500, is_expense: true, is_own_transfer: true, currency: 'EUR', category_group: '', category: '', kind: 'bogus' },
    ],
  };

  it('single screenshot -> one call, rows normalised', async () => {
    const g = installFakeGemini({ parse: () => statement });
    const out = await parseBankStatementImage([chunk()], 'pl');
    expect(g.calls).toHaveLength(1);
    expect(g.calls[0].text).toMatch(/Today's date is \d{4}-\d{2}-\d{2}/);
    const [a, b] = out.transactions;
    expect(a.amount).toBe(12.5);
    expect(a.currency).toBe('PLN');
    expect(b.date).toBeNull();
    expect(b.time_on_screen).toBe(false);
    expect(b.is_own_transfer).toBe(true);
    expect(b.currency).toBe('EUR');
    expect(b.category_group).toBe('Other');
    expect(b.category).toBe('Uncategorized');
    expect(b.kind).toBe('normal');
  });

  it('long screenshot -> OCR each slice, merge, parse', async () => {
    const g = installFakeGemini({ parse: () => statement });
    await parseBankStatementImage([chunk(0), chunk(1), chunk(2)]);
    expect([g.count('ocr'), g.count('merge'), g.count('parse')]).toEqual([3, 1, 1]);
  });
});

describe('categorizeTransactions (CSV import)', () => {
  it('batches 60 at a time and maps results back by index', async () => {
    const txs = Array.from({ length: 130 }, (_, i) => ({
      raw_description: `TX ${i}`, amount: i, is_expense: true, date: '2026-12-01', own_transfer_hint: i === 5,
    }));
    const g = installFakeGemini({
      parse: (call) => {
        const payload = JSON.parse(call.text.split('Transactions:\n')[1]);
        return { results: payload.map(p => ({ index: p.index, merchant: `M${p.index}`, is_own_transfer: false, category_group: 'Other', category: 'Uncategorized', kind: 'normal' })) };
      },
    });
    const out = await categorizeTransactions(txs);
    expect(g.count('parse')).toBe(3);
    expect(out).toHaveLength(130);
    expect(out[129].merchant).toBe('M129');
    expect(out[5].is_own_transfer).toBe(true); // local hint is never overridden to false
  });
});

describe('items must add up to the printed total', () => {
  const good = sampleReceipt();
  const doubled = sampleReceipt({ items: [...good.items, good.items[1]] });
  const answers = (...list) => { let i = 0; return { parse: () => list[Math.min(i++, list.length - 1)] }; };

  it.each([[1], [5]])('%i image(s): a line counted twice triggers one second read, which wins', async (n) => {
    const g = installFakeGemini(answers(doubled, good));
    const data = await parseReceiptImage(Array.from({ length: n }, (_, i) => chunk(String(i))));
    expect(data.items).toHaveLength(2);
    expect(g.calls).toHaveLength(2);
    expect(g.calls[1].images).toHaveLength(n);
    expect(g.calls[1].text).toContain('SECOND READ');
    expect(g.calls[1].text).toContain('21.45');
  });

  it('a worse second read is ignored, and there is never a third', async () => {
    const g = installFakeGemini(answers(doubled, sampleReceipt({ items: [...doubled.items, ...doubled.items] })));
    expect((await parseReceiptImage([chunk()])).items).toHaveLength(3);
    expect(g.calls).toHaveLength(2);
  });

  it('a second read without a total or items cannot replace the first', async () => {
    installFakeGemini(answers(doubled, sampleReceipt({ total: null, items: [] })));
    expect((await parseReceiptImage([chunk()])).items).toHaveLength(3);
  });

  it('a failed second read keeps the first', async () => {
    let i = 0;
    installFakeGemini({ parse: () => { if (i++) throw new Error('offline'); return doubled; } });
    expect((await parseReceiptImage([chunk()])).items).toHaveLength(3);
  });

  it.each([['a tiny difference', { total: 12.5 }], ['no total', { total: null }]])('%s costs no extra call', async (_, o) => {
    const g = installFakeGemini({ parse: () => sampleReceipt(o) });
    await parseReceiptImage([chunk()]);
    expect(g.calls).toHaveLength(1);
  });
});

describe('waived delivery fees', () => {
  const item = (name, price, quantity = 1) => ({ name, raw_name: name, price, quantity, discount: 0, category_group: 'Groceries', category: 'Snacks & Sweets' });
  const products = [item('Szynka', 7.29, 3), item('Reszta', 205.41)]; // 227.28
  const read = async (items, total = 227.69) => {
    const g = installFakeGemini({ parse: () => sampleReceipt({ items, total }) });
    return { names: (await parseReceiptImage([chunk('1'), chunk('2')])).items.map(i => i.name), calls: g.calls.length };
  };

  it('the real Glovo case: crossed-out delivery charged in both reads is dropped, services kept', async () => {
    const r = await read([...products, item('Delivery', 5.99), item('Services', 0.67)]);
    expect(r).toEqual({ names: ['Szynka', 'Reszta', 'Services'], calls: 2 });
  });
  it('several waived fees', async () => {
    expect((await read([...products, item('Dostawa', 5.99), item('Opłata serwisowa', 3.99)], 227.28)).names).toEqual(['Szynka', 'Reszta']);
  });
  it('a fee that was really paid stays', async () => {
    expect(await read([...products, item('Delivery', 5.99)], 233.27)).toEqual({ names: ['Szynka', 'Reszta', 'Delivery'], calls: 1 });
  });
  it('a gap the fee does not explain is left for Review to show', async () => {
    expect((await read([...products, products[0], item('Delivery', 5.99)], 233.27)).names).toContain('Delivery');
  });
  it('products are never dropped, even when one matches the gap', async () => {
    expect((await read([...products, item('Pizza', 5.99)], 227.28)).names).toContain('Pizza');
  });
  it('no printed total: nothing is dropped', async () => {
    expect((await read([...products, item('Delivery', 5.99)], null)).names).toContain('Delivery');
  });
  it('a 0.00 fee gets no line', async () => {
    expect((await read([...products, item('Delivery', 0)], 227.28)).names).toEqual(['Szynka', 'Reszta']);
  });
});
