import { describe, it, expect } from 'vitest';
import { planChunks, CHUNK_MAX_WIDTH, CHUNK_MAX_COUNT, SINGLE_MAX_HEIGHT } from '../../src/lib/gemini.js';

// Every image shape the app meets in practice. `screens` is height / width.
const SHAPES = {
  'phone photo, portrait 4:3': [3000, 4000],
  'phone photo, landscape 4:3': [4000, 3000],
  'cropped receipt photo 1:3': [1200, 3600],
  'one phone screenshot (2.2:1)': [1080, 2400],
  'exactly 2:1': [1000, 2000],
  'just over 2:1': [1000, 2001],
  'screenshot just over 3072 px': [1080, 3100],
  'Glovo screenshot 5:1': [1080, 5400],
  'Glovo screenshot 10:1': [1080, 10800],
  'Glovo screenshot 12:1': [1080, 13000],
  'Glovo screenshot 20:1': [1080, 21600],
  'very wide 5:1': [4000, 800],
  'very wide 10:1': [5000, 500],
  'tiny image': [120, 90],
  'odd sizes': [1923, 7777],
  'hi-res long screenshot': [1440, 14400],
  'Glovo screenshot 40:1': [1080, 43200],
};

function coverage(plan) {
  const last = plan.slices[plan.slices.length - 1];
  return (last.y + last.height) / plan.drawH;
}

describe('planChunks: invariants that must hold for every shape', () => {
  for (const [label, [w, h]] of Object.entries(SHAPES)) {
    it(label, () => {
      const plan = planChunks(w, h);
      const { drawW, drawH, slices } = plan;

      expect(drawW).toBeLessThanOrEqual(CHUNK_MAX_WIDTH);
      expect(drawW).toBeGreaterThan(0);
      expect(slices.length).toBeGreaterThanOrEqual(1);
      expect(slices.length).toBeLessThanOrEqual(CHUNK_MAX_COUNT);
      expect(slices[0].y).toBe(0);
      expect(slices[0].srcY).toBe(0);

      for (const s of slices) {
        expect(s.height).toBeGreaterThan(0);
        // A slice is at most 2:1 (or one piece up to SINGLE_MAX_HEIGHT), unless the
        // receipt is so long that slices must grow to fit in CHUNK_MAX_COUNT.
        if (slices.length < CHUNK_MAX_COUNT) {
          expect(s.height).toBeLessThanOrEqual(Math.max(drawW * 2, SINGLE_MAX_HEIGHT));
        }
        expect(s.y + s.height).toBeLessThanOrEqual(drawH);
        // Source rectangle stays inside the original image (±1 px rounding).
        expect(s.srcY + s.srcHeight).toBeLessThanOrEqual(h + 1);
      }

      // Consecutive slices overlap, so no line of text falls into a gap.
      for (let i = 1; i < slices.length; i++) {
        const prevEnd = slices[i - 1].y + slices[i - 1].height;
        expect(slices[i].y).toBeLessThan(prevEnd);
      }
    });
  }
});

describe('planChunks: the whole receipt is covered', () => {
  const covered = ['phone photo, portrait 4:3', 'phone photo, landscape 4:3', 'cropped receipt photo 1:3',
    'one phone screenshot (2.2:1)', 'exactly 2:1', 'just over 2:1', 'screenshot just over 3072 px', 'Glovo screenshot 5:1',
    'Glovo screenshot 10:1', 'Glovo screenshot 12:1', 'Glovo screenshot 20:1', 'Glovo screenshot 40:1',
    'very wide 5:1', 'very wide 10:1', 'tiny image', 'odd sizes', 'hi-res long screenshot'];
  for (const label of covered) {
    it(label, () => {
      const [w, h] = SHAPES[label];
      expect(coverage(planChunks(w, h))).toBe(1);
    });
  }

  // Fixed bug: main made at most 6 slices, so anything taller than about
  // 10.8 x its width silently lost its bottom (the total).
  it('very long receipts get taller slices instead of losing their end', () => {
    const plan = planChunks(1080, 43200);
    expect(plan.slices).toHaveLength(CHUNK_MAX_COUNT);
    expect(coverage(plan)).toBe(1);
  });
  it('no leftover sliver slice that only repeats the overlap', () => {
    for (const [w, h] of Object.values(SHAPES)) {
      const { slices, drawH } = planChunks(w, h);
      const ends = slices.map(s => s.y + s.height);
      expect(ends.filter(e => e >= drawH)).toHaveLength(1);
    }
  });
});

describe('planChunks: current behaviour, pinned so changes are deliberate', () => {
  const expected = {
    'phone photo, portrait 4:3': { slices: 1, drawW: 1920, drawH: 2560 },
    'phone photo, landscape 4:3': { slices: 1, drawW: 1920, drawH: 1440 },
    'exactly 2:1': { slices: 1, drawW: 1000, drawH: 2000 },
    'just over 2:1': { slices: 1, drawW: 1000, drawH: 2001 },
    'screenshot just over 3072 px': { slices: 2, drawW: 1080, drawH: 3100 },
    // A single phone screenshot goes in one piece: 1 Gemini call, not 4.
    'one phone screenshot (2.2:1)': { slices: 1, drawW: 1080, drawH: 2400 },
    'Glovo screenshot 5:1': { slices: 3, drawW: 1080, drawH: 5400 },
    'Glovo screenshot 10:1': { slices: 6, drawW: 1080, drawH: 10800 },
    'Glovo screenshot 12:1': { slices: 7, drawW: 1080, drawH: 13000 },
    'Glovo screenshot 20:1': { slices: 10, drawW: 1080, drawH: 21600 },
    'very wide 10:1': { slices: 1, drawW: 1920, drawH: 192 },
    'tiny image': { slices: 1, drawW: 120, drawH: 90 },
  };
  for (const [label, exp] of Object.entries(expected)) {
    it(label, () => {
      const [w, h] = SHAPES[label];
      const plan = planChunks(w, h);
      expect({ slices: plan.slices.length, drawW: plan.drawW, drawH: plan.drawH }).toEqual(exp);
    });
  }
});
