// The "add many" page in Chromium: pictures in, entries reviewed, receipts
// saved. Gemini and Supabase are fakes; nothing leaves the machine.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '../../src/index.css';
import { createFakeSupabase } from '../helpers/fakeSupabase.js';
import { installFakeGemini, sampleReceipt } from '../helpers/fakeGemini.js';
import { makeImage } from '../helpers/images.js';

const fake = vi.hoisted(() => ({ current: null }));

vi.mock('../../src/lib/supabase.js', () => ({
  supabase: {
    from: (...a) => fake.current.supabase.from(...a),
    storage: { from: (...a) => fake.current.supabase.storage.from(...a) },
  },
}));
const user = { id: 'user-1' };
vi.mock('../../src/hooks/useAuth.jsx', () => ({ useAuth: () => ({ user, loading: false }) }));
vi.mock('../../src/hooks/useLanguage.jsx', async () => {
  const en = (await import('../../src/locales/en.js')).default;
  return { useLanguage: () => ({ language: 'en', t: (k) => en[k] ?? k }) };
});
vi.mock('../../src/hooks/useCurrency.jsx', () => ({
  useCurrency: () => ({ displayCurrency: 'PLN', supportedCurrencies: ['PLN', 'EUR'], toDisplay: v => v, format: v => String(v) }),
}));

const { default: ImportStatement } = await import('../../src/pages/ImportStatement.jsx');
const { default: ReceiptDetail } = await import('../../src/pages/ReceiptDetail.jsx');

const ride = (date, amount, extra = {}) => ({
  merchant: 'Bolt', raw_description: 'Długa 1', date_on_screen: true, date, time_on_screen: true, amount,
  is_expense: true, is_own_transfer: false, currency: 'PLN', category_group: 'Transport',
  category: 'Taxi / Rideshare', kind: 'normal', ...extra,
});
const list = (...transactions) => ({ picture_type: 'list', currency: 'PLN', transactions });

// Pictures are told apart by their width, since they are read in parallel.
async function answerByWidth(answers) {
  const widths = new Map();
  const gemini = installFakeGemini({ parse: (c) => {
    const answer = answers[widths.get(c.images[0].data)];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(c) : answer;
  } });
  const { getImageChunks } = await import('../../src/lib/gemini.js');
  const files = [];
  for (const w of Object.keys(answers)) {
    const file = await makeImage(Number(w), 800, { type: 'image/png', name: `shot-${w}.png` });
    widths.set((await getImageChunks(file))[0].base64, w);
    files.push(file);
  }
  return { gemini, files };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/import']}>
      <Routes>
        <Route path="/import" element={<ImportStatement />} />
        <Route path="/history" element={<div data-testid="history" />} />
      </Routes>
    </MemoryRouter>
  );
}
const upload = files => userEvent.upload(screen.getByTestId('picture-input'), files);
const checks = () => [...document.querySelectorAll('.import-row-head input[type=checkbox]')].map(c => c.checked);
const inserted = table => fake.current.queriesTo(table, 'insert').map(q => q.ops.find(o => o[0] === 'insert')[1]);

beforeEach(() => { fake.current = createFakeSupabase(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Add many from pictures', () => {
  it('two overlapping Bolt screenshots: saved and repeated rides are unchecked, the rest are saved', async () => {
    fake.current.state.results['receipts.select'] = {
      data: [{ id: 'old-1', store: 'Bolt', date: new Date('2026-12-10T08:10').toISOString(), total: 15, currency: 'PLN' }], error: null,
    };
    const { files } = await answerByWidth({
      500: list(ride('2026-12-10T18:30', 15), ride('2026-12-10T08:10', 15), ride('2026-12-09T09:00', 22.5)),
      600: list(ride('2026-12-09T09:00', 22.5), ride('2026-12-08T10:00', 9.99)),
    });
    renderPage();
    await upload(files);
    await screen.findByText(/5 entries found, 1 already saved/, {}, { timeout: 10000 });
    expect(checks()).toEqual([true, false, true, false, true]);
    expect(screen.getByText('47.49 PLN')).toBeTruthy();
    expect(fake.current.state.uploads).toHaveLength(0);   // nothing stored before saving

    await userEvent.click(screen.getByRole('button', { name: 'Save 3 entries' }));
    await screen.findByTestId('history');
    const [receipts] = inserted('receipts');
    const [items] = inserted('items');
    expect(receipts.map(r => r.total)).toEqual([15, 22.5, 9.99]);
    expect(items.map(i => i.receipt_id)).toEqual(receipts.map(r => r.id));
    expect(fake.current.state.uploads).toHaveLength(2);
    expect(receipts[0].image_url).toBe(receipts[1].image_url);
    expect(receipts[2].image_url).not.toBe(receipts[0].image_url);
  });

  it('a list and a receipt together: the receipt keeps its items and adds up', async () => {
    const { files } = await answerByWidth({
      500: list(ride('2026-12-10T18:30', 15)),
      600: c => (c.text.includes('You are a receipt parser') ? sampleReceipt({ total: 12.5 }) : { picture_type: 'single_receipt', transactions: [] }),
    });
    renderPage();
    await upload(files);
    await screen.findByText(/Receipt with 2 items/, {}, { timeout: 10000 });
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 entries' }));
    await screen.findByTestId('history');
    const [receipts] = inserted('receipts');
    const lines = inserted('items')[0].filter(i => i.receipt_id === receipts[1].id);
    expect(lines).toHaveLength(3);
    expect(lines.reduce((s, i) => s + i.price * i.quantity - i.discount, 0)).toBeCloseTo(12.5);
  });

  it('one picture fails: the others are kept and the failure is shown', async () => {
    const { files } = await answerByWidth({ 500: list(ride('2026-12-10T18:30', 15)), 600: new Error('overloaded') });
    renderPage();
    await upload(files);
    await screen.findByText(/1 of 2 pictures could not be read/, {}, { timeout: 10000 });
    expect(checks()).toEqual([true]);
  });

  it('pictures added later are compared with the entries already there', async () => {
    const { files } = await answerByWidth({
      500: list(ride('2026-12-10T18:30', 15)),
      600: list(ride('2026-12-10T18:30', 15), ride('2026-12-08T10:00', 9)),
    });
    renderPage();
    await upload([files[0]]);
    await screen.findByText(/1 entries found/, {}, { timeout: 10000 });
    await upload([files[1]]);
    await screen.findByText(/3 entries found/, {}, { timeout: 10000 });
    expect(checks()).toEqual([true, false, true]);
  });

  it('items cannot be saved: the receipts are taken back', async () => {
    fake.current.state.results['items.insert'] = { data: null, error: new Error('items down') };
    const { files } = await answerByWidth({ 500: list(ride('2026-12-10T18:30', 15)) });
    renderPage();
    await upload(files);
    await userEvent.click(await screen.findByRole('button', { name: 'Save 1 entries' }, { timeout: 10000 }));
    await screen.findByText('items down');
    const [del] = fake.current.queriesTo('receipts', 'delete');
    expect(del.ops).toContainEqual(['in', 'id', inserted('receipts')[0].map(r => r.id)]);
  });
});

describe('Deleting an entry whose picture is shared', () => {
  for (const [label, others, removed] of [['others left -> picture kept', [{ id: 'r2' }], 0], ['last one -> picture removed', [], 1]]) {
    it(label, async () => {
      const remove = vi.fn(async () => ({ error: null }));
      const { supabase, state } = fake.current;
      supabase.storage.from = () => ({ remove });
      state.results['receipts.select'] = q => (q.ops.some(o => o[0] === 'single')
        ? { data: { id: 'r1', store: 'Bolt', total: 15, currency: 'PLN', kind: 'normal', date: '2026-12-10T10:00:00Z', image_url: 'https://storage.test.invalid/receipts/user-1/statements/a.jpg' }, error: null }
        : { data: others, error: null });
      render(
        <MemoryRouter initialEntries={['/receipt/r1']}>
          <Routes>
            <Route path="/receipt/:id" element={<ReceiptDetail />} />
            <Route path="/history" element={<div data-testid="history" />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findAllByText('Bolt');
      await userEvent.click(document.querySelector('.btn-danger'));
      await waitFor(() => expect(document.querySelector('.confirm-dialog')).toBeTruthy());
      await userEvent.click(document.querySelector('.confirm-dialog .btn-danger'));
      await screen.findByTestId('history');
      expect(remove).toHaveBeenCalledTimes(removed);
    });
  }
});
