// A Glovo order screenshot redrawn at phone resolution (1080 px wide), from a
// real order the app misread. Layout matters: wrapped names, deposit notes,
// crossed-out prices, and PRIME fees that were waived or reduced.
export const GLOVO_ORDER = [
  [3, 'Światowid Ser żółty salami plastry 300g', 26.97],
  [1, 'Gusto Bello Pesto alla calabrese sos pesto z czerwoną papryką i serem serwatkowym ricotta 190 g', 7.55],
  [1, 'Łowicz Dżem truskawkowy o obniżonej zawartości cukrów 280 g', 7.49],
  [2, 'Piątnica Twaróg wiejski półtłusty klinek 250 g', 11.58],
  [2, 'Swojska Chata Ogórki kiszone 700 g', 10.38],
  [1, 'Pastani Makaron pełnoziarnisty świderki 500 g', 4.59],
  [1, 'Fruvita Jogurt naturalny typu greckiego 400 g', 2.99],
  [1, 'Donatello Antipasti czerwone papryczki nadziewane serkiem 180 g', 8.49],
  [1, 'Moja Kurka Jaja Wolny wybieg L 10 szt.', 12.99],
  [3, 'Pano Tortilla Wraps Placki pszenne pełnoziarniste 306 g', 14.85],
  [2, 'Kraina Wędlin Polędwica drobiowa plastry 250 g', 19.98],
  [3, 'Alpen Delikatessen Szynka szwarcwaldzka 100 g', 21.87],
  [2, 'Morliny Boczek wędzony parzony plastry 150 g', 15.98],
  [1, 'Alpro Barista Napój owsiany 750 ml', 9.99],
  [4, 'Grahamka ze słonecznikiem 75 g', 5.00],
  [1, 'Monster Juiced Mango Loco 500 ml', 6.49, { deposit: true }],
  [1, 'Monster Napój energetyczny Zero Sugar 500 ml', 6.49, { deposit: true }],
  [1, 'Coca-Cola Zero Napój gazowany 1,75 l', 8.49, { was: 10.09, deposit: true }],
  [2, 'Pepsi-Cola Zero cukru Napój gazowany o smaku cola 1,75 l', 18.78, { deposit: true }],
  [6, 'Cebula szalotka ok. 60 g', 4.26],
  [3, 'Torba T-shirt BIEK 1 szt', 2.07],
];
export const GLOVO_FEES = { delivery: { was: 5.99, paid: 0 }, services: { was: 3.99, paid: 0.67 } };
// As on the real order: Glovo's own rows add up to 0.26 more than it charged.
export const GLOVO_TOTAL = 227.69;
export const GLOVO_ITEMS_SUM = 227.95;

export async function drawGlovo({ width = 1080, order = GLOVO_ORDER, type = 'image/png' } = {}) {
  const k = width / 1080;
  const money = v => `${v.toFixed(2)} zł`;
  const paint = (ctx, measure) => {
    let y = 0;
    const text = (s, x, yy, { size = 42, weight = 500, color = '#111', align = 'left', strike = false } = {}) => {
      ctx.font = `${weight} ${size}px Arial, sans-serif`;
      ctx.fillStyle = color; ctx.textAlign = align;
      if (measure) return;
      ctx.fillText(s, x, yy);
      if (strike) { const w = ctx.measureText(s).width; ctx.fillRect(align === 'right' ? x - w : x, yy - size * 0.32, w, 3); }
    };
    const wrap = (s, max) => {
      ctx.font = '500 42px Arial, sans-serif';
      const lines = ['']; for (const w of s.split(' ')) { const t = `${lines.at(-1)} ${w}`.trim(); if (ctx.measureText(t).width > max) lines.push(w); else lines[lines.length - 1] = t; }
      return lines;
    };
    text('Biedronka Express - BIEK', 45, y = 390, { size: 58, weight: 700 });
    text('Order #100000000001', 45, y += 65, { color: '#777', size: 38 });
    text('Delivered  Dec 23, 2026, 11:14 AM', 45, y += 65, { size: 38 });
    text('Your order', 45, y += 480, { size: 56, weight: 700 });
    text(`${order.reduce((s, o) => s + o[0], 0)} products from Biedronka Express - BIEK`, 45, y += 60, { size: 36, color: '#555' });
    y += 85;
    for (const [q, name, price, o = {}] of order) {
      text(`${q}x`, 45, y, { weight: 700 });
      text(money(price), 1035, y, { align: 'right' });
      if (o.was) text(money(o.was), 1035, y + 56, { align: 'right', color: '#777', size: 36, strike: true });
      for (const [i, l] of wrap(name, 680).entries()) { if (i) y += 58; text(l, 165, y); }
      if (o.was) text(`-${Math.round((1 - price / o.was) * 100)}%`, 165, y += 70, { color: '#c00', size: 34 });
      if (o.deposit) text('Deposit included (0.50 zł/unit)', 165, y += 65, { color: '#777', size: 36 });
      y += 180;
    }
    const products = order.reduce((s, o) => s + (o[3]?.was ?? o[2]), 0), sub = order.reduce((s, o) => s + o[2], 0);
    const row = (a, b, st) => { text(a, 58, y, st); text(b, 1035, y, { ...st, align: 'right' }); y += 115; };
    row('Products', money(products)); row('Promotions', money(sub - products)); row('Subtotal', money(sub), { weight: 700 });
    // PRIME badge + thin strike-through, as Glovo draws them.
    const badge = (x) => {
      if (!measure) { ctx.fillStyle = '#5a45d0'; ctx.beginPath(); ctx.roundRect(x, y - 42, 210, 56, 8); ctx.fill(); ctx.fillStyle = '#f5b04c'; ctx.beginPath(); ctx.arc(x + 32, y - 14, 17, 0, 7); ctx.fill(); }
      text('PRIME', x + 60, y, { color: '#fff', weight: 700, size: 38 });
    };
    const fee = (name, was, paid) => {
      text(name, 58, y, { color: '#333', size: 40 });
      let x = 1021;
      ctx.font = '400 40px Arial, sans-serif';
      if (paid) { text(money(paid), x, y, { align: 'right', size: 40, weight: 400, color: '#333' }); x -= ctx.measureText(money(paid)).width + 26; }
      ctx.font = '400 40px Arial, sans-serif';
      const w = ctx.measureText(money(was)).width;
      text(money(was), x, y, { align: 'right', size: 40, weight: 400, color: '#333' });
      if (!measure) ctx.fillRect(x - w, y - 14, w, 2);
      badge(x - w - 235);
      y += 113;
    };
    y += 50;
    fee('Delivery', GLOVO_FEES.delivery.was, GLOVO_FEES.delivery.paid);
    fee('Services', GLOVO_FEES.services.was, GLOVO_FEES.services.paid);
    y += 60; row('Total paid', money(GLOVO_TOTAL), { size: 56, weight: 700 });
    text('Was charged on your card ending in 0000', 150, y, { size: 36 });
    text('Delivery details', 58, y += 210, { size: 56, weight: 700 });
    text('Testowa 1, 00-000 Miasto', 180, y += 110);
    return y + 500;
  };
  const c = document.createElement('canvas');
  const h = paint(c.getContext('2d'), true);
  c.width = width; c.height = Math.round(h * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.scale(k, k);
  paint(ctx, false);
  const blob = await new Promise(r => c.toBlob(r, type, 0.85));
  return new File([blob], 'glovo.png', { type });
}
