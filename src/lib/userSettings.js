import { supabase } from './supabase';

// The user_settings row is needed by both the language and the currency
// providers at startup. This fetches it once for both, and keeps a copy in
// localStorage so the next start shows the right language and currency at
// once, before the network answers.
const CACHE_KEY = 'user_settings_v1';
let inflight = null;
let inflightUser = null;

export function cachedSettings(userId) {
  if (!userId) return null;
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    return c && c.user_id === userId ? c : null;
  } catch {
    return null;
  }
}

export function rememberSettings(userId, patch) {
  if (!userId) return;
  try {
    const next = { ...(cachedSettings(userId) || {}), ...patch, user_id: userId };
    localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: the cache is only a speed-up
  }
}

// Resolves to the row, or null when the user has none yet.
export function fetchUserSettings(userId) {
  if (inflight && inflightUser === userId) return inflight;
  inflightUser = userId;
  inflight = Promise.resolve(
    supabase.from('user_settings').select('*').eq('user_id', userId).single()
  ).then(({ data }) => {
    if (data) rememberSettings(userId, data);
    return data ?? null;
  }, () => null);
  const mine = inflight;
  mine.finally(() => { if (inflight === mine) inflight = null; });
  return mine;
}
