// The tax invoice as a PDF. Every amount comes from the stored invoice; nothing is calculated anew except
// how a line's GST is split into CGST and SGST.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const require = createRequire(import.meta.url);
const REGULAR = require.resolve('@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf'); // Latin and Hindi
const BOLD = require.resolve('@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf');
const LOGO = fileURLToPath(new URL('../../assets/logo.png', import.meta.url));
const GREEN = '#435C33', LIGHT = '#EEF2EA', LEFT = 36, WIDTH = 523, HALF = WIDTH / 2, BOTTOM = 800;

const STATE_CODES = {
  'Jammu and Kashmir': '01', 'Himachal Pradesh': '02', Punjab: '03', Chandigarh: '04', Uttarakhand: '05', Haryana: '06', Delhi: '07', Rajasthan: '08',
  'Uttar Pradesh': '09', Bihar: '10', Sikkim: '11', 'Arunachal Pradesh': '12', Nagaland: '13', Manipur: '14', Mizoram: '15', Tripura: '16', Meghalaya: '17',
  Assam: '18', 'West Bengal': '19', Jharkhand: '20', Odisha: '21', Chhattisgarh: '22', 'Madhya Pradesh': '23', Gujarat: '24',
  'Dadra and Nagar Haveli and Daman and Diu': '26', Maharashtra: '27', Karnataka: '29', Goa: '30', Lakshadweep: '31', Kerala: '32', 'Tamil Nadu': '33',
  Puducherry: '34', 'Andaman and Nicobar Islands': '35', Telangana: '36', 'Andhra Pradesh': '37', Ladakh: '38',
};

// ---- Amounts, in paise ----
const paise = (v) => Math.round(Number(v) * 100);
const show = (p) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (list) => list.reduce((a, b) => a + b, 0);
const percent = (r) => `${Number(Number(r).toFixed(2))}%`;

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  const [size, name] = [[1e7, 'crore'], [1e5, 'lakh'], [1e3, 'thousand'], [100, 'hundred']].find(([s]) => n >= s);
  return `${words(Math.floor(n / size))} ${name}${n % size ? ` ${words(n % size)}` : ''}`;
}
/** 251850 -> "Rupees two thousand five hundred eighteen and fifty paise only" */
export const inWords = (p) => `Rupees ${words(Math.floor(p / 100))}${p % 100 ? ` and ${words(p % 100)} paise` : ''} only`;

/**
 * Splits each line's GST into the taxes that were charged. Shared out by running totals per rate, so that
 * every column adds up to the stored CGST, SGST or IGST. -> { names, lines: [{ ..., split: { CGST: { rate, amount } } }] }
 */
export function splitTax(lines, breakdown) {
  const names = [...new Set(breakdown.map((t) => t.name))].sort();
  const groups = new Map(); // total rate -> what was charged at it
  for (const key of new Set(breakdown.map((t) => t.tax_class ?? null))) {
    const taxes = breakdown.filter((t) => (t.tax_class ?? null) === key);
    const rate = sum(taxes.map((t) => Number(t.rate))).toFixed(4);
    const g = groups.get(rate) ?? { taxes: {}, total: 0, upto: 0 };
    for (const t of taxes) {
      g.taxes[t.name] = { rate: Number(t.rate), amount: (g.taxes[t.name]?.amount ?? 0) + paise(t.amount) };
      g.total += paise(t.amount);
    }
    groups.set(rate, g);
  }
  return {
    names,
    lines: lines.map((line) => {
      const g = groups.get(Number(line.tax_rate).toFixed(4)), split = {};
      if (!g) return { ...line, split };
      const before = g.upto;
      g.upto += paise(line.tax);
      const used = Object.keys(g.taxes).sort();
      const share = (name, upto) => (g.total ? Math.round((upto * g.taxes[name].amount) / g.total) : 0);
      let rest = paise(line.tax);
      used.forEach((name, i) => {
        const amount = i === used.length - 1 ? rest : share(name, g.upto) - share(name, before);
        rest -= amount;
        split[name] = { rate: g.taxes[name].rate, amount };
      });
      return { ...line, split };
    }),
  };
}

// ---- Drawing ----
const place = (a) => [a.line1, a.line2, a.city, [a.state, a.postal_code].filter(Boolean).join(' - '), a.country_code === 'IN' ? null : a.country_code].filter(Boolean).join(', ');
const withCode = (state) => (STATE_CODES[state] ? `${state} (${STATE_CODES[state]})` : state ?? '');

export async function invoicePdf(v) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: `Tax invoice ${v.invoice_no}`, Author: v.seller_name } });
  const chunks = [], done = new Promise((resolve, reject) => { doc.on('end', resolve).on('error', reject).on('data', (c) => chunks.push(c)); });
  doc.registerFont('regular', REGULAR).registerFont('bold', BOLD);

  const font = (o = {}) => doc.font(o.bold ? 'bold' : 'regular').fontSize(o.size ?? 8);
  const text = (s, x, y, width, o = {}) => font(o).fillColor(o.color ?? '#111').text(String(s ?? ''), x, y, { width, align: o.align ?? 'left' });
  const height = (s, width, o) => font(o).heightOfString(String(s ?? ''), { width });
  const box = (x, y, w, h, fill) => {
    if (fill) doc.rect(x, y, w, h).fill(fill);
    doc.lineWidth(0.6).strokeColor('#333').rect(x, y, w, h).stroke();
  };
  const title = (s, x, y, w) => { box(x, y, w, 17, LIGHT); text(s, x, y + 3, w, { bold: true, align: 'center' }); };
  const pair = (x, y, h, [label, value], labelWidth) => {
    box(x, y, labelWidth, h); box(x + labelWidth, y, HALF - labelWidth, h);
    text(label, x + 4, y + 3, labelWidth - 6, { bold: true });
    text(value, x + labelWidth + 4, y + 3, HALF - labelWidth - 8);
  };
  const pairHeight = ([, value], labelWidth) => Math.max(17, height(value, HALF - labelWidth - 8) + 6);
  const d = v.seller_details, name = d.trade_name ?? v.seller_name;

  // Heading
  doc.image(LOGO, LEFT, 28, { fit: [92, 80] });
  text(name, LEFT + 104, 28, 234, { bold: true, size: name.length > 20 ? 13 : 18 });
  text([v.seller_address, [d.phone, d.email].filter(Boolean).join('  |  ')].filter(Boolean).join('\n'), LEFT + 104, doc.y + 2, 232);
  let y = Math.max(114, doc.y + 6);
  doc.rect(LEFT + 345, 30, WIDTH - 345, 28).fill(GREEN);
  text('TAX INVOICE', LEFT + 345, 34, WIDTH - 345, { bold: true, size: 14, color: '#fff', align: 'center' });
  [['Invoice No.', v.invoice_no], ['Invoice Date', v.issued_on], ['Order No.', v.order_no]].forEach(([a, b], i) => {
    text(a, LEFT + 348, 64 + i * 14, 66); text(b, LEFT + 414, 64 + i * 14, 109, { bold: true });
  });
  doc.moveTo(LEFT, y).lineTo(LEFT + WIDTH, y).lineWidth(1.5).strokeColor(GREEN).stroke();
  y += 10;

  // Who
  const bill = v.billing_address, ship = v.shipping_address, elsewhere = place(bill) !== place(ship) || bill.recipient_name !== ship.recipient_name;
  const customer = [['Name', bill.recipient_name], ['Address', place(bill)], ['Phone', bill.ph_no ?? ship.ph_no ?? '-'], ['GSTIN', bill.gstin ?? 'Unregistered']];
  const supplier = [['Name', v.seller_name], ['Address', v.seller_address], ['GSTIN', v.seller_gstin], ['Place of supply', withCode(v.place_of_supply)]];
  if (elsewhere) { customer.push(['Deliver to', `${ship.recipient_name}, ${place(ship)}`]); supplier.push(['', '']); }
  title('CUSTOMER DETAILS', LEFT, y, HALF); title('SUPPLIER DETAILS', LEFT + HALF, y, HALF);
  y += 17;
  customer.forEach((c, i) => {
    const h = Math.max(pairHeight(c, 78), pairHeight(supplier[i], 78));
    pair(LEFT, y, h, c, 78); pair(LEFT + HALF, y, h, supplier[i], 78);
    y += h;
  });
  y += 12;

  // Items
  const { names, lines } = splitTax(v.lines, v.tax_breakdown);
  const cols = [['S.No.', 26], ['Description', 0], ['HSN/SAC', 46], ['Qty', 26], ['UoM', 26], ['Rate', 48], ['Taxable', 54],
    ...names.flatMap((n) => [[`${n} %`, 36], [n, 46]]), ['Amount', 54]];
  cols[1][1] = WIDTH - sum(cols.map((c) => c[1]));
  const rowHeight = (cells) => Math.max(18, ...cells.map((c, i) => height(c, cols[i][1] - 5, { size: 7.5 }) + 7));
  const row = (cells, h, o = {}) => {
    let x = LEFT;
    cells.forEach((c, i) => {
      box(x, y, cols[i][1], h, o.fill);
      text(c, x + 2.5, y + 4, cols[i][1] - 5, { size: o.head ? 7 : 7.5, bold: o.head, color: o.head ? '#fff' : undefined, align: o.head ? 'center' : i === 1 ? 'left' : i >= 5 ? 'right' : 'center' });
      x += cols[i][1];
    });
    y += h;
  };
  const head = () => row(cols.map((c) => c[0]), 19, { head: true, fill: GREEN });
  const room = (h) => { if (y + h <= BOTTOM) return false; doc.addPage(); y = 36; return true; };
  const start = y;
  head();
  lines.forEach((l, i) => {
    const taxable = paise(l.taxable), off = paise(l.discount);
    const cells = [i + 1, off > 0 ? `${l.name}\nDiscount of ${show(off)} already taken off` : l.name, l.hsn ?? '', l.qty, 'Nos', show(taxable / l.qty), show(taxable),
      ...names.flatMap((n) => (l.split[n] ? [percent(l.split[n].rate), show(l.split[n].amount)] : ['-', '-'])), show(paise(l.amount))];
    const h = rowHeight(cells);
    if (room(h)) head();
    row(cells, h);
  });
  if (doc.bufferedPageRange().count === 1 && y - start < 140) row(cols.map(() => ''), 140 - (y - start)); // an open table, as on paper
  const total = Object.fromEntries(names.map((n) => [n, sum(v.tax_breakdown.filter((t) => t.name === n).map((t) => paise(t.amount)))]));
  const taxable = sum(lines.map((l) => paise(l.taxable)));
  if (room(20)) head();
  const wide = sum(cols.slice(0, 6).map((c) => c[1]));
  box(LEFT, y, wide, 19, LIGHT); text(`Total (${v.currency})`, LEFT, y + 4, wide, { bold: true, align: 'center', color: GREEN });
  let x = LEFT + wide;
  [show(taxable), ...names.flatMap((n) => ['', show(total[n])]), show(paise(v.total))].forEach((c, i) => {
    const w = cols[6 + i][1];
    box(x, y, w, 19, LIGHT); text(c, x + 2.5, y + 4, w - 5, { bold: true, size: 7.5, align: 'right' });
    x += w;
  });
  y += 31;

  // Sums, words and bank
  const due = paise(v.amount_due);
  const sums = [['Taxable amount', taxable], ...names.map((n) => [`Add: ${n}`, total[n]]), [`Total amount after tax (${v.currency})`, paise(v.total), true],
    ['Paid', paise(v.total) - due], ...(due ? [['Still to pay', due, true]] : [])];
  const bank = [['Bank name', d.bank_name], ['Branch', d.bank_branch], ['Account number', d.bank_account_no], ['IFSC', d.bank_ifsc]].filter(([, b]) => b);
  const said = v.currency === 'INR' ? inWords(paise(v.total)) : `${v.currency} ${show(paise(v.total))}`;
  const saidHeight = height(said, HALF - 8) + 8;
  room(Math.max(sums.length * 17, 17 + saidHeight + (bank.length ? 17 : 0) + sum(bank.map((b) => pairHeight(b, 90)))) + 50);
  let left = y, right = y;
  for (const [label, amount, strong] of sums) {
    const w = HALF * 0.64;
    box(LEFT + HALF, right, w, 17, strong && LIGHT); box(LEFT + HALF + w, right, HALF - w, 17, strong && LIGHT);
    text(label, LEFT + HALF + 4, right + 3, w - 6, { bold: true }); text(show(amount), LEFT + HALF + w, right + 3, HALF - w - 4, { bold: strong, align: 'right' });
    right += 17;
  }
  title('Total in words', LEFT, left, HALF); left += 17;
  box(LEFT, left, HALF, saidHeight); text(said, LEFT + 4, left + 4, HALF - 8, { align: 'center' }); left += saidHeight;
  if (bank.length) { title('Bank details', LEFT, left, HALF); left += 17; }
  for (const b of bank) { const h = pairHeight(b, 90); pair(LEFT, left, h, b, 90); left += h; }
  y = Math.max(left, right) + 14;
  text('Tax payable on reverse charge: No', LEFT, y, HALF);
  text(`For ${name}`, LEFT + HALF, y, HALF, { bold: true, align: 'center' });
  text('Computer generated invoice, no signature required', LEFT + HALF, y + 13, HALF, { size: 7, align: 'center' });

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count && count > 1; i++) {
    doc.switchToPage(i);
    text(`${v.invoice_no}, page ${i + 1} of ${count}`, LEFT, 815, WIDTH, { size: 7, align: 'right' });
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}
