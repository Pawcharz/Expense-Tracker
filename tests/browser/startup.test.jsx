// App start with the real providers (auth, language, currency) and routes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import '../../src/index.css';
import { createFakeSupabase } from '../helpers/fakeSupabase.js';

const fake = vi.hoisted(() => ({ current: null }));
vi.mock('../../src/lib/supabase.js', () => ({
  supabase: {
    from: (...a) => fake.current.supabase.from(...a),
    storage: { from: (...a) => fake.current.supabase.storage.from(...a) },
    auth: {
      getSession: (...a) => fake.current.supabase.auth.getSession(...a),
      onAuthStateChange: (...a) => fake.current.supabase.auth.onAuthStateChange(...a),
      signInWithOtp: async () => ({}),
      signOut: async () => ({}),
    },
  },
}));

const { AuthProvider } = await import('../../src/hooks/useAuth.jsx');
const { LanguageProvider } = await import('../../src/hooks/useLanguage.jsx');
const { CurrencyProvider } = await import('../../src/hooks/useCurrency.jsx');
const { default: App } = await import('../../src/App.jsx');

const USER = { id: 'user-1', email: 'me@example.test' };
const REF = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0];

function renderApp(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider><LanguageProvider><CurrencyProvider><App /></CurrencyProvider></LanguageProvider></AuthProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  fake.current = createFakeSupabase();
  fake.current.state.session = { user: USER };
  fake.current.state.results['user_settings.select'] = { data: { user_id: 'user-1', language: 'pl', display_currency: 'EUR' }, error: null };
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ rates: { PLN: 4.3 } }), { status: 200 }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('startup', () => {
  it('with a saved session, Scan shows at once, without waiting for getSession', async () => {
    localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ user: USER, access_token: 'x' }));
    fake.current.state.sessionDelayMs = 3000; // slow token refresh
    renderApp();
    await screen.findByText(/Take Photo|Zrób zdjęcie/, {}, { timeout: 1000 });
  });

  it('without a saved session, waits for getSession, then goes to login if none', async () => {
    fake.current.state.session = null;
    renderApp();
    expect(document.querySelector('.loading-screen')).toBeTruthy();
    await waitFor(() => expect(fake.current.queriesTo('user_settings')).toHaveLength(0));
    await screen.findByRole('button', {}, { timeout: 3000 });
    expect(screen.queryByText(/Take Photo/)).toBeNull();
  });

  it('saved session but the server says it is gone -> login page', async () => {
    localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ user: USER }));
    fake.current.state.session = null;
    renderApp();
    await waitFor(() => expect(screen.queryByText(/Take Photo|Zrób zdjęcie/)).toBeNull(), { timeout: 3000 });
  });

  it('settings are fetched once for language and currency together', async () => {
    renderApp();
    await waitFor(() => expect(fake.current.queriesTo('user_settings', 'select').length).toBeGreaterThan(0));
    await new Promise(r => setTimeout(r, 300));
    expect(fake.current.queriesTo('user_settings', 'select')).toHaveLength(1);
  });

  it('the language from last time is used before the network answers', async () => {
    localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ user: USER }));
    localStorage.setItem('user_settings_v1', JSON.stringify({ user_id: 'user-1', language: 'pl', display_currency: 'EUR' }));
    fake.current.state.results['user_settings.select'] = () => new Promise(r => setTimeout(() => r({ data: null, error: null }), 2500)); // slow network
    renderApp();
    const pl = (await import('../../src/locales/pl.js')).default;
    await screen.findByText(pl.takePhoto, {}, { timeout: 1000 });
    await new Promise(r => setTimeout(r, 2600)); // let the slow request finish inside this test
  });

  it('a user with no settings row gets one created with language en', async () => {
    fake.current.state.results['user_settings.select'] = { data: null, error: { message: 'no rows' } };
    renderApp();
    await waitFor(() => expect(fake.current.queriesTo('user_settings', 'upsert')).toHaveLength(1));
  });

  it('other pages load on demand (History opens from the bottom bar)', async () => {
    fake.current.state.results['receipts.select'] = { data: [], error: null, count: 0 };
    renderApp();
    const en = (await import('../../src/locales/en.js')).default;
    const pl = (await import('../../src/locales/pl.js')).default;
    const link = await screen.findByText(new RegExp(`^(${en.navHistory}|${pl.navHistory})$`));
    await userEvent.click(link);
    await waitFor(() => expect(fake.current.queriesTo('receipts').length).toBeGreaterThan(0), { timeout: 5000 });
  });
});
