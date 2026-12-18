// Synthetic receipt-shaped images for browser tests. The top band is red and
// the bottom band blue, so a test can tell whether the start and the end of the
// receipt made it into the slices sent to Gemini.
export async function makeImage(w, h, { type = 'image/jpeg', name, transparent = false } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!transparent) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
  }
  const band = Math.max(6, Math.round(Math.min(h, w) * 0.05));
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, w, band);
  ctx.fillStyle = '#0000ff';
  ctx.fillRect(0, h - band, w, band);
  ctx.fillStyle = '#000000';
  for (let y = band * 2; y < h - band * 2; y += 40) ctx.fillRect(Math.round(w * 0.1), y, Math.round(w * 0.6), 8);
  const blob = await new Promise(r => c.toBlob(r, type, 0.9));
  const ext = type === 'image/png' ? 'png' : 'jpg';
  return new File([blob], name || `img-${w}x${h}.${ext}`, { type });
}

export async function bitmapFrom(source) {
  const blob = typeof source === 'string'
    ? await (await fetch(`data:image/jpeg;base64,${source}`)).blob()
    : source;
  return createImageBitmap(blob);
}

// Average colour of a small patch centred at (x, y) in the image.
export function colourAt(bitmap, x, y) {
  const c = document.createElement('canvas');
  c.width = bitmap.width;
  c.height = bitmap.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  const px = Math.max(0, Math.min(bitmap.width - 3, Math.round(x) - 1));
  const py = Math.max(0, Math.min(bitmap.height - 3, Math.round(y) - 1));
  const d = ctx.getImageData(px, py, 3, 3).data;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
  const n = d.length / 4;
  return { r: r / n, g: g / n, b: b / n };
}

export const isRed = ({ r, g, b }) => r > 180 && g < 80 && b < 80;
export const isBlue = ({ r, g, b }) => b > 180 && r < 80 && g < 80;
