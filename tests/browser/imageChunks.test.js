import { describe, it, expect } from 'vitest';
import { getImageChunks, planChunks, stitchImages, prepareUploadFile } from '../../src/lib/gemini.js';
import { makeImage, bitmapFrom, colourAt, isRed, isBlue } from '../helpers/images.js';

// Real decoding and canvas work in Chromium, for every shape the app meets.
const SHAPES = [
  ['phone photo, portrait', 3000, 4000],
  ['phone photo, landscape', 4000, 3000],
  ['one phone screenshot', 1080, 2400],
  ['Glovo screenshot 5:1', 1080, 5400],
  ['Glovo screenshot 10:1', 1080, 10800],
  ['very wide 5:1', 4000, 800],
  ['tiny', 120, 90],
];

async function checkChunks(file, w, h) {
  const chunks = await getImageChunks(file);
  const plan = planChunks(w, h);
  expect(chunks).toHaveLength(plan.slices.length);
  const bitmaps = [];
  for (const [i, c] of chunks.entries()) {
    expect(c.mimeType).toBe('image/jpeg');
    const bmp = await bitmapFrom(c.base64);
    expect(bmp.width).toBe(plan.drawW);
    expect(bmp.height).toBe(plan.slices[i].height);
    bitmaps.push(bmp);
  }
  return bitmaps;
}

describe('getImageChunks on real images', () => {
  for (const [label, w, h] of SHAPES) {
    it(`${label} (${w}x${h}): right slices, start and end of the receipt included`, async () => {
      const file = await makeImage(w, h);
      const bitmaps = await checkChunks(file, w, h);
      const first = bitmaps[0];
      const last = bitmaps.at(-1);
      expect(isRed(colourAt(first, first.width / 2, 2))).toBe(true);
      expect(isBlue(colourAt(last, last.width / 2, last.height - 3))).toBe(true);
    });
  }

  // KNOWN BUG on main (see tests/unit/planChunks.test.js): the end is cut off.
  it.fails('KNOWN BUG: Glovo screenshot 20:1 keeps its end (total)', async () => {
    const file = await makeImage(1080, 21600);
    const bitmaps = await checkChunks(file, 1080, 21600);
    const last = bitmaps.at(-1);
    expect(isBlue(colourAt(last, last.width / 2, last.height - 3))).toBe(true);
  });

  it('pasted PNG screenshot is converted to JPEG slices', async () => {
    const file = await makeImage(1080, 2400, { type: 'image/png' });
    await checkChunks(file, 1080, 2400);
  });

  // Documents current behaviour: transparent pixels become black in the JPEG.
  // Phone screenshots are opaque, so this does not happen in practice today.
  it('transparent PNG: transparent areas turn black (current behaviour)', async () => {
    const file = await makeImage(800, 600, { type: 'image/png', transparent: true });
    const [bmp] = await checkChunks(file, 800, 600);
    const mid = colourAt(bmp, 760, 300);
    expect(mid.r + mid.g + mid.b).toBeLessThan(60);
  });

  it('a file the browser cannot decode (e.g. HEIC on Android Chrome) fails with a clear error', async () => {
    const file = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99])], 'IMG_1.heic', { type: 'image/heic' });
    await expect(getImageChunks(file)).rejects.toThrow('Failed to load image');
  });
});

describe('stitchImages (several photos of one receipt, stored as one image)', () => {
  it('stacks photos top to bottom at a common width', async () => {
    const files = [await makeImage(3000, 4000), await makeImage(1200, 1600), await makeImage(2000, 2000)];
    const out = await stitchImages(files);
    expect(out.type).toBe('image/jpeg');
    expect(out.name).toBe('receipt-stitched.jpg');
    const bmp = await bitmapFrom(out);
    expect(bmp.width).toBe(1200); // min(1600, narrowest photo)
    const heights = [1600, 1600, 1200];
    expect(bmp.height).toBe(heights.reduce((a, b) => a + b) + 12 * 2);
    expect(isRed(colourAt(bmp, 600, 3))).toBe(true);           // first photo's top
    expect(isBlue(colourAt(bmp, 600, bmp.height - 4))).toBe(true); // last photo's bottom
  });

  it('caps the width at 1600 px', async () => {
    const out = await stitchImages([await makeImage(3000, 4000), await makeImage(3000, 4000)]);
    const bmp = await bitmapFrom(out);
    expect(bmp.width).toBe(1600);
  });
});

describe('prepareUploadFile (the copy kept in storage)', () => {
  it('big phone photo -> 1920 px wide JPEG, same proportions', async () => {
    const out = await prepareUploadFile(await makeImage(3000, 4000));
    expect(out.type).toBe('image/jpeg');
    const bmp = await bitmapFrom(out);
    expect([bmp.width, bmp.height]).toEqual([1920, 2560]);
  });

  it('JPEG already narrow enough -> uploaded untouched (same file)', async () => {
    const file = await makeImage(1200, 1600);
    expect(await prepareUploadFile(file)).toBe(file);
  });

  it('long PNG screenshot -> JPEG, height never cut, start and end kept', async () => {
    const out = await prepareUploadFile(await makeImage(1080, 10800, { type: 'image/png' }));
    expect(out.type).toBe('image/jpeg');
    expect(out.name).toMatch(/\.jpg$/);
    const bmp = await bitmapFrom(out);
    expect([bmp.width, bmp.height]).toEqual([1080, 10800]);
    expect(isRed(colourAt(bmp, 540, 3))).toBe(true);
    expect(isBlue(colourAt(bmp, 540, 10797))).toBe(true);
  });

  it('wide hi-res long screenshot -> scaled by width only', async () => {
    const out = await prepareUploadFile(await makeImage(2400, 12000, { type: 'image/png' }));
    const bmp = await bitmapFrom(out);
    expect([bmp.width, bmp.height]).toEqual([1920, 9600]);
  });

  it('transparent PNG -> white background, not black', async () => {
    const out = await prepareUploadFile(await makeImage(800, 600, { type: 'image/png', transparent: true }));
    const c = colourAt(await bitmapFrom(out), 760, 300);
    expect(c.r + c.g + c.b).toBeGreaterThan(700);
  });

  it('undecodable file -> original returned (upload still works, Gemini reports the error)', async () => {
    const heic = new File([new Uint8Array(64)], 'IMG_1.heic', { type: 'image/heic' });
    expect(await prepareUploadFile(heic)).toBe(heic);
  });
});
