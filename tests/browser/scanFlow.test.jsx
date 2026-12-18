// Simulated end-to-end runs of the Scan page in Chromium: real image decoding,
// real crop dialog and real React routing; Gemini and Supabase are fakes that
// record what the app sends. Nothing leaves the machine.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import '../../src/index.css';
import { createFakeSupabase } from '../helpers/fakeSupabase.js';
import { installFakeGemini, sampleReceipt } from '../helpers/fakeGemini.js';
import { makeImage, bitmapFrom, isRed, colourAt } from '../helpers/images.js';
import { planChunks } from '../../src/lib/gemini.js';

const fake = vi.hoisted(() => ({ current: null }));

vi.mock('../../src/lib/supabase.js', () => ({
  supabase: {
    from: (...a) => fake.current.supabase.from(...a),
    storage: { from: (...a) => fake.current.supabase.storage.from(...a) },
    auth: { getSession: (...a) => fake.current.supabase.auth.getSession(...a) },
  },
}));
vi.mock('../../src/hooks/useAuth.jsx', () => ({
  useAuth: () => ({ user: { id: 'user-1' }, loading: false }),
}));
vi.mock('../../src/hooks/useLanguage.jsx', async () => {
  const en = (await import('../../src/locales/en.js')).default;
  return { useLanguage: () => ({ language: 'pl', t: (k) => en[k] ?? k }) };
});

const { default: Scan } = await import('../../src/pages/Scan.jsx');

function ReviewProbe() {
  const { state } = useLocation();
  return <pre data-testid="review-state">{JSON.stringify({ parsedData: state?.parsedData, imageUrl: state?.imageUrl })}</pre>;
}

function renderScan() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<Scan />} />
        <Route path="/review" element={<ReviewProbe />} />
        <Route path="/receipt/:id" element={<div data-testid="receipt-page" />} />
      </Routes>
    </MemoryRouter>
  );
}

const cameraInput = () => document.querySelector('input[capture]');

async function pickPhoto(file) {
  await userEvent.upload(cameraInput(), file);
  await screen.findByText(/^Crop receipt/);
}

async function clickWhenEnabled(name) {
  const btn = await screen.findByRole('button', { name });
  await waitFor(() => expect(btn).not.toBeDisabled());
  await userEvent.click(btn);
}

async function reviewState() {
  const el = await screen.findByTestId('review-state', {}, { timeout: 10000 });
  return JSON.parse(el.textContent);
}

let gemini;
beforeEach(() => {
  fake.current = createFakeSupabase();
  gemini = installFakeGemini();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Scan: one photo', () => {
  it('camera photo -> crop & scan -> one Gemini call -> Review gets the parsed receipt', async () => {
    renderScan();
    await pickPhoto(await makeImage(3000, 4000));
    await clickWhenEnabled(/Crop & scan/);
    const state = await reviewState();

    expect(gemini.calls.map(c => c.type)).toEqual(['parse']);
    expect(state.parsedData.total).toBe(12.47);
    expect(state.parsedData.items).toHaveLength(2);

    const [up] = fake.current.state.uploads;
    expect(fake.current.state.uploads).toHaveLength(1);
    expect(up.bucket).toBe('receipts');
    expect(up.path).toMatch(/^user-1\/[0-9a-f-]{36}\.jpg$/);
    expect(up.opts.contentType).toBe('image/jpeg');
    expect(state.imageUrl).toBe(`https://storage.test.invalid/receipts/${up.path}`);
    // A 12 MP photo is stored at the width Gemini reads, not full size.
    const bmp = await bitmapFrom(up.file);
    expect([bmp.width, bmp.height]).toEqual([1920, 2560]);
  });

  it('"Use full image" on a PNG screenshot stores a JPEG of the same size', async () => {
    renderScan();
    await pickPhoto(await makeImage(1080, 2400, { type: 'image/png', name: 'Screenshot_1.png' }));
    await clickWhenEnabled(/Use full image/);
    await reviewState();
    const [up] = fake.current.state.uploads;
    expect(up.path).toMatch(/\.jpg$/);
    expect(up.opts.contentType).toBe('image/jpeg');
    const bmp = await bitmapFrom(up.file);
    expect([bmp.width, bmp.height]).toEqual([1080, 2400]);
    // A single phone screenshot goes to Gemini in one piece.
    expect([gemini.count('ocr'), gemini.count('merge'), gemini.count('parse')]).toEqual([0, 0, 1]);
  });

  it('rotate turns a landscape photo upright before it is scanned', async () => {
    renderScan();
    await pickPhoto(await makeImage(1600, 1200));
    await clickWhenEnabled(/Rotate/);
    await clickWhenEnabled(/Crop & scan/);
    await reviewState();
    const bmp = await bitmapFrom(fake.current.state.uploads[0].file);
    expect([bmp.width, bmp.height]).toEqual([1200, 1600]);
  });

  it('cancel in the crop dialog does nothing', async () => {
    renderScan();
    await pickPhoto(await makeImage(1000, 1000));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText(/^Crop receipt/)).toBeNull());
    expect(fake.current.state.uploads).toHaveLength(0);
    expect(gemini.calls).toHaveLength(0);
  });
});

describe('Scan: long receipts', () => {
  for (const [label, w, h] of [['Glovo 5:1', 1080, 5400], ['Glovo 10:1', 1080, 10800], ['Glovo 20:1', 1080, 21600]]) {
    it(`${label} screenshot -> one Gemini call carrying every slice`, async () => {
      renderScan();
      await pickPhoto(await makeImage(w, h, { type: 'image/png' }));
      await clickWhenEnabled(/Use full image/);
      await reviewState();
      const n = planChunks(w, h).slices.length;
      expect([gemini.count('ocr'), gemini.count('merge'), gemini.count('parse')]).toEqual([0, 0, 1]);
      expect(gemini.calls[0].images).toHaveLength(n);
    });
  }

  it('three photos of one receipt -> one stitched upload, one Gemini call with every slice', async () => {
    renderScan();
    const photos = [await makeImage(1200, 1600), await makeImage(1200, 1600), await makeImage(1200, 3000)];
    await pickPhoto(photos[0]);
    await clickWhenEnabled(/Add page/);
    await waitFor(() => expect(screen.queryByText(/^Crop receipt/)).toBeNull());
    await pickPhoto(photos[1]);
    await clickWhenEnabled(/Add page/);
    await waitFor(() => expect(screen.queryByText(/^Crop receipt/)).toBeNull());
    await pickPhoto(photos[2]);
    await clickWhenEnabled(/Scan 3 pages/);
    await reviewState();

    expect(fake.current.state.uploads).toHaveLength(1);
    const up = fake.current.state.uploads[0];
    expect(up.file.name).toBe('receipt-stitched.jpg');
    const bmp = await bitmapFrom(up.file);
    expect(isRed(colourAt(bmp, bmp.width / 2, 3))).toBe(true);

    const slices = [[1200, 1600], [1200, 1600], [1200, 3000]].reduce((s, [w, h]) => s + planChunks(w, h).slices.length, 0);
    expect([gemini.count('ocr'), gemini.count('merge'), gemini.count('parse')]).toEqual([0, 0, 1]);
    expect(gemini.calls[0].images).toHaveLength(slices);
  });

  it('queued pages can be scanned from the strip button', async () => {
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Add page/);
    await waitFor(() => expect(screen.queryByText(/^Crop receipt/)).toBeNull());
    await clickWhenEnabled(/Scan 1 pages/);
    await reviewState();
    expect(fake.current.state.uploads).toHaveLength(1);
    expect(gemini.count('parse')).toBe(1);
  });
});

describe('Scan: pasting a screenshot', () => {
  it('Ctrl+V with an image opens the crop dialog', async () => {
    renderScan();
    const file = await makeImage(1080, 2400, { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    fireEvent(window, new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    await screen.findByText(/^Crop receipt/);
    await clickWhenEnabled(/Use full image/);
    await reviewState();
    expect(fake.current.state.uploads[0].path).toMatch(/\.jpg$/);
  });
});

describe('Scan: duplicates', () => {
  it('same date and total already saved -> asks first; "Add anyway" continues', async () => {
    fake.current.state.results['receipts.select'] = {
      data: [{ id: 'old-1', store: 'Biedronka', date: '2026-12-10T18:42', total: 12.47 }], error: null,
    };
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await screen.findByText('Possible duplicate', {}, { timeout: 10000 });
    const q = fake.current.queriesTo('receipts', 'select')[0];
    expect(q.ops).toEqual(expect.arrayContaining([
      ['eq', 'user_id', 'user-1'], ['eq', 'date', '2026-12-10T18:42'],
    ]));
    await userEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
    await reviewState();
  });

  it('no date on the receipt -> no duplicate check', async () => {
    gemini = installFakeGemini({ parse: () => sampleReceipt({ date_on_receipt: false, date: null }) });
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await reviewState();
    expect(fake.current.queriesTo('receipts')).toHaveLength(0);
  });
});

describe('Scan: failures', () => {
  it('Gemini error -> message shown, stays on Scan, can try again', async () => {
    gemini = installFakeGemini({ failWith: { status: 503, message: 'The model is overloaded' } });
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await screen.findByText('The model is overloaded', {}, { timeout: 10000 });
    expect(screen.queryByTestId('review-state')).toBeNull();
    expect(screen.queryByText('Reading receipt…')).toBeNull();
    // Current behaviour: the photo was already uploaded, so it stays in storage
    // with no receipt pointing to it.
    expect(fake.current.state.uploads).toHaveLength(1);
  });

  it('upload error -> message shown, no navigation', async () => {
    fake.current.state.uploadError = new Error('Storage unavailable');
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await screen.findByText('Storage unavailable', {}, { timeout: 10000 });
    expect(screen.queryByTestId('review-state')).toBeNull();
    // Gemini runs alongside the upload; let its call finish inside this test.
    await waitFor(() => expect(gemini.count('parse')).toBe(1));
  });

  it('undecodable photo (HEIC) skipped past the crop -> readable error', async () => {
    renderScan();
    const heic = new File([new Uint8Array(64)], 'IMG_1.heic', { type: 'image/heic' });
    await userEvent.upload(cameraInput(), heic);
    await screen.findByText(/^Crop receipt/);
    await userEvent.click(screen.getByRole('button', { name: /Use full image/ }));
    await screen.findByText('Failed to load image', {}, { timeout: 10000 });
    expect(gemini.calls).toHaveLength(0);
  });
});

describe('Scan: upload and Gemini run side by side', () => {
  it('Gemini starts while the upload is still running', async () => {
    fake.current.state.uploadDelayMs = 1500;
    let uploadDoneWhenGeminiStarted = null;
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args) => {
      if (uploadDoneWhenGeminiStarted === null) uploadDoneWhenGeminiStarted = fake.current.state.uploads[0]?.done === true;
      return realFetch(...args);
    });
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await reviewState();
    expect(uploadDoneWhenGeminiStarted).toBe(false);
  });

  it('Review opens only after the upload has finished, even if Gemini is faster', async () => {
    fake.current.state.uploadDelayMs = 1500;
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await reviewState();
    expect(fake.current.state.uploads[0].done).toBe(true);
  });

  it('upload fails while Gemini succeeds -> error shown, no Review', async () => {
    fake.current.state.uploadError = new Error('Storage unavailable');
    fake.current.state.uploadDelayMs = 800;
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await screen.findByText('Storage unavailable', {}, { timeout: 10000 });
    expect(gemini.count('parse')).toBe(1);
    expect(screen.queryByTestId('review-state')).toBeNull();
  });

  it('Gemini fails while the upload is slow -> error shown once the upload settles', async () => {
    gemini = installFakeGemini({ failWith: { status: 503, message: 'The model is overloaded' } });
    fake.current.state.uploadDelayMs = 800;
    renderScan();
    await pickPhoto(await makeImage(1000, 1400));
    await clickWhenEnabled(/Crop & scan/);
    await screen.findByText('The model is overloaded', {}, { timeout: 10000 });
    expect(screen.queryByTestId('review-state')).toBeNull();
  });
});
