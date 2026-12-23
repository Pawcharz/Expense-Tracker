// Simulated Review -> Save: what gets written to the database when the user
// confirms a scanned receipt. Supabase is a fake that records the inserts.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '../../src/index.css';
import { createFakeSupabase } from '../helpers/fakeSupabase.js';
import { sampleReceipt } from '../helpers/fakeGemini.js';

const fake = vi.hoisted(() => ({ current: null }));

vi.mock('../../src/lib/supabase.js', () => ({
  supabase: { from: (...a) => fake.current.supabase.from(...a) },
}));
vi.mock('../../src/hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: { id: 'user-1' }, loading: false }),
}));
vi.mock('../../src/hooks/useLanguage.jsx', async () => {
  const en = (await import('../../src/locales/en.js')).default;
  return { useLanguage: () => ({ language: 'en', t: (k) => en[k] ?? k }) };
});
vi.mock('../../src/hooks/useCurrency.jsx', () => ({
  useCurrency: () => ({
    displayCurrency: 'PLN',
    supportedCurrencies: ['PLN', 'EUR', 'USD'],
    toDisplay: (a) => a,
    format: (a, c) => `${Number(a).toFixed(2)} ${c || 'PLN'}`,
    formatDisplay: (a) => `${Number(a).toFixed(2)} PLN`,
  }),
}));

const { default: Review } = await import('../../src/pages/Review.jsx');

const GROUPS = [{ id: 'g1', name: 'Groceries', color: '#0f0' }, { id: 'g2', name: 'Other', color: '#999' }];
const CATS = [
  { id: 'c-dairy', name: 'Dairy & Eggs', group_id: 'g1', category_groups: { name: 'Groceries', color: '#0f0' } },
  { id: 'c-bread', name: 'Bread & Bakery', group_id: 'g1', category_groups: { name: 'Groceries', color: '#0f0' } },
  { id: 'c-unc', name: 'Uncategorized', group_id: 'g2', category_groups: { name: 'Other', color: '#999' } },
];

function renderReview(state) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/review', state }]}>
      <Routes>
        <Route path="/" element={<div data-testid="scan-page" />} />
        <Route path="/review" element={<Review />} />
        <Route path="/history" element={<div data-testid="history-page" />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  fake.current = createFakeSupabase();
  fake.current.state.results['category_groups.select'] = { data: GROUPS, error: null };
  fake.current.state.results['categories.select'] = { data: CATS, error: null };
});
afterEach(() => cleanup());

async function waitForCategories() {
  await waitFor(() => expect(fake.current.queriesTo('categories')).toHaveLength(1));
  // let the state update from fetchCategoryData land
  await new Promise(r => setTimeout(r, 50));
}

describe('Review -> Save receipt', () => {
  it('saves the receipt, then its items with category ids, then opens History', async () => {
    renderReview({ parsedData: sampleReceipt(), imageUrl: 'https://storage.test.invalid/receipts/user-1/x.jpg' });
    await waitForCategories();
    await userEvent.click(screen.getByRole('button', { name: /Save receipt/ }));
    await screen.findByTestId('history-page');

    const [receiptInsert] = fake.current.queriesTo('receipts', 'insert');
    const row = receiptInsert.ops.find(o => o[0] === 'insert')[1];
    expect(row).toMatchObject({
      user_id: 'user-1', store: 'Biedronka', currency: 'PLN', kind: 'normal',
      image_url: 'https://storage.test.invalid/receipts/user-1/x.jpg',
    });
    // total = 3.49*1 - 0 + 4.99*2 - 1.00 = 12.47, recomputed from the items
    expect(row.total).toBe(12.47);
    expect(new Date(row.date).getTime()).toBe(new Date('2026-12-10T18:42').getTime());

    const [itemsInsert] = fake.current.queriesTo('items', 'insert');
    const items = itemsInsert.ops.find(o => o[0] === 'insert')[1];
    expect(items).toEqual([
      { receipt_id: 'new-receipts-id', name: 'Mleko', raw_name: 'MLEKO 2% 1L', price: 3.49, discount: 0, quantity: 1, category_id: 'c-dairy' },
      { receipt_id: 'new-receipts-id', name: 'Chleb', raw_name: 'CHLEB ZYTNI x2', price: 4.99, discount: 1, quantity: 2, category_id: 'c-bread' },
    ]);
  });

  it('a category Gemini invented is saved without a category (null), not rejected', async () => {
    const data = sampleReceipt({ items: [{ name: 'X', raw_name: 'X', price: 1, discount: 0, quantity: 1, category_group: 'Groceries', category: 'Made Up' }] });
    renderReview({ parsedData: data, imageUrl: null });
    await waitForCategories();
    await userEvent.click(screen.getByRole('button', { name: /Save receipt/ }));
    await screen.findByTestId('history-page');
    const items = fake.current.queriesTo('items', 'insert')[0].ops.find(o => o[0] === 'insert')[1];
    expect(items[0].category_id).toBeNull();
  });

  it('a receipt without a date gets today\'s date and is marked as auto-set', async () => {
    renderReview({ parsedData: sampleReceipt({ date: null, date_on_receipt: false }) });
    await waitForCategories();
    expect(screen.getByText(/No date found on receipt/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Save receipt/ }));
    await screen.findByTestId('history-page');
    const row = fake.current.queriesTo('receipts', 'insert')[0].ops.find(o => o[0] === 'insert')[1];
    expect(Math.abs(new Date(row.date).getTime() - Date.now())).toBeLessThan(2 * 60 * 1000);
  });

  it('database error on save -> message shown, stays on Review', async () => {
    fake.current.state.results['receipts.insert'] = { data: null, error: { message: 'RLS says no' } };
    renderReview({ parsedData: sampleReceipt() });
    await waitForCategories();
    await userEvent.click(screen.getByRole('button', { name: /Save receipt/ }));
    await screen.findByText('RLS says no');
    expect(fake.current.queriesTo('items', 'insert')).toHaveLength(0);
  });

  it('opening Review with no scan data goes back to Scan', async () => {
    renderReview(undefined);
    await screen.findByTestId('scan-page');
  });
});

describe('Review -> Save clears the recovery copy', () => {
  it('deletes the pending scan once the receipt is saved', async () => {
    const { savePendingScan, listPendingScans } = await import('../../src/lib/pendingScan.js');
    await savePendingScan({ id: 'job-r', userId: 'user-1', files: [], createdAt: Date.now() });
    renderReview({ parsedData: sampleReceipt(), imageUrl: null, pendingScanId: 'job-r' });
    await waitForCategories();
    await userEvent.click(screen.getByRole('button', { name: /Save receipt/ }));
    await screen.findByTestId('history-page');
    expect(await listPendingScans('user-1')).toHaveLength(0);
  });

  it('a failed save keeps it', async () => {
    const { savePendingScan, listPendingScans } = await import('../../src/lib/pendingScan.js');
    await savePendingScan({ id: 'job-s', userId: 'user-1', files: [], createdAt: Date.now() });
    fake.current.state.results['receipts.insert'] = { data: null, error: { message: 'RLS says no' } };
    renderReview({ parsedData: sampleReceipt(), pendingScanId: 'job-s' });
    await waitForCategories();
    await userEvent.click(screen.getByRole('button', { name: /Save receipt/ }));
    await screen.findByText('RLS says no');
    expect((await listPendingScans('user-1')).map(j => j.id)).toContain('job-s');
  });
});

describe('Review: items vs the printed total', () => {
  it.each([[15, '15.00'], [10, '10.00']])('printed %d: warns, and one tap saves the printed total', async (printed) => {
    renderReview({ parsedData: sampleReceipt({ total: printed }) });
    await waitForCategories();
    await userEvent.click(screen.getByRole('button', { name: 'Match the receipt' }));
    expect(screen.queryByRole('button', { name: 'Match the receipt' })).toBeNull();
    expect(document.querySelector('.total-amount').textContent).toContain(printed.toFixed(2));
  });

  it('says nothing when they agree or no total was read', async () => {
    renderReview({ parsedData: sampleReceipt() });
    await waitForCategories();
    expect(screen.queryByRole('button', { name: 'Match the receipt' })).toBeNull();
    cleanup();
    renderReview({ parsedData: sampleReceipt({ total: null }) });
    await waitForCategories();
    expect(screen.queryByRole('button', { name: 'Match the receipt' })).toBeNull();
  });
});
