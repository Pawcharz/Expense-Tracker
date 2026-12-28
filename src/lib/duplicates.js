import { supabase } from './supabase';

const AMOUNT_TOLERANCE = 0.01;
const DAY_MS = 24 * 60 * 60 * 1000;

function localDayKey(d) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Fetch the user's existing receipts that could collide with the given
 * transactions (same date window, padded by 2 days on each side so that bank
 * posting delays are covered).
 */
export async function fetchExistingReceiptsAround(userId, transactions) {
  const dates = transactions
    .map(tx => (tx.date ? new Date(tx.date) : null))
    .filter(d => d && !isNaN(d.getTime()));
  if (dates.length === 0) return [];

  const min = new Date(Math.min(...dates.map(d => d.getTime())) - 2 * DAY_MS);
  const max = new Date(Math.max(...dates.map(d => d.getTime())) + 2 * DAY_MS);

  // Supabase returns at most 1000 rows per request; a long history needs more.
  const PAGE = 1000;
  const all = [];
  for (;;) {
    const { data, error } = await supabase
      .from('receipts')
      .select('id, store, date, total, currency')
      .eq('user_id', userId)
      .gte('date', min.toISOString())
      .lte('date', max.toISOString())
      .order('id')
      .range(all.length, all.length + PAGE - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < PAGE) return all;
  }
}

function sameName(a, b) {
  const norm = v => (v || '').trim().toLowerCase();
  return norm(a) !== '' && norm(a) === norm(b);
}

function sameMoney(aAmount, aCurrency, bAmount, bCurrency) {
  // The small extra allows for floating-point error (0.03 - 0.02 > 0.01).
  if (!(Math.abs(aAmount - bAmount) <= AMOUNT_TOLERANCE + 1e-9)) return false;
  return !aCurrency || !bCurrency || aCurrency === bCurrency;
}

/**
 * Match transactions against existing receipts. Returns one result per
 * transaction: null, or { receipt, level } where level is:
 *   'exact' — same amount (±0.01), same currency, same calendar day
 *   'near'  — same amount, same currency, within ±2 days (bank posting lag)
 *
 * Each receipt matches at most ONE transaction: with two rides for the same
 * price on one day and only one of them saved, the other still counts as new.
 * Same day wins over another day, then same store, then the closest time.
 */
export function matchDuplicates(transactions, existing) {
  const pairs = [];
  transactions.forEach((tx, index) => {
    if (!tx.date || tx.amount == null) return;
    const txDate = new Date(tx.date);
    if (isNaN(txDate.getTime())) return;
    for (const receipt of existing) {
      if (!sameMoney(tx.amount, tx.currency, parseFloat(receipt.total), receipt.currency)) continue;
      const rDate = new Date(receipt.date);
      const apart = Math.abs(rDate.getTime() - txDate.getTime());
      const exact = localDayKey(rDate) === localDayKey(txDate);
      if (!exact && !(apart <= 2 * DAY_MS)) continue;
      pairs.push({ index, receipt, exact, named: sameName(tx.merchant, receipt.store), apart });
    }
  });
  pairs.sort((a, b) => (b.exact - a.exact) || (b.named - a.named) || (a.apart - b.apart));

  const result = transactions.map(() => null);
  const taken = new Set();
  for (const { index, receipt, exact } of pairs) {
    if (result[index] || taken.has(receipt.id)) continue;
    result[index] = { receipt, level: exact ? 'exact' : 'near' };
    taken.add(receipt.id);
  }
  return result;
}

function samePayment(a, b) {
  if (!sameMoney(a.amount, a.currency, b.amount, b.currency)) return false;
  if (!a.date || !b.date) {
    return !a.date && !b.date && sameName(a.merchant, b.merchant) && sameName(a.raw_description, b.raw_description);
  }
  if (a.time_on_screen && b.time_on_screen) return a.date === b.date;
  return a.date.slice(0, 10) === b.date.slice(0, 10)
    && (sameName(a.merchant, b.merchant) || sameName(a.raw_description, b.raw_description));
}

/**
 * Find payments that show up in more than one picture, e.g. screenshots taken
 * while scrolling a list. `pictures` is a list of transaction lists; returns
 * lists of booleans of the same shape, true for a repeat of an earlier picture.
 * Equal rows WITHIN one picture are separate payments and are never repeats.
 */
export function findRepeats(pictures) {
  const seen = [];
  return pictures.map(transactions => {
    const taken = new Set();   // each earlier payment explains one row here
    const fresh = [];
    const flags = transactions.map(tx => {
      const i = seen.findIndex((s, n) => !taken.has(n) && samePayment(tx, s));
      if (i === -1) { fresh.push(tx); return false; }
      taken.add(i);
      return true;
    });
    seen.push(...fresh);
    return flags;
  });
}
