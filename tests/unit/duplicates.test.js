import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/lib/supabase.js', () => ({ supabase: {} }));
const { matchDuplicates, findRepeats } = await import('../../src/lib/duplicates.js');

const ride = (date, amount, extra = {}) => ({
  merchant: 'Bolt', raw_description: 'Długa 1', date, time_on_screen: true, amount, currency: 'PLN', ...extra,
});
const saved = (id, date, total, extra = {}) => ({
  id, store: 'Bolt', date: new Date(date).toISOString(), total: String(total), currency: 'PLN', ...extra,
});
const brief = res => res.map(r => r && [r.receipt.id, r.level]);

describe('matchDuplicates', () => {
  it('same day and amount -> exact; within two days -> near; else null', () => {
    const existing = [saved('a', '2026-12-10T08:00', 15), saved('b', '2026-12-05T08:00', 20)];
    expect(brief(matchDuplicates([
      ride('2026-12-10T21:00', 15), ride('2026-12-06T08:00', 20), ride('2026-12-10T08:00', 16),
    ], existing))).toEqual([['a', 'exact'], ['b', 'near'], null]);
  });

  it('two equal rides on one day, one saved -> only the closest in time is a duplicate', () => {
    expect(brief(matchDuplicates(
      [ride('2026-12-10T18:30', 15), ride('2026-12-10T08:10', 15)],
      [saved('a', '2026-12-10T08:12', 15)],
    ))).toEqual([null, ['a', 'exact']]);
  });

  it('a same-day match wins over a neighbouring day, whatever the order', () => {
    expect(brief(matchDuplicates(
      [ride('2026-12-11T08:00', 15), ride('2026-12-10T20:00', 15)],
      [saved('a', '2026-12-10T23:00', 15)],
    ))).toEqual([null, ['a', 'exact']]);
  });

  it('prefers the receipt from the same store', () => {
    expect(brief(matchDuplicates([ride('2026-12-10T08:00', 15)], [
      saved('shop', '2026-12-10T08:00', 15, { store: 'Żabka' }), saved('bolt', '2026-12-10T12:00', 15),
    ]))).toEqual([['bolt', 'exact']]);
  });

  it('another currency or a missing date never matches', () => {
    expect(brief(matchDuplicates(
      [ride('2026-12-10T08:00', 15, { currency: 'EUR' }), ride(null, 15)],
      [saved('a', '2026-12-10T08:00', 15)],
    ))).toEqual([null, null]);
  });
});

describe('findRepeats', () => {
  it('flags rows seen on an earlier picture, never equal rows within one', () => {
    const a = ride('2026-12-10T08:00', 15);
    const b = ride('2026-12-09T08:00', 22);
    const c = ride('2026-12-08T08:00', 9);
    expect(findRepeats([[a, b], [{ ...b }, c]])).toEqual([[false, false], [true, false]]);
    expect(findRepeats([[a, { ...a }]])).toEqual([[false, false]]);
  });

  it('different times are different payments', () => {
    expect(findRepeats([[ride('2026-12-10T08:00', 15)], [ride('2026-12-10T19:00', 15)]])).toEqual([[false], [false]]);
  });

  it('without times, day + amount + name decide, one for one', () => {
    const x = ride('2026-12-10T12:00', 15, { time_on_screen: false });
    expect(findRepeats([[x], [{ ...x }, { ...x }]])).toEqual([[false], [true, false]]);
    expect(findRepeats([[x], [{ ...x, merchant: 'Uber', raw_description: 'x' }]])).toEqual([[false], [false]]);
  });
});
