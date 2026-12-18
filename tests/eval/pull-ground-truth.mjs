#!/usr/bin/env node
// Downloads your saved receipts (photo + what you confirmed on Review) into
// tests/eval/data/ to use as ground truth for the real-receipt eval.
//
// READ-ONLY: it only runs SELECT queries and downloads images. It never
// inserts, updates or deletes anything, and never refreshes your session (so
// your login on other devices is untouched).
//
// Usage:
//   1. Put a short-lived access token (NOT the refresh token) in
//      tests/eval/.access-token  (gitignored). Get it from a browser where you
//      are signed in to the app: DevTools -> Application -> Local Storage ->
//      key "sb-...-auth-token" -> the "access_token" value. It expires in ~1 h.
//   2. node tests/eval/pull-ground-truth.mjs [--limit 200]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const dataDir = path.join(here, 'data');
const imgDir = path.join(dataDir, 'images');

function loadEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

const args = process.argv.slice(2);
const limit = Number(args[args.indexOf('--limit') + 1]) || 500;

const env = loadEnv(path.join(root, '.env.local'));
const tokenFile = path.join(here, '.access-token');
if (!fs.existsSync(tokenFile)) {
  console.error(`Missing ${path.relative(root, tokenFile)}. See the header of this script.`);
  process.exit(1);
}
// Accepts the bare access token or the whole "sb-...-auth-token" JSON; only
// access_token is used, the refresh token is ignored.
const rawToken = fs.readFileSync(tokenFile, 'utf8').trim();
let accessToken = rawToken;
if (rawToken.startsWith('{')) {
  try { accessToken = JSON.parse(rawToken).access_token; } catch { accessToken = null; }
}
if (!accessToken || /\s/.test(accessToken)) {
  console.error('Could not read an access token from the token file.');
  process.exit(1);
}

const supabase = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { headers: { Authorization: `Bearer ${accessToken}` } },
});

// Image size straight from the file header (JPEG / PNG / WebP), no decoding.
function imageSize(buf) {
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), format: 'png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    // Browsers apply the EXIF orientation tag, so sizes are reported as shown:
    // orientations 5-8 swap width and height.
    let orientation = 1;
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker === 0xe1 && buf.toString('ascii', i + 4, i + 8) === 'Exif') {
        const t = i + 10;
        const le = buf.toString('ascii', t, t + 2) === 'II';
        const r16 = o => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
        const r32 = o => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
        const ifd = t + r32(t + 4);
        for (let k = 0; k < r16(ifd); k++) {
          const e = ifd + 2 + k * 12;
          if (r16(e) === 0x112) orientation = r16(e + 8);
        }
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7);
        const swap = orientation >= 5 && orientation <= 8;
        return { w: swap ? h : w, h: swap ? w : h, format: 'jpeg', exif_orientation: orientation };
      }
      i += 2 + len;
    }
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { w: null, h: null, format: 'webp' };
  }
  return { w: null, h: null, format: 'unknown' };
}

const { data: receipts, error } = await supabase
  .from('receipts')
  .select('id, store, date, total, currency, kind, image_url, created_at, items(name, raw_name, price, discount, quantity, categories(name, category_groups(name)))')
  .not('image_url', 'is', null)
  .order('created_at', { ascending: false })
  .limit(limit);

if (error) {
  console.error('Query failed:', error.message);
  process.exit(1);
}

fs.mkdirSync(imgDir, { recursive: true });
const manifest = [];
for (const r of receipts) {
  const url = r.image_url;
  const ext = (url.split('?')[0].split('.').pop() || 'jpg').toLowerCase();
  const file = `${r.id}.${ext}`;
  const dest = path.join(imgDir, file);
  if (!fs.existsSync(dest)) {
    const res = await fetch(url);
    if (!res.ok) { console.warn(`skip ${r.id}: image HTTP ${res.status}`); continue; }
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  }
  const size = imageSize(fs.readFileSync(dest));
  manifest.push({
    id: r.id,
    image: file,
    width: size.w,
    height: size.h,
    format: size.format,
    exif_orientation: size.exif_orientation ?? null,
    ratio: size.w && size.h ? +(size.h / size.w).toFixed(2) : null,
    truth: {
      store: r.store,
      date: r.date,
      total: r.total == null ? null : Number(r.total),
      currency: r.currency,
      kind: r.kind,
      items: (r.items || []).map(i => ({
        name: i.name,
        raw_name: i.raw_name,
        price: Number(i.price),
        discount: Number(i.discount || 0),
        quantity: Number(i.quantity || 1),
        category: i.categories?.name ?? null,
        category_group: i.categories?.category_groups?.name ?? null,
      })),
    },
    created_at: r.created_at,
  });
}

fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

const buckets = { 'photo (<=2:1)': 0, 'tall 2-5:1': 0, 'long 5-10.8:1': 0, 'very long >10.8:1': 0, 'wide (<1:1)': 0, unknown: 0 };
for (const m of manifest) {
  const r = m.ratio;
  if (r == null) buckets.unknown++;
  else if (r < 1) buckets['wide (<1:1)']++;
  else if (r <= 2) buckets['photo (<=2:1)']++;
  else if (r <= 5) buckets['tall 2-5:1']++;
  else if (r <= 10.8) buckets['long 5-10.8:1']++;
  else buckets['very long >10.8:1']++;
}
console.log(`Saved ${manifest.length} receipts to ${path.relative(root, dataDir)}`);
console.table(buckets);
