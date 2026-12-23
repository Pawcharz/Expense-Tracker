// A scan the phone interrupts (screen off, page killed) is kept on the device
// and can be continued. Real IndexedDB in Chromium; fake Gemini and Supabase.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import '../../src/index.css';
import { createFakeSupabase } from '../helpers/fakeSupabase.js';
import { installFakeGemini, sampleReceipt } from '../helpers/fakeGemini.js';
import { makeImage } from '../helpers/images.js';
import { APP_VERSION } from '../../src/lib/appUpdate.js';
import { savePendingScan, listPendingScans } from '../../src/lib/pendingScan.js';

const fake = vi.hoisted(() => ({ current: null }));
vi.mock('../../src/lib/supabase.js', () => ({
  supabase: {
    from: (...a) => fake.current.supabase.from(...a),
    storage: { from: (...a) => fake.current.supabase.storage.from(...a) },
  },
}));
vi.mock('../../src/hooks/useAuth.jsx', () => ({ useAuth: () => ({ user: { id: 'user-1' }, loading: false }) }));
vi.mock('../../src/hooks/useLanguage.jsx', async () => {
  const en = (await import('../../src/locales/en.js')).default;
  return { useLanguage: () => ({ language: 'en', t: (k) => en[k] ?? k }) };
});
const { default: Scan } = await import('../../src/pages/Scan.jsx');

function ReviewProbe() {
  const { state } = useLocation();
  return <pre data-testid="review-state">{JSON.stringify({ parsedData: state?.parsedData, imageUrl: state?.imageUrl, pendingScanId: state?.pendingScanId })}</pre>;
}
const renderScan = () => render(
  <MemoryRouter><Routes>
    <Route path="/" element={<Scan />} />
    <Route path="/review" element={<ReviewProbe />} />
  </Routes></MemoryRouter>
);
const reviewState = async () => JSON.parse((await screen.findByTestId('review-state', {}, { timeout: 10000 })).textContent);

let hidden = false;
function setHidden(v) { hidden = v; document.dispatchEvent(new Event('visibilitychange')); }

let gemini;
beforeEach(async () => {
  await new Promise(r => { const q = indexedDB.deleteDatabase('receipt-tracker'); q.onsuccess = q.onerror = q.onblocked = r; });
  fake.current = createFakeSupabase();
  gemini = installFakeGemini();
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete document.hidden; });

async function scanPhoto() {
  await userEvent.upload(document.querySelector('input[capture]'), await makeImage(1000, 1400));
  const btn = await screen.findByRole('button', { name: /Use full image/ });
  await userEvent.click(btn);
}

describe('pending scans', () => {
  it('a normal scan keeps a recovery copy with Gemini\'s answer until the receipt is saved', async () => {
    renderScan();
    await scanPhoto();
    const state = await reviewState();
    expect(state.pendingScanId).toBeTruthy();
    const [job] = await listPendingScans('user-1');
    expect(job.id).toBe(state.pendingScanId);
    expect(job.parsedData.total).toBe(12.47);
    expect(job.fileName).toMatch(/^user-1\//);
    expect(job.files).toHaveLength(1);
  });

  it('screen goes off and the request is cut -> retried automatically when the screen is back', async () => {
    const realFetch = globalThis.fetch;
    let cut = true;
    vi.stubGlobal('fetch', async (...a) => {
      if (cut) { await new Promise(r => setTimeout(r, 200)); throw new TypeError('Failed to fetch'); }
      return realFetch(...a);
    });
    renderScan();
    await scanPhoto();
    setHidden(true);
    await new Promise(r => setTimeout(r, 600)); // the request fails while hidden
    expect(screen.queryByText('Failed to fetch')).toBeNull();
    cut = false;
    setHidden(false);
    const state = await reviewState();
    expect(state.parsedData.total).toBe(12.47);
  });

  it('page was killed mid-scan -> banner on next open -> Continue finishes it', async () => {
    const file = await makeImage(1000, 1400);
    await savePendingScan({ id: 'job-1', userId: 'user-1', language: 'en', files: [file], createdAt: Date.now() });
    renderScan();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const state = await reviewState();
    expect(state.pendingScanId).toBe('job-1');
    expect(gemini.count('parse')).toBe(1);
    expect(fake.current.state.uploads).toHaveLength(1);
  });

  it('done steps are not repeated: Gemini answer and upload kept -> straight to Review', async () => {
    const file = await makeImage(1000, 1400);
    await savePendingScan({
      id: 'job-2', userId: 'user-1', language: 'en', files: [file], createdAt: Date.now(),
      parsedData: sampleReceipt({ total: 99.99 }), parsedBy: APP_VERSION, fileName: 'user-1/old.jpg', storedFile: file,
    });
    renderScan();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const state = await reviewState();
    expect(state.parsedData.total).toBe(99.99);
    expect(state.imageUrl).toBe('https://storage.test.invalid/receipts/user-1/old.jpg');
    expect(gemini.calls).toHaveLength(0);
    expect(fake.current.state.uploads).toHaveLength(0);
  });

  it('an answer from an older app version is read again, without a second upload', async () => {
    const file = await makeImage(1000, 1400);
    await savePendingScan({
      id: 'job-old', userId: 'user-1', language: 'en', files: [file], createdAt: Date.now(),
      parsedData: sampleReceipt({ total: 99.99 }), parsedBy: 'older', fileName: 'user-1/old.jpg', storedFile: file,
    });
    renderScan();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect((await reviewState()).parsedData.total).toBe(12.47);
    expect(gemini.count('parse')).toBe(1);
    expect(fake.current.state.uploads).toHaveLength(0);
  });

  it('Discard removes the unfinished scan', async () => {
    await savePendingScan({ id: 'job-3', userId: 'user-1', files: [await makeImage(10, 10)], createdAt: Date.now() });
    renderScan();
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(async () => expect(await listPendingScans('user-1')).toHaveLength(0));
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('another user\'s unfinished scan is not offered', async () => {
    await savePendingScan({ id: 'job-4', userId: 'someone-else', files: [], createdAt: Date.now() });
    renderScan();
    await new Promise(r => setTimeout(r, 300));
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('error while the screen is on -> error shown, and Continue retries without a new photo', async () => {
    gemini = installFakeGemini({ failWith: { status: 503, message: 'The model is overloaded' } });
    renderScan();
    await scanPhoto();
    await screen.findByText('The model is overloaded', {}, { timeout: 10000 });
    gemini = installFakeGemini();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const state = await reviewState();
    expect(state.parsedData.total).toBe(12.47);
    // the photo was already uploaded the first time: not uploaded again
    expect(fake.current.state.uploads).toHaveLength(1);
  });
});
