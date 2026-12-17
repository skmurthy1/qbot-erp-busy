// Heuristic reading of an uploaded bill into a voucher proposal. This is deliberately
// conservative: it fills what it can prove from the text, lists what it could not, and
// the operator reviews every field before anything is saved. No AI service is called.

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/g;
const MAX_LINES = 40;

const TYPE_CUES = [
  ['credit_note', /\bcredit\s+note\b/i],
  ['debit_note', /\bdebit\s+note\b/i],
  ['purchase_order', /\bpurchase\s+order\b|\bP\.?O\.?\s*(?:no|number)\b/i],
  ['delivery_challan', /\bdelivery\s+challan\b|\bchallan\s+no\b/i],
  ['quotation', /\bquotation\b|\bproforma\b|\bestimate\b|\bquote\b/i],
  ['receipt', /\breceipt\s+(?:voucher|no)\b|\breceived\s+with\s+thanks\b/i],
  ['payment', /\bpayment\s+(?:voucher|no)\b|\bpaid\s+to\b/i],
  ['expense_report', /\bexpense\s+(?:report|claim|voucher)\b/i],
  ['purchase', /\bpurchase\s+(?:bill|invoice|voucher)\b|\bsupplier\b|\bvendor\b|\bpurchase\b/i],
  ['sales', /\btax\s+invoice\b|\binvoice\b|\bbill\s+to\b/i],
];

const SKIP_LINE =
  /^\s*(?:\d+\s*[.)]?\s*)?(?:total|grand\s+total|sub\s*-?\s*total|taxable|tax\s+amount|cgst|sgst|igst|cess|discount|round\s*-?\s*off|amount\s+in\s+words|bank\s+details|place\s+of\s+supply|terms|e\s*&\s*o\.?e|for\s+|authori[sz]ed|declaration|rupees?|gstin|date|invoice\s+no|bill\s+no|voucher\s+no|hsn\s*\/?\s*sac|items?\s*\/\s*ledger|description|particulars|qty|quantity|rate|amount|sl\.?\s*no|sr\.?\s*no)\b/i;

// Junk sits anywhere on a footer line ("Add : CGST @ 9%", "Tel. : ...", bank block, terms).
const SKIP_ANYWHERE =
  /\b(?:cgst|sgst|igst|cess|reverse\s+charge|place\s+of\s+supply|ifsc|account\s*(?:no|number)|a\/c|tel\.?|telephone|phone|mobile|email|e-mail|website|receiver'?s?\s+signature|signature|authori[sz]ed\s+signatory|terms\s*(?:&|and)\s*conditions|jurisdiction|stipulated\s+time|goods\s+once\s+sold)\b/i;

// A printed "--" or "-" is an empty quantity/price cell, not a description word.
const PLACEHOLDER = /^[-–—.]+$/;
// A real money cell is grouped (1,62,000.00) or carries paise; a bare 2 or phone number is not.
const MONEY_SHAPE = /,\d{2,3}(?:\.\d{2})?$|\.\d{2}$/;

function money(raw) {
  const value = Number.parseFloat(String(raw).replace(/,/g, ''));
  return Number.isFinite(value) ? Math.abs(value) : null;
}

function cleanLines(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/\t/g, '   ').replace(/[ \u00a0]+/g, ' ').trim())
    .filter(Boolean);
}

function isoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const fullYear = year < 100 ? 2000 + year : year;
  if (fullYear < 2000 || fullYear > 2100) return null;
  const stamp = new Date(Date.UTC(fullYear, month - 1, day));
  if (stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) return null;
  return stamp.toISOString().slice(0, 10);
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function numericDate(raw) {
  const match = String(raw).match(/^(\d{1,4})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (!match) return null;
  const [first, second, third] = match.slice(1).map(Number);
  if (match[1].length === 4) return isoDate(first, second, third);
  // Indian bills are day-first; a value above 12 in the middle means month-first.
  if (second > 12 && first <= 12) return isoDate(third, first, second);
  return isoDate(third, second, first);
}

function findDate(lines) {
  const labelled =
    /(?:invoice|bill|voucher|document|dated|date)\s*(?:date|dt|no\.?|number|#)?\s*[:\-]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{2,4})/i;
  for (const line of lines) {
    const match = line.match(labelled);
    if (!match) continue;
    const parsed = numericDate(match[1]) ?? wordedDate(match[1]);
    if (parsed) return parsed;
  }
  // A worded date ("10 Dec 2026") is unambiguous, so it beats a bare numeric one —
  // browser print headers put a timestamp like "12/10/26, 11:55 PM" above the invoice.
  for (const line of lines) {
    for (const match of line.matchAll(/\b(\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{2,4})\b/g)) {
      const parsed = wordedDate(match[1]);
      if (parsed) return parsed;
    }
  }
  for (const line of lines) {
    for (const match of line.matchAll(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\b/g)) {
      const parsed = numericDate(match[1]);
      if (parsed) return parsed;
    }
  }
  return null;
}

function wordedDate(raw) {
  const match = String(raw).match(/^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-](\d{2,4})$/);
  if (!match) return null;
  const month = MONTHS[match[2].slice(0, 3).toLowerCase()] ?? MONTHS[match[2].slice(0, 4).toLowerCase()];
  return month ? isoDate(Number(match[3]), month, Number(match[1])) : null;
}

function findInvoiceNumber(lines) {
  const pattern = /(?:invoice|bill|voucher)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9/_\-.]{0,40})/i;
  for (const line of lines) {
    const match = line.match(pattern);
    if (!match) continue;
    const value = match[1].replace(/[.,;:]+$/, '');
    if (/^\d{1,2}[\/\-.]\d{1,2}/.test(value)) continue;
    return value;
  }
  return null;
}

/**
 * The 12-digit e-way bill number a supplier's bill prints ("e-Way Bill No.: 123456789012").
 * Spaces and dashes inside the number are common on scans, so the run is re-joined first.
 */
function findEWayBill(lines) {
  const label = /(?:e\s*[-–]?\s*way\s*bill|\bewb\b|\be\s*w\s*b\b)/i;
  for (const line of lines) {
    const at = line.search(label);
    if (at < 0) continue;
    const compact = line.slice(at).replace(/[\s\-–—./]/g, '');
    const run = compact.match(/(?<!\d)(\d{12})(?!\d)/);
    if (run) return run[1];
  }
  return null;
}

function lastNumberOn(line) {
  const numbers = [...line.matchAll(/(?:₹|Rs\.?|INR)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi)]
    .map((match) => ({ raw: match[1], value: money(match[1]) }))
    .filter((entry) => entry.value !== null);
  return numbers.length ? numbers[numbers.length - 1].value : null;
}

function findLabelledAmount(lines, pattern) {
  for (const line of lines) {
    if (!pattern.test(line)) continue;
    const value = lastNumberOn(line);
    if (value !== null && value > 0) return value;
  }
  return null;
}

/** "Total quantity 1" is a line count, not money; a named total wins over a bare one. */
function findTotalAmount(lines) {
  const named = /\b(?:grand\s+total|invoice\s+total|bill\s+total|total\s+amount|amount\s+payable)\b/i;
  const bare = /\btotal\b(?!\s*(?:quantity|qty|items?|tax|words|count))/i;
  return findLabelledAmount(lines, named) ?? findLabelledAmount(lines, bare);
}

function findTax(lines, label) {  const pattern = new RegExp(`\\b${label}\\b`, 'i');
  for (const line of lines) {
    if (!pattern.test(line)) continue;
    const numbers = [...line.matchAll(/([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(%?)/g)]
      .map((match) => ({ value: money(match[1]), percent: Boolean(match[2]) }))
      .filter((entry) => entry.value !== null);
    const amounts = numbers.filter((entry) => !entry.percent && entry.value > 0 && entry.value <= 10000000);
    if (amounts.length) return amounts[amounts.length - 1].value;
  }
  return null;
}

/** A merged OCR line can put a column heading ("PLACE OF SUPPLY") right after the label. */
const HEADING_ONLY = /^(?:place\s+of\s+supply|billing\s+address|shipping\s+address)\b/i;

function labelledParty(lines, ownName) {
  // "Party Details :" on a buyer block is not a name, and the party is never this company.
  const label = /^\s*(?:bill\s*to|billed\s*to|invoice\s*to|buyer|customer|party(?:\s*name)?(?!\s*details)|supplier|sold\s+to|received\s+from|paid\s+to)\b\s*[:\-]?\s*(.*)$/i;
  const own = normaliseMatch(ownName);
  const usable = (value) => {
    const name = tidyParty(value);
    if (!name || HEADING_ONLY.test(name)) return null;
    return normaliseMatch(name) === own ? null : name;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(label);
    if (!match) continue;
    const inline = usable(match[1]);
    if (inline) return inline;
    for (let step = 1; step <= 2 && index + step < lines.length; step += 1) {
      const candidate = usable(lines[index + step]);
      if (candidate) return candidate;
    }
  }
  return null;
}

/**
 * A purchase bill names the seller in its letterhead, above the first GSTIN. That company
 * is the party; the "Party Details" block names us. Only all-caps letterhead lines qualify
 * so an address or a "Tax Invoice" banner can never be taken for a name.
 */
function issuerName(lines, ownName) {
  const own = normaliseMatch(ownName);
  for (const line of lines) {
    if (/\bGSTIN\b/i.test(line)) break;
    if (!/^[A-Z][A-Z0-9 &.(),'-]+$/.test(line)) continue;
    if (!/[A-Z]{3}/.test(line)) continue;
    if (/\b(?:invoice|receipt|challan|quotation|order|copy|original|duplicate|tax)\b/i.test(line)) continue;
    const name = tidyParty(line);
    if (name && normaliseMatch(name) !== own) return name;
  }
  return null;
}

const STATE_TAIL =
  /\s+(?:jammu\s+and\s+kashmir|himachal\s+pradesh|punjab|chandigarh|uttarakhand|haryana|delhi|rajasthan|uttar\s+pradesh|bihar|sikkim|arunachal\s+pradesh|nagaland|manipur|mizoram|tripura|meghalaya|assam|west\s+bengal|jharkhand|odisha|chhattisgarh|madhya\s+pradesh|gujarat|dadra\s+and\s+nagar\s+haveli(?:\s+and\s+daman\s+and\s+dii)?|maharashtra|karnataka|goa|lakshadweep|kerala|tamil\s+nadu|puducherry|andaman\s+and\s+nicobar\s+islands|telangana|andhra\s+pradesh|ladakh)\s*\(\d{1,2}\)\s*$/i;

// A label can merge with a fragment of the buyer block ("Billed to F Shippedto :").
const PARTY_NOISE =
  /\b(?:billed\s*to|bill\s*to|shipped\s*to|shippedto|ship\s*to|invoice\s*to|sold\s*to|place\s+of\s+supply|consignee)\b/gi;

/**
 * OCR keeps both side-by-side party columns, so every line can arrive twice:
 * "ASHWA TECHNOLOGIES ASHWA TECHNOLOGIES". A line whose two halves repeat exactly
 * is collapsed to one copy.
 */
function collapseDoubled(raw) {
  const value = String(raw ?? '').trim();
  const words = value.split(/\s+/).filter(Boolean);
  if (words.length >= 4 && words.length % 2 === 0) {
    const half = words.length / 2;
    const left = words.slice(0, half).join(' ').toLowerCase();
    const right = words.slice(half).join(' ').toLowerCase();
    if (left === right) return words.slice(0, half).join(' ');
  }
  return value;
}

function tidyParty(raw) {
  let value = String(raw ?? '')
    .replace(PARTY_NOISE, ' ')
    .replace(/\b(?:gstin|gst\s*no|address|addr|phone|ph\.?|mobile|email|state\s*code)\b.*$/i, '')
    .replace(STATE_TAIL, '')
    .replace(/^[^A-Za-z0-9]+/, '')
    .replace(/[.,;:|\-\u2013]+$/, '')
    .trim();
  value = collapseDoubled(value);
  if (value.length < 3) return null;
  if (!/[A-Za-z]{3}/.test(value)) return null;
  if (value.length > 90) value = value.slice(0, 90).trim();
  return value;
}

/** The party's GSTIN is the one printed beside the party, not the seller's at the top. */
function gstinNear(lines, partyName, ownGstin) {
  const own = String(ownGstin ?? '').toUpperCase();
  const pattern = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/gi;
  const find = (text) =>
    (String(text).toUpperCase().match(pattern) ?? []).find((value) => value !== own) ?? null;
  const name = String(partyName ?? '').trim().toLowerCase();
  if (name) {
    const index = lines.findIndex((line) => line.toLowerCase().includes(name));
    if (index >= 0) {
      // The GSTIN is printed below the name, but a merged scan can push it several address
      // lines down. The upward window stays at two lines: the seller's header sits above.
      for (let step = 0; step <= 8; step += 1) {
        const down = find(lines[index + step] ?? '');
        if (down) return down;
        if (step > 0 && step <= 2) {
          const up = find(lines[index - step] ?? '');
          if (up) return up;
        }
      }
    }
  }
  const label = /^\s*(?:bill\s*to|billed\s*to|invoice\s*to|buyer|customer|consignee|sold\s*to|supplier|vendor)\b/i;
  for (let index = 0; index < lines.length; index += 1) {
    if (!label.test(lines[index])) continue;
    for (let step = 0; step <= 8; step += 1) {
      const candidate = find(lines[index + step] ?? '');
      if (candidate) return candidate;
    }
  }
  return null;
}

function normaliseMatch(value) {
  return ` ${String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
}

function matchedAccounts(text, accounts, ownName) {
  const haystack = normaliseMatch(text);
  const own = normaliseMatch(ownName);
  return (Array.isArray(accounts) ? accounts : [])
    .filter((account) => account && typeof account.name === 'string' && account.name.trim().length >= 3)
    .filter((account) => normaliseMatch(account.name) !== own)
    .filter((account) => haystack.includes(normaliseMatch(account.name)))
    .sort((left, right) => right.name.length - left.name.length);
}

// A row's trailing unit ("1.00 NO'S", "2 PCS") is a column value, not part of the item name.
const UNIT_TAIL =
  /\s+(?:NO'?S?\.?|NOS\.?|PCS?\.?|UNITS?|SETS?|BOX(?:ES)?|KGS?|KGM|LTR|LITRE?S?|MTR|MTRS|BAGS?|DOZ(?:EN)?s?|PKTS?|PAIRS?)\s*$/i;

// A detail sub-line is free text under an item row. Anything that looks like a footer,
// another row, or a bare money cell ends the block.
const DETAIL_HEADING = /^(?:tax\s*rate|taxable\s*amt|hsn\s*\/?\s*sac|description|particulars|s\.?n\.?|sr\.?\s*no)\b/i;
const MONEY_ONLY = /^[\d,.\s\-–—()₹]+$/;
const ADDRESS_HINT =
  /\b(?:road|street|floor|building|market|nagar|village|colony|layout|sector|cross|lane|near|plot|survey|door|urban|rural|pin\s*code)\b/i;

/**
 * Reads one printed item row. Returns null when the line is not a row, or
 * `{ rejected }` when it looks like a row but cannot be proven.
 * @param {boolean} strict  OCR text: only accept a row that proves qty × rate ≈ amount.
 *   A scan loses column gaps, so any two numbers on a line (a date, a total) could look like
 *   an item; without the arithmetic proof the caller prefers one line for the bill total.
 */
function readItemRow(line, strict) {
  if (SKIP_LINE.test(line) || SKIP_ANYWHERE.test(line)) return null;
  if (/(?:^|\s)\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d](?:\s|$)/i.test(line)) return null;
  if (/^\s*[\d]{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/.test(line)) return null;

  const tokens = line.split(/\s{2,}| {1,}/).filter(Boolean);
  let start = 0;
  if (tokens.length > 3 && /^\d{1,3}[.)]?$/.test(tokens[0])) start = 1;
  const body = tokens.slice(start);
  const numbers = [];
  const words = [];
  let gstRate = null;
  for (let index = 0; index < body.length; index += 1) {
    const token = body[index].replace(/[|]/g, '');
    if (!token || PLACEHOLDER.test(token)) continue;
    // OCR reads a blank table cell as "N.A." or "-|0.00"; neither is a word or an amount.
    if (/^(?:n\.?\s*a\.?|n\/a|nil|na)$/i.test(token)) continue;
    if (/^[-\u2013\u2014]\s*\d[\d,]*(?:\.\d{1,2})?$/.test(token)) continue;
    if (/^\d{1,2}%$/.test(token) || /%$/.test(token)) {
      const rate = Number.parseInt(token, 10);
      if ([0, 5, 12, 18, 28].includes(rate) && gstRate == null) gstRate = rate;
      continue;
    }
    if (/^\d[\d,]*(?:\.\d{1,2})?$/.test(token)) {
      const value = money(token);
      if (value === null) continue;
      // An un-grouped 4–8 digit integer early in the row is the HSN/SAC code.
      const looksLikeHsn = /^\d{4,8}$/.test(token) && words.length > 0 && numbers.length === 0;
      if (looksLikeHsn) {
        words.push(`\u0000${token}`);
        continue;
      }
      numbers.push({ value, raw: token });
      continue;
    }
    words.push(token);
  }

  const hsnToken = words.find((word) => word.startsWith('\u0000'));
  let description = words
    .map((word) => (word.startsWith('\u0000') ? '' : word))
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/^[^A-Za-z0-9]+/, '')
    .trim();
  if (numbers.length < 1 || description.replace(/[^A-Za-z]/g, '').length < 3) return null;

  const values = numbers.map((entry) => entry.value);
  let qty = null;
  let rate = null;
  let amount = null;
  for (let index = values.length - 1; index >= 2; index -= 1) {
    const candidateAmount = values[index];
    const candidateRate = values[index - 1];
    const candidateQty = values[index - 2];
    if (candidateQty > 0 && candidateRate > 0 && candidateAmount > 0
      && Math.abs(candidateQty * candidateRate - candidateAmount) <= Math.max(2, candidateAmount * 0.03)) {
      [qty, rate, amount] = [candidateQty, candidateRate, candidateAmount];
      break;
    }
  }
  if (amount === null) {
    // A service row prints "--" for qty/price, so the row is proven by its HSN and a money
    // cell instead of arithmetic. A bare "Site No 2" or a phone number never qualifies.
    const last = numbers[numbers.length - 1];
    const cell = MONEY_SHAPE.test(last.raw);
    // An address line can carry one or two bare numbers ("No 1 ABOVE ZAM ZAM SUPER MARKET,
    // 2nd" printed twice by a merged scan). It is not a row, so it must not raise the
    // "rows were left out" warning.
    const addressLike = ADDRESS_HINT.test(line);
    const rowLike = !addressLike && (Boolean(hsnToken) || numbers.length >= 2 || cell);
    if (!cell && !hsnToken) return strict && rowLike ? { rejected: description } : null;
    if (strict && !hsnToken) return { rejected: description };
    amount = last.value;
    if (amount <= 0) return null;
    rate = amount;
    qty = 1;
  }
  if (description.length > 120) return null;
  const stripped = description.replace(UNIT_TAIL, '').trim();
  if (stripped.replace(/[^A-Za-z]/g, '').length >= 3) description = stripped;
  return {
    item: {
      description: description.slice(0, 120),
      hsn: hsnToken ? hsnToken.slice(1) : '',
      qty,
      rate,
      gstRate,
      amount,
    },
  };
}

/** The free-text sub-lines a bill prints under an item row ("Dell Latitude 5440"…). */
function readDetails(lines, from, max = 8) {
  const details = [];
  let cursor = from;
  while (cursor < lines.length && details.length < max) {
    const line = lines[cursor];
    if (
      SKIP_LINE.test(line) ||
      SKIP_ANYWHERE.test(line) ||
      DETAIL_HEADING.test(line) ||
      MONEY_ONLY.test(line) ||
      /(?:^|\s)\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d](?:\s|$)/i.test(line) ||
      /^\s*\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/.test(line) ||
      readItemRow(line, false)
    ) {
      break;
    }
    if (line.length > 120 || line.replace(/[^A-Za-z]/g, '').length < 2) break;
    details.push(line);
    cursor += 1;
  }
  return { details, cursor };
}

function parseItems(lines, { strict = false } = {}) {
  const items = [];
  const rejected = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (items.length >= MAX_LINES) break;
    const row = readItemRow(lines[index], strict);
    if (!row) continue;
    if (row.rejected) {
      rejected.push(row.rejected);
      continue;
    }
    const item = row.item;
    const { details, cursor } = readDetails(lines, index + 1);
    if (details.length) {
      item.details = details;
      index = cursor - 1;
    }
    items.push(item);
  }
  return { items, rejected };
}

function inferType(text, hint) {
  const allowed = new Set([
    'sales', 'purchase', 'receipt', 'payment', 'contra', 'journal', 'stock_journal',
    'physical_stock', 'credit_note', 'debit_note', 'quotation', 'delivery_challan',
    'receipt_note', 'purchase_order', 'rejection_in', 'rejection_out', 'expense_report',
    'payroll', 'attendance', 'memorandum',
  ]);
  const start = allowed.has(hint) ? hint : 'sales';
  for (const [type, cue] of TYPE_CUES) {
    if (cue.test(text)) {
      // A plain invoice on the purchase screen is still a purchase bill; the screen wins
      // when the document gives no stronger word than "invoice".
      if (type === 'sales' && (start === 'purchase' || start === 'purchase_order')) continue;
      return type;
    }
  }
  return start;
}

function preview(text) {
  return String(text ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1400);
}

// The buyer block runs from the party name down to its GSTIN; a scan prints both
// side-by-side columns, so each line is collapsed before it is kept.
const ADDRESS_STOP = /^\s*(?:gstin|gst\s*no|gstin\s*\/\s*uin|uin|cin|pan)\b/i;
const ADDRESS_LABEL =
  /^\s*(?:bill(?:ed)?\s*to|shipped\s*to|ship\s*to|invoice\s*to|sold\s*to|buyer|customer|consignee|place\s+of\s+supply|terms|declaration|bank\s+details|for\s+[A-Z])\b/i;

function partyAddressBlock(lines, partyName) {
  const name = String(partyName ?? '').trim().toLowerCase();
  if (!name) return null;
  const index = lines.findIndex((line) => collapseDoubled(line).toLowerCase().includes(name));
  if (index < 0) return null;
  const kept = [];
  for (let cursor = index + 1; cursor < lines.length && kept.length < 6; cursor += 1) {
    const line = collapseDoubled(lines[cursor]);
    if (!line) continue;
    if (
      ADDRESS_STOP.test(line) ||
      SKIP_LINE.test(line) ||
      SKIP_ANYWHERE.test(line) ||
      ADDRESS_LABEL.test(line) ||
      DETAIL_HEADING.test(line) ||
      /(?:^|\s)\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d](?:\s|$)/i.test(line) ||
      readItemRow(line, false)
    ) {
      break;
    }
    if (line.toLowerCase() === name) continue;
    if (line.replace(/[^A-Za-z0-9]/g, '').length < 4) continue;
    kept.push(line.replace(/^[^A-Za-z0-9]+/, '').trim());
  }
  return kept.length ? kept.join('\n') : null;
}

/**
 * @param {object} input
 * @param {string} input.text          extracted plain text ('' when unreadable)
 * @param {string} input.fileName      original name, used in the narration
 * @param {string} input.typeHint      voucher type the screen is showing
 * @param {Array}  input.accounts      ledger masters for party/ledger matching
 * @param {string} input.ownGstin      the company's own GSTIN, never the party
 * @param {string} input.ownName       the company's own business name
 * @param {boolean} input.ocr          true when the text came from OCR of a scan
 */
export function buildProposal({ text, fileName, typeHint, accounts = [], ownGstin = '', ownName = '', ocr = false }) {
  const lines = cleanLines(text);
  const plain = lines.join('\n');
  const attachmentOnly = !plain.trim();

  const own = String(ownGstin ?? '').toUpperCase();
  const allGstins = [...new Set((plain.toUpperCase().match(GSTIN) ?? []))].filter((value) => value !== own);

  const matches = matchedAccounts(plain, accounts, ownName);
  const voucherType = inferType(plain, typeHint);
  const purchaseSide = new Set([
    'purchase', 'purchase_order', 'receipt_note', 'expense_report', 'debit_note', 'rejection_in',
  ]);
  // A printed "Bill To"/"Billed To" label is the strongest evidence of the party, then the
  // seller's letterhead on a purchase bill; a ledger name picked out of boilerplate ("Bank
  // details") must never override either.
  const labelled = labelledParty(lines, ownName);
  const issuer = !labelled && purchaseSide.has(voucherType) ? issuerName(lines, ownName) : null;
  const partyName = labelled ?? issuer ?? matches[0]?.name ?? null;
  // On a purchase the seller is the party, so their GSTIN at the top is the right one; on a
  // sales bill a GSTIN is trusted only beside the bill-to name, else a distant one stays blank.
  const partyGstin = issuer
    ? gstinNear(lines, issuer, own) ?? allGstins[0] ?? null
    : gstinNear(lines, partyName, own) ?? (partyName ? null : allGstins[0] ?? null);
  // Only a named buyer/seller block proves where the party sits; a ledger name picked
  // out of boilerplate ("Bank details") must never anchor an address.
  const partyAddress = partyName && (labelled || issuer) ? partyAddressBlock(lines, partyName) : null;

  const date = findDate(lines);
  const invoiceNumber = findInvoiceNumber(lines);
  const ewayBillNo = findEWayBill(lines);
  const cgst = findTax(lines, 'cgst');
  const sgst = findTax(lines, 'sgst');
  const igst = findTax(lines, 'igst');
  const taxTotal = (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0);
  let taxable = findLabelledAmount(lines, /\b(?:taxable(?:\s+value)?|sub\s*-?\s*total|subtotal)\b/i);
  let amount = findTotalAmount(lines);
  if (amount === null && taxable !== null) amount = taxable + taxTotal;
  if (taxable === null && amount !== null && taxTotal > 0) taxable = Math.max(0, amount - taxTotal);

  const inventoryTypes = new Set([
    'sales', 'purchase', 'credit_note', 'debit_note', 'quotation', 'delivery_challan',
    'receipt_note', 'purchase_order', 'rejection_in', 'rejection_out', 'expense_report',
  ]);
  const itemTypes = inventoryTypes.has(voucherType);
  const parsed = itemTypes ? parseItems(lines, { strict: ocr }) : { items: [], rejected: [] };
  // A lone service row carries no per-row tax column; the bill's own CGST+SGST gives the slab.
  if (parsed.items.length === 1 && parsed.items[0].gstRate == null && taxable && taxTotal > 0) {
    const implied = Math.round((taxTotal / taxable) * 100);
    const slab = [0, 5, 12, 18, 28].find((value) => Math.abs(value - implied) <= 0.6);
    if (slab !== undefined) parsed.items[0].gstRate = slab;
  }

  const warnings = [];
  if (ocr) {
    warnings.push('Read from a scan by OCR — check every field before saving.');
  }
  if (attachmentOnly) {
    warnings.push(
      'This file has no readable text (an image, or a scanned page without a text layer). It is attached so you can type the voucher against it.',
    );
  } else {
    if (!date) warnings.push('No date was found — check the voucher date.');
    if (amount === null && taxable === null) warnings.push('No total was found — enter the amount.');
    if (itemTypes && parsed.items.length === 0) {
      warnings.push('Item rows could not be read reliably — the voucher starts with one line for the total.');
    }
    if (ocr && parsed.rejected.length > 0) {
      warnings.push(`${parsed.rejected.length} item row(s) from the scan could not be matched and were left out.`);
    }
    if (!partyName) warnings.push('The party name was not found — pick it from the ledger list.');
    if (!partyName && allGstins.length > 1) {
      warnings.push('More than one GSTIN was found; the first non-company one was used.');
    }
    if (!partyGstin) warnings.push('No party GSTIN was found.');
  }

  let confidence = 'low';
  if (!attachmentOnly) {
    const proves = [date, amount ?? taxable, partyName ?? partyGstin, parsed.items.length > 0].filter(Boolean).length;
    confidence = proves >= 3 ? 'high' : proves >= 2 ? 'medium' : 'low';
    // OCR can misread a digit; it never earns the "high" label that a text layer does.
    if (ocr && confidence === 'high') confidence = 'medium';
  }

  const ledger = {};
  if (voucherType === 'contra') {
    ledger.from = matches[0]?.name ?? null;
    ledger.to = matches[1]?.name ?? null;
  } else if (voucherType === 'journal') {
    ledger.debit = matches[0]?.name ?? null;
    ledger.credit = matches[1]?.name ?? null;
  }

  const narration = attachmentOnly
    ? `Attached: ${fileName}`
    : `Imported from ${fileName}${invoiceNumber ? ` · ${invoiceNumber}` : ''}`;

  return {
    attachmentOnly,
    ocr,
    confidence,
    voucherType,
    date,
    partyName,
    partyGstin,
    partyAddress,
    invoiceNumber,
    ewayBillNo,
    narration,
    amount,
    taxable,
    tax: { cgst, sgst, igst },
    lines: parsed.items,
    ledger,
    warnings,
    textPreview: preview(plain),
  };
}
