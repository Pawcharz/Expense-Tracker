const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

const GROUP_NAMES = [
  'Groceries','Alcohol','Dining & Takeout','Household','Hygiene & Beauty',
  'Health & Medical','Clothing','Transport','Digital & Subscriptions',
  'Electronics','Housing','Education','Entertainment','Travel',
  'Finance & Fees','Pets','Gifts & Donations','Other',
];

const CATEGORY_NAMES = [
  'Meat & Fish','Dairy & Eggs','Cheese','Bread & Bakery','Vegetables','Fruit',
  'Frozen Food','Pantry & Dry Goods','Condiments & Spices','Snacks & Sweets','Baby Food',
  'Water & Soft Drinks','Juice','Coffee & Tea','Energy Drinks',
  'Alcohol','Beer & Wine','Spirits & Liquor',
  'Restaurant','Fast Food','Café','Delivery','Bar',
  'Cleaning Products','Kitchen Supplies','Furniture','Home Decor','Garden & Plants',
  'Tools & Hardware','Storage',
  'Personal Care','Cosmetics & Skincare','Haircare',
  'Doctor / Clinic','Dentist','Pharmacy','Lab & Tests','Gym & Fitness','Sport Equipment',
  'Everyday Clothing','Shoes','Outerwear','Accessories','Formal Wear','Sportswear','Underwear & Socks',
  'Fuel','Public Transport','Taxi / Rideshare','Car Maintenance','Parking','Tolls','Flights',
  'Productivity Tools','Entertainment Streaming','Games','Cloud Storage','Software Licenses','Domain & Hosting',
  'Phones & Tablets','Computers & Accessories','TV & Audio','Smart Home','Cables & Peripherals',
  'Rent','Building Charges','Utilities','Internet & Phone Plan','Insurance',
  'Books & Textbooks','Courses & Workshops','School Supplies','Tuition',
  'Cinema & Theatre','Events & Concerts','Books & Magazines','Hobbies','Toys & Games',
  'Accommodation','Activities & Tours','Travel Insurance','Luggage',
  'Bank Fees','Transaction Fees','Taxes','Fines','Loan Payments',
  'Pet Food','Vet','Pet Grooming','Pet Supplies',
  'Gifts','Charity','Flowers',
  'Uncategorized',
];

const KIND_ENUM = ['normal', 'unusual', 'mandatory'];

// Shared rules for the expense kind (see src/lib/kinds.js). The user confirms
// the suggestion on the review screen, so when unsure we fall back to normal.
const KIND_RULES = `- kind: classify the expense as EXACTLY one of: normal, unusual, mandatory.
  * normal: everyday spending and ANYTHING PAID REGULARLY (weekly, monthly, every term) — groceries, eating out, coffee, delivery, fuel, public transport, taxis, hygiene, household consumables, pharmacy, subscriptions, small entertainment, gym, regular therapy / psychotherapy sessions, and regular bills: rent, building / administrative charges, utilities, internet / phone plan, insurance premiums, loan instalments, account fees, tuition instalments. This is the default.
  * unusual: irregular, infrequent purchases that are not part of the routine — clothing and shoes, electronics, furniture, appliances, sport equipment, car repairs, holidays / flights / accommodation for leisure, courses, larger gifts, one-off big-ticket items.
  * mandatory: ONE-OFF, unavoidable costs the user could not choose to skip and that are NOT paid regularly — taxes and tax settlements, fines, official / court fees, one-off medical or dental treatment, required work travel (e.g. conference flights). Never use mandatory for a recurring payment, however unavoidable it is.
  * When unsure, choose normal.`;

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    store: { type: 'string', nullable: true },
    // date_on_receipt gates the date field: Gemini's structured-output mode
    // often fabricates a string for nullable fields instead of returning null.
    // Using an explicit boolean forces a deliberate decision, so we can safely
    // discard the date value whenever date_on_receipt is false.
    date_on_receipt: { type: 'boolean' },
    date: { type: 'string', nullable: true },
    total: { type: 'number', nullable: true },
    currency: { type: 'string', nullable: true },
    kind: { type: 'string', enum: KIND_ENUM },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          raw_name: { type: 'string' },
          price: { type: 'number' },
          discount: { type: 'number' },
          quantity: { type: 'number' },
          category_group: { type: 'string' },
          category: { type: 'string' },
        },
        required: ['name', 'raw_name', 'price', 'discount', 'quantity', 'category_group', 'category'],
      },
    },
    // Order fees get their own list with BOTH amounts. Asking for the crossed-out
    // and the paid amount side by side makes Gemini look for the line through a
    // price, which it can miss when it only has one price field to fill.
    fees: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          raw_name: { type: 'string' },
          crossed_out_amount: { type: 'number' },
          paid_amount: { type: 'number' },
          category_group: { type: 'string' },
          category: { type: 'string' },
        },
        required: ['name', 'raw_name', 'crossed_out_amount', 'paid_amount', 'category_group', 'category'],
      },
    },
  },
  required: ['items', 'fees', 'date_on_receipt', 'kind'],
};

function buildParsePrompt(language) {
  const nameLang = language === 'pl' ? 'Polish' : 'English';
  const groups = GROUP_NAMES.join(', ');
  const categories = CATEGORY_NAMES.join(', ');
  return `You are a receipt parser. Extract all purchased line items from the receipt.

OUTPUT LANGUAGE: ${nameLang}. The receipt may be printed in any language. All human-readable text fields in your response (store, name) MUST be in ${nameLang} — translate from the receipt language if necessary.

Rules:
- Every item must appear
- Do not invent items not on the receipt
- Leave out items that were NOT charged: products listed as unavailable, out of stock, removed, cancelled, refunded or replaced in an order (often in their own section, struck through, or shown with a full refund). Their replacements, if charged, ARE included.
- CROSSED-OUT PRICES: a price with a line through it is the OLD price and was not paid. For a product, price is the old price and discount the difference.
- fees: delivery, service, small-order and similar charges of an order, listed near the total. Put them ONLY here, never in items. Look closely at each amount for a line through it. crossed_out_amount: the amount with a line through it (0 if none). paid_amount: the amount without a line. If the ONLY amount is crossed out, the fee was free (e.g. next to a PRIME badge): paid_amount is 0. Examples: "Delivery ~~5.99~~" → crossed_out_amount 5.99, paid_amount 0. "Services ~~3.99~~ 0.41" → 3.99 and 0.41. "Delivery 7.99" → 0 and 7.99. Use an empty list when there are no such charges.
- When an order lists a line as quantity, name and one amount ("3x Ham 100 g ... 21.87"), that amount is for the WHOLE line: price is the amount divided by the quantity (7.29).
- Summary rows (products, promotions, subtotal, total) are not items. A promotions row that only sums up discounts already shown on products is not a separate discount.
- raw_name: original text from the receipt exactly as printed (this MAY include quantity markers like "x2", "2x", "2 szt", "0.5 kg")
- name: human-readable name in ${nameLang} — translate from the receipt language if needed. MUST NOT contain quantity markers like "x2", "2x", "×3", "(2)", "2 szt", "2 pcs". Strip them out and put the count into the quantity field instead. e.g. raw_name "Coca-Cola x2" → name "Coca-Cola", quantity 2.
- store: the merchant/store name translated to ${nameLang} if it is a common word or phrase (e.g. "Piekarnia Kowalski" → "Kowalski Bakery" in English). Proper nouns and brand names that have no translation should be kept as-is.
- quantity: the number of units of this line item (default 1). Use the number printed on the receipt next to the item (e.g. "2 x 3.99" → quantity 2). For weight-based items use the printed weight (e.g. "0.456 kg" → quantity 0.456). If no quantity is shown, use 1.
- price: the UNIT PRICE of this item — i.e. the price of a single unit BEFORE discount. For "2 x 3.99 = 7.98" the price is 3.99, quantity is 2. Always a positive number.
- discount: the TOTAL discount applied to this line across all units (positive number, default 0). If the receipt shows a discount line directly tied to an item, set that item's discount to the discount amount (positive) rather than creating a separate negative-price item. If a general discount appears that cannot be attributed to a specific item, create a separate item named "Store Discount" (or translated equivalent) with price=0, quantity=1, discount=<amount>.
- Items must NEVER have a negative price. Use the discount field instead.
- category_group: pick EXACTLY one from this list: ${groups}
- category: pick EXACTLY one from this list that fits within the chosen group: ${categories}
- date_on_receipt: true if a date is clearly printed on the receipt, false if not. Be strict — only true when you can actually read a date on the receipt.
- date: ONLY filled when date_on_receipt is true. Output as YYYY-MM-DDTHH:MM (ISO datetime, 24h); include time if visible, otherwise use T00:00. Always YYYY-MM-DD with year first — never swap day and month when year leads. If date_on_receipt is false, set this to null.
- total: final amount paid after discounts
- currency: the ISO 4217 currency code of the receipt (e.g. "PLN", "EUR", "USD", "GBP", "CZK"). Detect it from explicit codes, currency symbols (zł, €, $, £, Kč), or country/store context. If you genuinely cannot tell, return null.
${KIND_RULES.replace('- kind: classify the expense', '- kind: classify the WHOLE receipt')} Judge by what dominates the receipt.

DELIVERY APP RULE (important):
If the receipt is from a food/grocery delivery app (Glovo, Uber Eats, Wolt, Bolt Food, DoorDash, Deliveroo, or similar), apply the following distinction:
- If the order is from a RESTAURANT or food outlet (prepared meals, burgers, pizza, sushi, sandwiches, etc.): set category_group="Dining & Takeout" and category="Delivery" for EVERY item.
- If the order is GROCERY DELIVERY from a supermarket or shop (raw/packaged products, branded goods, produce — from stores like Biedronka, Lidl, Kaufland, Tesco, Carrefour, etc.): categorize each item individually as you would a regular grocery receipt.

PHARMACY RULE: Any purchase from a pharmacy or drugstore (medicines, supplements, vitamins, OTC drugs, medical equipment) always goes under Health & Medical > Pharmacy. Never assign pharmacy items to Hygiene & Beauty.`;
}

const OCR_PROMPT =
  'Extract all text from this receipt image exactly as it appears. ' +
  'Output every visible line including item names, quantities, prices, dates, store name, and totals. ' +
  'Do not interpret or summarise — output raw text only, line by line.';

function buildMergePrompt(numChunks) {
  return (
    `The following are ${numChunks} raw text extracts from consecutive overlapping vertical ` +
    `sections of a single receipt (top to bottom). Merge them into one complete, coherent receipt text. ` +
    `Remove duplicate lines that appear in the overlapping areas between consecutive sections. ` +
    `Preserve every unique item, price, date, and piece of information. ` +
    `Output only the merged receipt text — no commentary.`
  );
}

async function geminiCall(apiKey, parts, generationConfig) {
  const response = await fetch(`${GEMINI_URL}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        ...generationConfig,
        // Disable thinking mode — receipt OCR is a structured extraction task,
        // not a reasoning task; disabling cuts response time from ~15s to ~3-5s
        thinkingConfig: { thinkingBudget: 0 },
      },
    }),
  });

  if (!response.ok) {
    let msg = 'Gemini API error';
    try { const err = await response.json(); msg = err.error?.message || msg; } catch {}
    throw new Error(msg);
  }

  const data = await response.json();
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') {
    throw new Error(
      'The receipt is too long to process. Try cropping it into smaller sections and scanning each separately.'
    );
  }
  const text = candidate?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Empty response from Gemini');
  return text;
}

// Stage 1: OCR one image chunk → plain text
async function ocrChunk(base64, mimeType, apiKey) {
  return geminiCall(
    apiKey,
    [
      { text: OCR_PROMPT },
      { inline_data: { mime_type: mimeType, data: base64 } },
    ],
    { temperature: 0, maxOutputTokens: 8192 }
  );
}

// Stage 2: Merge multiple OCR texts into one, deduplicating overlap
async function mergeOcrTexts(texts, apiKey) {
  const sections = texts
    .map((t, i) => `--- Section ${i + 1} ---\n${t}`)
    .join('\n\n');
  return geminiCall(
    apiKey,
    [{ text: `${buildMergePrompt(texts.length)}\n\n${sections}` }],
    { temperature: 0, maxOutputTokens: 8192 }
  );
}

// Normalize parsed Gemini response: discard the date when date_on_receipt is false.
function normalizeReceiptData(data) {
  if (!data.date_on_receipt) data.date = null;
  if (!KIND_ENUM.includes(data.kind)) data.kind = 'normal';
  return feesToItems(data);
}

// Fees become normal lines: a crossed-out amount is the price and the part not
// paid is the discount, so free delivery shows as 5.99 with a 5.99 discount.
function feesToItems({ fees, ...data }) {
  const lines = (fees || []).map(f => {
    const paid = Math.max(0, Number(f.paid_amount) || 0);
    const price = Math.max(paid, Number(f.crossed_out_amount) || 0);
    return {
      name: f.name, raw_name: f.raw_name, price, quantity: 1,
      discount: Math.round((price - paid) * 100) / 100,
      category_group: f.category_group, category: f.category,
    };
  }).filter(l => l.price > 0);
  if (!lines.length) return data;
  // the same fee listed among the items as well must not count twice
  const same = (i, l) => isFee(i) && [l.price, l.price - l.discount].some(v => Math.abs(i.price - v) < 0.005);
  return { ...data, items: [...(data.items || []).filter(i => !lines.some(l => same(i, l))), ...lines] };
}

// Stage 3: Parse merged text → structured JSON
async function parseReceiptText(text, language, apiKey, numChunks = 1) {
  const result = await geminiCall(
    apiKey,
    [{ text: `${buildParsePrompt(language)}\n\nReceipt text:\n${text}` }],
    {
      temperature: 0.1,
      maxOutputTokens: Math.min(32768 * numChunks, 65536),
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    }
  );
  return normalizeReceiptData(JSON.parse(result));
}

// Single-image path: image → structured JSON directly (most efficient for normal receipts)
async function parseReceiptImageDirect(base64, mimeType, language, apiKey, note = '') {
  const result = await geminiCall(
    apiKey,
    [
      { text: buildParsePrompt(language) + note },
      { inline_data: { mime_type: mimeType, data: base64 } },
    ],
    {
      temperature: 0.1,
      maxOutputTokens: 32768,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    }
  );
  return normalizeReceiptData(JSON.parse(result));
}

// Several slices of one receipt -> structured JSON in ONE call: every slice is
// attached as its own image, top to bottom, and Gemini is told about the overlap.
function buildSlicesPreamble(n) {
  return `The receipt is given as ${n} images. They are consecutive vertical sections of ONE receipt, in order from top to bottom. Neighbouring sections overlap by a few lines, so a line near the bottom of one image may appear again near the top of the next: count every purchased line exactly ONCE. Read the store and date from the first sections and the final total from the last sections.\n\n`;
}

async function parseReceiptSlices(chunks, language, apiKey, note = '') {
  const result = await geminiCall(
    apiKey,
    [
      { text: buildSlicesPreamble(chunks.length) + buildParsePrompt(language) + note },
      ...chunks.map(c => ({ inline_data: { mime_type: c.mimeType, data: c.base64 } })),
    ],
    {
      temperature: 0.1,
      maxOutputTokens: 65536,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    }
  );
  return normalizeReceiptData(JSON.parse(result));
}

// What the items add up to, computed the same way as on the Review page.
export function itemsSum(items) {
  return (items || []).reduce(
    (sum, i) => sum + (Number(i.price) || 0) * (Number(i.quantity) || 1) - (Number(i.discount) || 0), 0
  );
}

// Difference between the items and the printed total; null when none was read.
export function totalGap(data) {
  if (!(data?.total > 0)) return null;
  return Math.round((itemsSum(data.items) - data.total) * 100) / 100;
}

// Smaller gaps (roundings, receipts that do not add up themselves) are not
// worth a second read; Review still shows them.
function needsSecondRead(data) {
  const gap = totalGap(data);
  return gap !== null && Math.abs(gap) > Math.max(0.05, data.total * 0.005);
}

// Delivery and service charges, in the languages receipts here are printed in.
const FEE_NAME = /\b(delivery|services?|fee)\b|dostaw|usług|serwis|opłat/i;
const isFee = i => FEE_NAME.test(`${i.name} ${i.raw_name}`);
const lineSum = i => itemsSum([i]);

// Backup for a crossed-out fee that was still read as paid: when the items come
// out too high and free fees explain it, those fees get a full discount.
export function discountWaivedFees(data) {
  if (!needsSecondRead(data) || totalGap(data) < 0) return data;
  const fees = data.items.filter(i => isFee(i) && lineSum(i) > 0).slice(0, 4);
  let best = data;
  for (let mask = 1; mask < 1 << fees.length; mask++) {
    const free = fees.filter((_, n) => mask & (1 << n));
    const option = {
      ...data,
      items: data.items.map(i => free.includes(i) ? { ...i, discount: Math.round(i.price * (i.quantity || 1) * 100) / 100 } : i),
    };
    if (!needsSecondRead(option) && Math.abs(totalGap(option)) < Math.abs(totalGap(best))) best = option;
  }
  return best;
}

function buildRecheckNote(data) {
  const lines = data.items.map(i => `${i.quantity} x ${i.price} - ${i.discount} | ${i.raw_name}`).join('\n');
  return `

SECOND READ: a first read of this receipt gave the items below. They add up to ${itemsSum(data.items).toFixed(2)}, but the total read was ${data.total}. Read the receipt again from the images and correct the mistakes. Typical ones: a line counted twice where two images overlap, a missed line, a crossed-out price or waived fee counted as paid, a wrong quantity, a line amount used as the unit price, a wrong total. Return the full receipt. Report only what is printed: NEVER add, remove or change an item just to make the sum match.
First read:
${lines}`;
}

// The items must add up to the printed total. If they clearly do not, read the
// images once more and keep the read that fits the total better.
async function readChecked(read) {
  return discountWaivedFees(await readTwiceIfOff(read));
}

async function readTwiceIfOff(read) {
  const first = await read('');
  if (!needsSecondRead(first)) return first;
  try {
    const second = await read(buildRecheckNote(first));
    const gap = totalGap(second);
    if (second.items?.length && gap !== null && Math.abs(gap) < Math.abs(totalGap(first))) return second;
  } catch (e) {
    console.warn('second read failed, keeping the first:', e);
  }
  return first;
}

// How several slices are read: 'slices' = one call with all slices attached;
// 'ocr-merge' = OCR each slice, merge the texts, then parse (the older path).
export const RECEIPT_SLICES_MODE = 'slices';

// Main entry point called by Scan.jsx
export async function parseReceiptImage(chunks, language = 'en', { mode = RECEIPT_SLICES_MODE } = {}) {
  const apiKey = import.meta.env.VITE_GEMINI_API_KEY;

  if (chunks.length === 1) {
    // Normal path: single image → direct parse
    return readChecked(note => parseReceiptImageDirect(chunks[0].base64, chunks[0].mimeType, language, apiKey, note));
  }

  if (mode === 'slices') return readChecked(note => parseReceiptSlices(chunks, language, apiKey, note));

  // Multi-chunk path: OCR each chunk → merge → parse text
  const ocrTexts = await Promise.all(
    chunks.map(c => ocrChunk(c.base64, c.mimeType, apiKey))
  );
  const mergedText = await mergeOcrTexts(ocrTexts, apiKey);
  return parseReceiptText(mergedText, language, apiKey, chunks.length);
}

export const CHUNK_MAX_WIDTH = 1920;
// At most this many slices go to Gemini. A longer receipt gets taller slices
// instead, so the end of the receipt (the total) is never dropped.
export const CHUNK_MAX_COUNT = 10;
// An image up to this tall (after scaling) goes to Gemini in one piece, even
// when it is taller than 2:1. A single phone screenshot (about 1080x2400)
// then costs one call instead of four (read 2 slices, merge, parse).
export const SINGLE_MAX_HEIGHT = 3072;

// Pure geometry behind getImageChunks: how an image of the given size is
// scaled and sliced into the pieces sent to Gemini. Each slice gives its
// position in the scaled image (y, height) and in the source (srcY, srcHeight).
export function planChunks(width, height, { sliceHeight: sliceOpt, maxSlices = CHUNK_MAX_COUNT } = {}) {
  // Scale down if wider than CHUNK_MAX_WIDTH (reduces token count without hurting OCR quality)
  const scale = width > CHUNK_MAX_WIDTH ? CHUNK_MAX_WIDTH / width : 1;
  const drawW = Math.round(width * scale);
  const drawH = Math.round(height * scale);

  if (drawH <= drawW * 2.0 || drawH <= SINGLE_MAX_HEIGHT) {
    return { scale, drawW, drawH, slices: [{ y: 0, height: drawH, srcY: 0, srcHeight: height }] };
  }

  // Multi-chunk: split the scaled image
  const OVERLAP = 0.12;
  let chunkHeight = sliceOpt === 'tall' ? Math.max(drawW * 2, SINGLE_MAX_HEIGHT) : drawW * 2;
  // Too many slices needed? Make each slice taller until the whole image fits.
  const slicesNeeded = h => (drawH <= h ? 1 : 1 + Math.ceil((drawH - h) / (h - Math.round(h * OVERLAP))));
  while (slicesNeeded(chunkHeight) > maxSlices) chunkHeight = Math.ceil(chunkHeight * 1.05);
  const overlap = Math.round(chunkHeight * OVERLAP);
  const slices = [];
  let y = 0;
  while (y < drawH && slices.length < maxSlices) {
    const sectionHeight = Math.min(chunkHeight, drawH - y);
    slices.push({
      y,
      height: sectionHeight,
      srcY: Math.round(y / scale),
      srcHeight: Math.round(sectionHeight / scale),
    });
    if (y + sectionHeight >= drawH) break; // reached the bottom: no leftover sliver slice
    y += chunkHeight - overlap;
  }
  return { scale, drawW, drawH, slices };
}

export async function getImageChunks(file, planOptions) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    const url = URL.createObjectURL(file);
    el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
    el.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to load image')); };
    el.src = url;
  });

  const { drawW, slices } = planChunks(img.width, img.height, planOptions);

  return slices.map(s => {
    const canvas = document.createElement('canvas');
    canvas.width = drawW;
    canvas.height = s.height;
    // Draw the scaled source slice onto the chunk canvas
    canvas.getContext('2d').drawImage(
      img,
      0, s.srcY, img.width, s.srcHeight,
      0, 0, drawW, s.height
    );
    const base64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    return { base64, mimeType: 'image/jpeg' };
  });
}

export const STORAGE_MAX_WIDTH = CHUNK_MAX_WIDTH;

// The copy of the photo kept in storage: at most STORAGE_MAX_WIDTH wide (the
// same detail Gemini gets), never limited in height, so long screenshots keep
// every line. JPEGs that are already narrow enough are uploaded untouched.
// If the browser cannot make the canvas (very large image), the original is kept.
export async function prepareUploadFile(file) {
  let img;
  try {
    img = await new Promise((resolve, reject) => {
      const el = new Image();
      const url = URL.createObjectURL(file);
      el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
      el.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to load image')); };
      el.src = url;
    });
  } catch {
    return file;
  }
  const isJpeg = file.type === 'image/jpeg';
  if (isJpeg && img.width <= STORAGE_MAX_WIDTH) return file;

  const scale = img.width > STORAGE_MAX_WIDTH ? STORAGE_MAX_WIDTH / img.width : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';            // transparent PNG areas become white, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.85));
  if (!blob || blob.size === 0 || (isJpeg && blob.size >= file.size)) return file;
  const name = (file.name || 'receipt').replace(/\.[^.]+$/, '') + '.jpg';
  return new File([blob], name, { type: 'image/jpeg' });
}

export function imageFileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Many entries from one picture
// A screenshot of any list of payments (bank app, ride or order history), or a
// photo of one or more receipts → one entry per payment.
// ─────────────────────────────────────────────────────────────────────────────

const STATEMENT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    picture_type: { type: 'string', enum: ['list', 'single_receipt', 'several_receipts'] },
    currency: { type: 'string', nullable: true },
    transactions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          merchant: { type: 'string' },
          raw_description: { type: 'string' },
          date_on_screen: { type: 'boolean' },
          date: { type: 'string', nullable: true },
          time_on_screen: { type: 'boolean' },
          amount: { type: 'number' },
          is_expense: { type: 'boolean' },
          is_own_transfer: { type: 'boolean' },
          currency: { type: 'string', nullable: true },
          category_group: { type: 'string' },
          category: { type: 'string' },
          kind: { type: 'string', enum: KIND_ENUM },
        },
        required: [
          'merchant', 'raw_description', 'date_on_screen', 'date', 'time_on_screen',
          'amount', 'is_expense', 'is_own_transfer', 'category_group', 'category', 'kind',
        ],
      },
    },
  },
  required: ['picture_type', 'transactions'],
};

function buildStatementPrompt(language, todayIso) {
  const nameLang = language === 'pl' ? 'Polish' : 'English';
  const groups = GROUP_NAMES.join(', ');
  const categories = CATEGORY_NAMES.join(', ');
  return `You turn a picture into a list of SEPARATE PAYMENTS. First decide picture_type:
- list: a screenshot of a list with one row per payment: a banking / card app, a ride history (Bolt, Uber, FreeNow), an order history (Glovo, Wolt, Uber Eats, Allegro, Amazon), tickets, subscriptions. Extract EVERY row as a separate entry.
- single_receipt: ONE receipt, invoice or the details of ONE order or ride. Return exactly one entry with the final total paid, NOT one entry per product.
- several_receipts: a photo with two or more separate receipts. Return one entry per receipt with its final total paid, never one per product.

Today's date is ${todayIso}. Use it to resolve relative date headers such as "Today", "Yesterday", "Dziś", "Wczoraj", or dates without a year (assume the most recent past occurrence).

OUTPUT LANGUAGE: ${nameLang}. The screenshot may be in any language.

Rules:
- Each row in the list = one transaction. Never merge rows. Never invent rows.
- Section headers (dates like "Monday, 12 May" or "Yesterday") apply to every row beneath them until the next header.
- merchant: a clean, human-readable merchant name in ${nameLang}. Strip card-processor noise like "CARD PAYMENT", "PLATNOSC KARTA", city names, terminal ids, reference numbers, "*", trailing country codes. e.g. "UBER *TRIP HELP.UBER.COM" → "Uber", "ZABKA Z1234 K.1 WARSZAWA" → "Żabka".
- HISTORY OF ONE APP: rows of a ride or order history often show only an address, a route or a restaurant. For rides, merchant is the app itself on EVERY row (e.g. "Bolt"), recognised from its name, logo or design; if the app cannot be recognised use the word for "Taxi" in ${nameLang}. For orders, merchant is the restaurant or shop when shown, otherwise the app.
- raw_description: the row description exactly as displayed (for a ride: the address or route).
- date_on_screen: true if the transaction's date can be determined from the screenshot (row or section header). false otherwise.
- date: ONLY when date_on_screen is true. Format YYYY-MM-DDTHH:MM (24h). If a time is visible for the row, include it and set time_on_screen=true; otherwise use T12:00 and set time_on_screen=false. Year first, never swap day and month. null when date_on_screen is false.
- amount: the absolute (positive) transaction amount as displayed for that row.
- is_expense: true for money going OUT (purchases, card payments, transfers out, subscriptions, fees). false for money coming IN (salary, refunds, incoming transfers, cashback). Rows with a "+" sign or green colour are usually incoming.
- currency: ISO 4217 code for this row if shown (zł → PLN, € → EUR, $ → USD, £ → GBP, Kč → CZK); otherwise null. The top-level currency is the account's main currency if you can tell, else null.
- category_group: pick EXACTLY one from: ${groups}
- category: pick EXACTLY one that belongs to the chosen group from: ${categories}
  Guidance: Uber/Bolt/FreeNow rides → Transport > Taxi / Rideshare. Uber Eats/Glovo/Wolt/Bolt Food/Pyszne → Dining & Takeout > Delivery. Supermarkets (Biedronka, Lidl, Żabka, Kaufland, Carrefour, Auchan, Tesco) → Groceries > Pantry & Dry Goods unless obvious otherwise. Netflix/Spotify/YouTube → Digital & Subscriptions > Entertainment Streaming. Pharmacies (Apteka) → Health & Medical > Pharmacy. Fuel stations (Orlen, BP, Shell, Circle K) → Transport > Fuel. Bank fees/commissions → Finance & Fees > Bank Fees. Unknown → Other > Uncategorized.
- is_own_transfer: true when the row moves money between the user's OWN accounts (e.g. "Przelew własny", "Own transfer", transfer to savings / own card / own account, counterparty is the account holder). These are not spending. false otherwise.
${KIND_RULES}
- Pending / not-yet-booked transactions still count; include them.
- Leave out rows that cost nothing: cancelled, failed, declined or free rides and orders. A cancelled ride with a cancellation fee IS included, with the fee as amount.
- Leave out a row that is cut off at the edge of the picture so that its amount cannot be read. Never guess an amount.
- Ignore running balance figures, account totals, and "available funds" — those are NOT transactions.`;
}

// Normalize: discard fabricated dates, coerce amounts to positive numbers.
function normalizeStatementData(data) {
  const txs = Array.isArray(data.transactions) ? data.transactions : [];
  return {
    picture_type: data.picture_type || 'list',
    currency: data.currency || null,
    transactions: txs.map(tx => ({
      merchant: (tx.merchant || '').trim(),
      raw_description: tx.raw_description || '',
      date: tx.date_on_screen ? tx.date : null,
      time_on_screen: Boolean(tx.date_on_screen && tx.time_on_screen),
      amount: Math.abs(Number(tx.amount) || 0),
      is_expense: tx.is_expense !== false,
      is_own_transfer: tx.is_own_transfer === true,
      currency: tx.currency || data.currency || null,
      category_group: tx.category_group || 'Other',
      category: tx.category || 'Uncategorized',
      kind: KIND_ENUM.includes(tx.kind) ? tx.kind : 'normal',
    })).filter(tx => tx.amount > 0),
  };
}

function localTodayIso() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// A normal receipt, read with the full receipt prompt, as one entry that
// carries its line items.
function receiptToEntry(data) {
  const items = data.items || [];
  const biggest = items.reduce((a, b) => (!a || itemsSum([b]) > itemsSum([a]) ? b : a), null);
  return {
    merchant: (data.store || '').trim(),
    raw_description: '',
    date: data.date || null,
    time_on_screen: Boolean(data.date && !data.date.endsWith('T00:00')),
    amount: data.total > 0 ? data.total : Math.round(itemsSum(items) * 100) / 100,
    is_expense: true,
    is_own_transfer: false,
    currency: data.currency || null,
    category_group: biggest?.category_group || 'Other',
    category: biggest?.category || 'Uncategorized',
    kind: data.kind,
    items,
  };
}

// Main entry point for one picture on the "add many" page (ImportStatement.jsx).
// Accepts the chunk array produced by getImageChunks(). A picture of a single
// receipt is read again with the receipt prompt, so it keeps its line items.
export async function parsePictureEntries(chunks, language = 'en') {
  const apiKey = import.meta.env.VITE_GEMINI_API_KEY;
  const preamble = chunks.length === 1 ? '' :
    `The picture is given as ${chunks.length} images. They are consecutive vertical sections of ONE long picture, in order from top to bottom. Neighbouring sections overlap a little, so a row near the bottom of one image may appear again near the top of the next: return it exactly ONCE.\n\n`;
  const result = await geminiCall(
    apiKey,
    [
      { text: preamble + buildStatementPrompt(language, localTodayIso()) },
      ...chunks.map(c => ({ inline_data: { mime_type: c.mimeType, data: c.base64 } })),
    ],
    {
      temperature: 0.1,
      maxOutputTokens: chunks.length === 1 ? 32768 : 65536,
      responseMimeType: 'application/json',
      responseSchema: STATEMENT_RESPONSE_SCHEMA,
    }
  );
  const parsed = normalizeStatementData(JSON.parse(result));
  if (parsed.picture_type !== 'single_receipt') return parsed;

  const entry = receiptToEntry(await parseReceiptImage(chunks, language));
  return { ...parsed, currency: entry.currency, transactions: entry.amount > 0 ? [entry] : [] };
}

// ─────────────────────────────────────────────────────────────────────────────
// CSV transactions: text-only merchant cleanup + categorisation
// ─────────────────────────────────────────────────────────────────────────────

const CATEGORIZE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          merchant: { type: 'string' },
          is_own_transfer: { type: 'boolean' },
          category_group: { type: 'string' },
          category: { type: 'string' },
          kind: { type: 'string', enum: KIND_ENUM },
        },
        required: ['index', 'merchant', 'is_own_transfer', 'category_group', 'category', 'kind'],
      },
    },
  },
  required: ['results'],
};

function buildCategorizePrompt(language) {
  const nameLang = language === 'pl' ? 'Polish' : 'English';
  const groups = GROUP_NAMES.join(', ');
  const categories = CATEGORY_NAMES.join(', ');
  return `You are given a JSON list of bank transactions exported from a bank as CSV. For EACH transaction return one result with the same index.

OUTPUT LANGUAGE: ${nameLang}.

Rules:
- merchant: a clean, human-readable merchant / counterparty name in ${nameLang}. Strip processor noise ("CARD PAYMENT", "PŁATNOŚĆ KARTĄ", "TRANSAKCJA KARTĄ", "BLIK", city names, terminal ids, reference numbers, dates, "*", trailing country codes). e.g. "UBER *TRIP HELP.UBER.COM" → "Uber", "ZABKA Z1234 K.1 WARSZAWA" → "Żabka". For transfers use the counterparty name or the transfer title, whichever identifies the payee better.
- category_group: pick EXACTLY one from: ${groups}
- category: pick EXACTLY one that belongs to the chosen group from: ${categories}
  Guidance: Uber/Bolt/FreeNow rides → Transport > Taxi / Rideshare. Uber Eats/Glovo/Wolt/Bolt Food/Pyszne → Dining & Takeout > Delivery. Supermarkets (Biedronka, Lidl, Żabka, Kaufland, Carrefour, Auchan, Tesco) → Groceries > Pantry & Dry Goods unless obvious otherwise. Netflix/Spotify/YouTube → Digital & Subscriptions > Entertainment Streaming. Pharmacies (Apteka) → Health & Medical > Pharmacy. Fuel stations (Orlen, BP, Shell, Circle K) → Transport > Fuel. Bank fees/commissions → Finance & Fees > Bank Fees. Rent / czynsz → Housing > Rent. Incoming money (direction "in") and own-account transfers → Other > Uncategorized. Unknown → Other > Uncategorized.
- is_own_transfer: true when the transaction moves money between the user's OWN accounts (savings, another own account or card, "przelew własny", counterparty is the account holder). The input field own_transfer_hint=true means a local check already matched the account holder's name or an own-account title — keep it true unless the description clearly shows another person or business. These are not spending.
${KIND_RULES}
- Return exactly one result per input index; never skip or add indices.`;
}

// Main entry point for CSV rows (called by ImportStatement.jsx).
// `transactions` come from parseBankCsv(); returns them enriched with
// merchant, category_group and category. Processed in batches to stay well
// under output limits for large exports.
export async function categorizeTransactions(transactions, language = 'en') {
  const apiKey = import.meta.env.VITE_GEMINI_API_KEY;
  const BATCH = 60;
  const enriched = transactions.map(tx => ({
    ...tx,
    merchant: tx.raw_description,
    is_own_transfer: Boolean(tx.own_transfer_hint),
    category_group: 'Other',
    category: 'Uncategorized',
    kind: 'normal',
  }));

  for (let start = 0; start < transactions.length; start += BATCH) {
    const slice = transactions.slice(start, start + BATCH);
    const payload = slice.map((tx, i) => ({
      index: start + i,
      description: tx.raw_description,
      amount: tx.amount,
      direction: tx.is_expense ? 'out' : 'in',
      date: tx.date,
      own_transfer_hint: Boolean(tx.own_transfer_hint),
    }));
    const result = await geminiCall(
      apiKey,
      [{ text: `${buildCategorizePrompt(language)}\n\nTransactions:\n${JSON.stringify(payload)}` }],
      {
        temperature: 0.1,
        maxOutputTokens: 16384,
        responseMimeType: 'application/json',
        responseSchema: CATEGORIZE_RESPONSE_SCHEMA,
      }
    );
    const { results } = JSON.parse(result);
    for (const r of results || []) {
      const target = enriched[r.index];
      if (!target) continue;
      target.merchant = (r.merchant || '').trim() || target.merchant;
      target.category_group = r.category_group || target.category_group;
      target.category = r.category || target.category;
      target.is_own_transfer = target.is_own_transfer || r.is_own_transfer === true;
      if (KIND_ENUM.includes(r.kind)) target.kind = r.kind;
    }
  }
  return enriched;
}

// Stack several photos of one receipt vertically into a single JPEG for
// storage. Each image is scaled to a common width so the result reads top to
// bottom like the original receipt.
export async function stitchImages(files) {
  const imgs = await Promise.all(files.map(file => new Promise((resolve, reject) => {
    const el = new Image();
    const url = URL.createObjectURL(file);
    el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
    el.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to load image')); };
    el.src = url;
  })));
  const width = Math.min(1600, ...imgs.map(i => i.width));
  const heights = imgs.map(i => Math.round(i.height * (width / i.width)));
  const GAP = 12;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = heights.reduce((a, b) => a + b, 0) + GAP * (imgs.length - 1);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let y = 0;
  imgs.forEach((img, i) => {
    ctx.drawImage(img, 0, y, width, heights[i]);
    y += heights[i] + GAP;
  });
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.85));
  return new File([blob], 'receipt-stitched.jpg', { type: 'image/jpeg' });
}
