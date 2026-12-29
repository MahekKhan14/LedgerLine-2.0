// Money helpers. Amounts are stored as rupees with two decimals, always rounded
// through these helpers so comparisons use whole paise and never drift.
export const r2 = (n) => Math.round((Number(n) || 0) * 100 + (Number(n) < 0 ? -1e-9 : 1e-9)) / 100;
export const paise = (n) => Math.round((Number(n) || 0) * 100 + 1e-7);

/**
 * GST split for one invoice.
 * Same state as the supplier: CGST + SGST (half each). Different state: IGST.
 */
export function gstTotals(taxable, ratePct, supplierState, clientState) {
  const base = r2(taxable);
  const rate = Number(ratePct) || 0;
  const tax = r2((base * rate) / 100);
  const intra = !clientState || !supplierState || String(clientState) === String(supplierState);
  const half = r2(tax / 2);
  return {
    taxable: base, rate, intra,
    cgst: intra ? half : 0, sgst: intra ? r2(tax - half) : 0, igst: intra ? 0 : tax,
    tax, total: r2(base + tax),
  };
}

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const below100 = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const below1000 = (n) => (n >= 100 ? `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${below100(n % 100)}` : ''}` : below100(n));

/** Indian numbering (crore, lakh, thousand) for the "amount in words" line on invoices. */
export function rupeesInWords(amount) {
  const total = paise(amount);
  let rupees = Math.floor(total / 100);
  const ps = total % 100;
  if (rupees === 0 && ps === 0) return 'Zero rupees only';
  const parts = [];
  const crore = Math.floor(rupees / 1e7); rupees %= 1e7;
  const lakh = Math.floor(rupees / 1e5); rupees %= 1e5;
  const thousand = Math.floor(rupees / 1e3); rupees %= 1e3;
  if (crore) parts.push(`${below1000(crore)} crore`);
  if (lakh) parts.push(`${below100(lakh)} lakh`);
  if (thousand) parts.push(`${below100(thousand)} thousand`);
  if (rupees) parts.push(below1000(rupees));
  const main = parts.join(' ');
  const words = `${main ? `${main} rupees` : ''}${ps ? `${main ? ' and ' : ''}${below100(ps)} paise` : ''} only`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
