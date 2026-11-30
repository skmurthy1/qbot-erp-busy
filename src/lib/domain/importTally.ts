// Tally XML migration reader (blueprint ch11 §11.1, F-11).
//
// TallyPrime writes two dialects that both end up here:
//
//   Export → "Masters and Transactions"
//     <tallymessage><company name="…"><master><ledger …><name>Sales A/c</name><parent>Sales Accounts</parent>
//     …<vouchers><voucher date="20260401" voucherType="Sales" partyName="Raj Traders">
//          <allinventoryentries><inventoryentry ledgerName="Sales" amount="10000">
//            <allitemrights><stockitem name="LED Bulb 9W"/><rate value="1000"/><quantity value="10"/>
//          <allledgerentries><ledgerentry ledgerName="Output CGST" amount="-900"/>
//
//   Export/Import → "Vouchers", all fields
//     <ENVELOPE><DATA><IMPORTDATA><TALLYMESSAGE><VOUCHER VCHTYPE="Sales" ACTION="Create">
//       <DATE>20260401</DATE><PARTYLEDGERNAME>Raj Traders</PARTYLEDGERNAME>
//       <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>LED Bulb 9W</STOCKITEMNAME><RATE>1000</RATE>
//       <ALLLEDGERENTRIES.LIST><LEDGERNAME>Output CGST</LEDGERNAME><AMOUNT>-900</AMOUNT>
//
// Element names are matched case-insensitively and ".LIST" is stripped by the XML reader,
// each field is read as an attribute *or* a child element, and a container is flattened
// when it wraps single entries. That covers both dialects without a schema per version.
import {
  addIssue,
  emptyDraft,
  mapLedgerFromSource,
  mapTaxability,
  mapVoucherType,
  normaliseUqc,
  parseDateLoose,
  parseMoney,
  parseRate,
  stripBom,
  type ImportDraft,
  type ImportLine,
} from './importModel';
import { financialYearLabel } from './date';
import { attr, child, descendants, field, parseXml, type XmlNode } from './xml';
import { GROUP_NATURE, type LedgerGroup } from './types';

/** Elements inside a voucher: Tally nests entries one level deeper in the newer dialect. */
const VOUCHER_CONTAINERS = ['voucher', 'vouchers', 'tallymessage', 'importdata'];

/** Collect every element with this name that is not nested under one of `under`. */
function collect(root: XmlNode, name: string, under: string[] = []): XmlNode[] {
  const out: XmlNode[] = [];
  const visit = (node: XmlNode, blocked: boolean) => {
    for (const entry of node.children) {
      if (!blocked && entry.name === name) out.push(entry);
      visit(entry, blocked || under.includes(entry.name));
    }
  };
  visit(root, false);
  return out;
}

/** "Yes"/"true"/"1" — Tally spells booleans three ways across versions. */
function isTruthy(value: string): boolean {
  return /^(yes|y|true|t|1)$/.test(value.trim().toLowerCase());
}

/** A repeating container (`<allledgerentries>`) holding single entries (`<ledgerentry>`),
 *  or — in the import dialect — the entry itself. Both flatten to entry nodes. */
function entryNodes(voucher: XmlNode, container: string, single: string): XmlNode[] {
  const out: XmlNode[] = [];
  const seen = new Set<XmlNode>();
  const push = (node: XmlNode) => {
    if (!seen.has(node)) {
      seen.add(node);
      out.push(node);
    }
  };
  for (const node of collect(voucher, container, VOUCHER_CONTAINERS)) {
    const inner = node.children.filter((entry) => entry.name === single || entry.name === container);
    if (inner.length) inner.forEach(push);
    else push(node);
  }
  for (const node of collect(voucher, single, VOUCHER_CONTAINERS)) push(node);
  return out;
}

/** Place of supply arrives as "27-Maharashtra", "MAHARASHTRA", or a bare "27". */
const STATE_BY_NAME: Record<string, string> = {
  andaman: '35', andhrapradesh: '28', arunachal: '12', assam: '18', bihar: '10', chandigarh: '04',
  chhattisgarh: '22', dadranagarhaveli: '26', damananddiu: '25', delhi: '07', goa: '30', gujarat: '24',
  haryana: '06', himachalpradesh: '02', jammukashmir: '01', jharkhand: '20', karnataka: '29', kerala: '32',
  ladakh: '38', lakshadweep: '31', madhyapradesh: '23', maharashtra: '27', manipur: '14', meghalaya: '17',
  mizoram: '16', nagaland: '13', orissa: '21', odisha: '21', puducherry: '34', punjab: '03',
  rajasthan: '08', sikkim: '11', tamilnadu: '33', telangana: '36', tripura: '16', uttarakhand: '05',
  uttarpradesh: '09', westbengal: '19', andamanandnicobar: '35',
};

function stateCodeOf(raw: string | null | undefined): string | undefined {
  const text = String(raw ?? '').trim();
  if (!text) return undefined;
  const prefixed = /^(\d{2})\s*[-_ ]/.exec(text);
  if (prefixed) return prefixed[1];
  if (/^\d{2}$/.test(text)) return text;
  const token = text.toLowerCase().replace(/[^a-z]/g, '');
  if (STATE_BY_NAME[token]) return STATE_BY_NAME[token];
  for (const [name, code] of Object.entries(STATE_BY_NAME)) {
    if (token.length > 3 && (name.startsWith(token) || token.startsWith(name))) return code;
  }
  return undefined;
}

const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z][Z][0-9A-Z]$/;
function gstinOf(raw: string | null | undefined): string | undefined {
  const value = String(raw ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return GSTIN_SHAPE.test(value) ? value : undefined;
}

function openingRaw(node: XmlNode): string {
  return (field(node, 'openingbalance') || attr(node, 'openingBalance') || '').trim();
}

/** Some exports write the opening as "Dr 1,234.00", which parseMoney cannot read. */
function openingAmount(node: XmlNode): number {
  return parseMoney(openingRaw(node).replace(/\b(dr|cr|debit|credit)\b/gi, ' ')) ?? 0;
}

/** Tally's own rule is "a negative opening is a debit, a positive one is a credit", but plenty
 *  of third-party writers print a plain amount and let the group carry the side. So: an
 *  explicit Dr/Cr in the cell wins, then the convention the file itself uses, then the group's
 *  normal side. Guessing wrong here throws the whole trial balance off by twice the amount. */
function openingIsCreditSide(raw: string, value: number, group: LedgerGroup, name: string, signed: boolean): boolean {
  const cell = raw.trim().toLowerCase();
  const credit = /(^|[^a-z])cr([^a-z]|$)|credit/.test(cell);
  const debit = /(^|[^a-z])dr([^a-z]|$)|debit/.test(cell);
  if (credit !== debit) return credit;
  if (signed && value !== 0) return value > 0;
  if (group === 'gst') return !/input|purchase/.test(name.toLowerCase());
  const nature = GROUP_NATURE[group];
  return nature !== 'assets' && nature !== 'expenses';
}

type TaxHead = 'cgst' | 'sgst' | 'igst' | 'cess';
const TAX_PATTERNS: { test: RegExp; head: TaxHead }[] = [
  { test: /cess/, head: 'cess' },
  { test: /igst|integrated/, head: 'igst' },
  { test: /cgst|central/, head: 'cgst' },
  { test: /sgst|utgst|state\s?(tax|gst)|supply/, head: 'sgst' },
];

/** Which GST head a Tally tax ledger feeds, or null when it is an ordinary account.
 *  Tally spells the heads with a prefix ("Output CGST", "Input IGST", "Cess"), so the
 *  word may sit anywhere in the name; only the rounding ledger is excluded outright. */
function taxHeadOf(name: string): TaxHead | null {
  const token = name.toLowerCase();
  if (/round(ing| off)/.test(token) || !/(gst|tax|cess)/.test(token)) return null;
  for (const entry of TAX_PATTERNS) if (entry.test.test(token)) return entry.head;
  return null;
}

/** Tally prints a stock opening as "10 Units @ ₹100.00 = ₹1,000.00". */
function parseTallyOpening(raw: string | null | undefined): { qty: number; value: number } {
  const text = String(raw ?? '').trim();
  if (!text) return { qty: 0, value: 0 };
  if (!/[@=]/.test(text)) return { qty: 0, value: Math.abs(parseMoney(text) ?? 0) };
  const qtyMatch = /(-?[\d.,]+)\s*(units?|kgs?|nos?|ltrs?|mtr?s?|pcs?|sets?|hrs?|days?|bags?|boxes?|pairs?)/i.exec(text);
  const qty = qtyMatch ? Math.abs(parseMoney(qtyMatch[1]) ?? 0) : 0;
  const segments = text.split('=');
  const value = parseMoney(segments.length > 1 ? segments[segments.length - 1] : text);
  const rate = /@\s*(-?[\d.,]+)/.exec(text);
  if (value == null && qty > 0 && rate) return { qty, value: qty * Math.abs(parseMoney(rate[1]) ?? 0) };
  return { qty, value: Math.abs(value ?? 0) };
}

function ledgerNameOf(node: XmlNode): string {
  return (
    field(node, 'ledgername') || field(node, 'ledger') || field(node, 'name') || attr(node, 'ledgerName', 'name')
  ).trim();
}

function itemNameOf(node: XmlNode): string {
  const rights = child(node, 'allitemrights');
  const itemNode = rights ? child(rights, 'stockitem') : child(node, 'stockitem');
  return (
    field(node, 'stockitemname') || field(node, 'itemname') || field(node, 'productname') ||
    attr(itemNode ?? node, 'name') || field(itemNode ?? node, 'name')
  ).trim();
}

/** Signed Tally amounts become a positive value plus which side it sits on. */
function entryAmount(node: XmlNode): { amount: number; isCredit: boolean } {
  const raw = field(node, 'amount') || attr(node, 'amount');
  const value = parseMoney(raw) ?? 0;
  const deemed = field(node, 'isdeemedpositive') || attr(node, 'isDeemedPositive');
  const isCredit = deemed ? isTruthy(deemed) : value < 0;
  return { amount: Math.abs(value), isCredit };
}

function firstNumber(...candidates: (string | number | null | undefined)[]): number | undefined {
  for (const candidate of candidates) {
    const value = parseRate(candidate);
    if (value != null) return value;
  }
  return undefined;
}

export function parseTallyXml(content: string): ImportDraft {
  const draft = emptyDraft('tally');
  const text = stripBom(content).trim();
  if (!text.startsWith('<')) {
    addIssue(draft, 'error', 'file', 'This is not an XML file. Tally exports start with <tallymessage> or <envelope>.');
    return draft;
  }
  const root = parseXml(text);

  const companies = collect(root, 'company');
  if (companies.length > 1) {
    addIssue(draft, 'warning', 'file', `The file carries ${companies.length} companies. Only the first becomes the new firm — export one company at a time from Tally.`);
  }
  for (const company of companies.length ? companies : [root]) {
    const name = (attr(company, 'name', 'primaryName') || field(company, 'name') || field(company, 'bookname') || field(company, 'legalname')).trim();
    if (name && !draft.company.name) draft.company.name = name;
    const gstDetails = child(company, 'gstregistrationdetails') ?? child(company, 'gstdetails') ?? company;
    const gstin = gstinOf(field(gstDetails, 'gstin') || field(company, 'gstin') || attr(company, 'gstin'));
    if (gstin) {
      draft.company.gstin = gstin;
      draft.company.stateCode = gstin.slice(0, 2);
    }
    const pan = (field(company, 'pannumber') || field(company, 'panno') || attr(company, 'panNumber')).toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) draft.company.pan = pan;
    const state = field(company, 'statename') || field(company, 'state') || attr(company, 'stateName') || field(gstDetails, 'statename');
    if (state && !draft.company.stateCode) draft.company.stateCode = stateCodeOf(state);
    const from = parseDateLoose(field(company, 'fromdate') || attr(company, 'fromDate'));
    const begin = parseDateLoose(field(company, 'booksbeginfrom') || attr(company, 'booksBeginFrom'));
    draft.company.booksBeginFrom = begin ?? from ?? undefined;
    const lines = collect(child(company, 'addresslist') ?? company, 'address')
      .map((node) => node.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (lines.length) draft.company.address = lines.join(', ');
    draft.company.email = field(child(company, 'contactinfo') ?? company, 'emailid') || field(company, 'email') || draft.company.email;
    draft.company.phone = field(child(company, 'contactinfo') ?? company, 'phone') || field(company, 'phone') || draft.company.phone;
    const fy = field(company, 'financialyear') || attr(company, 'financialYear');
    if (fy) draft.company.financialYear = fy;
  }

  // --- unit masters --------------------------------------------------------------------
  for (const node of collect(root, 'unit', ['voucher'])) {
    const name = (field(node, 'name') || attr(node, 'name') || field(node, 'symbol')).trim();
    if (!name || draft.units.some((unit) => unit.name.toLowerCase() === name.toLowerCase())) continue;
    draft.units.push({ name, uqc: normaliseUqc(name, field(node, 'uqc') || attr(node, 'uqc')) ?? undefined });
  }

  // --- ledger masters ------------------------------------------------------------------
  const ledgerNodes = [...collect(root, 'ledger', ['voucher', 'allledgerentries']), ...collect(root, 'ledgers', ['voucher', 'allledgerentries'])];
  /** Does this file sign its openings the way Tally does? Only then is the minus a debit. */
  const signedOpenings = ledgerNodes.some((node) => openingAmount(node) < 0);
  for (const node of ledgerNodes) {
    const name = ledgerNameOf(node);
    if (!name || draft.ledgers.some((ledger) => ledger.name.toLowerCase() === name.toLowerCase())) continue;
    const sourceGroup = (field(node, 'parent') || field(node, 'group') || attr(node, 'parent')).trim();
    const fallback: LedgerGroup = /debtor|receivable|customer/i.test(sourceGroup) ? 'debtor' : /creditor|payable|supplier/i.test(sourceGroup) ? 'creditor' : 'liability';
    const mapped = mapLedgerFromSource(sourceGroup, name, fallback);
    const gstDetails = child(node, 'gstdetails') ?? node;
    const gstin = gstinOf(field(gstDetails, 'gstin') || field(gstDetails, 'gstrgnno') || attr(node, 'gstin'));
    const state = field(gstDetails, 'state') || field(gstDetails, 'statename') || attr(gstDetails, 'stateName');
    const rawOpen = openingRaw(node);
    const open = openingAmount(node);
    const regType = (field(gstDetails, 'gstrgntype') || attr(gstDetails, 'gstRegType')).toLowerCase();
    draft.ledgers.push({
      name,
      alias: (field(node, 'alias') || attr(node, 'alias')).trim() || undefined,
      group: mapped.group,
      sourceGroup: sourceGroup || '(none)',
      openingBalance: Math.abs(open),
      openingIsCredit: openingIsCreditSide(rawOpen, open, mapped.group, name, signedOpenings),
      gstin,
      stateCode: stateCodeOf(state) ?? (gstin ? gstin.slice(0, 2) : undefined),
      registrationType: /composition/.test(regType) ? 'composition' : /unregistr|consumer/.test(regType) ? 'unregistered' : undefined,
    });
    if (!sourceGroup) addIssue(draft, 'warning', `ledger ${name}`, 'No parent group in the file — mapped from the ledger name to ' + mapped.group + '.');
    else if (!mapped.known) addIssue(draft, 'warning', `ledger ${name}`, `Group "${sourceGroup}" is not one Nexora knows — mapped to ${mapped.group}.`);
    draft.stats.rows += 1;
  }

  // --- stock item masters --------------------------------------------------------------
  const itemNodes = [...collect(root, 'stockitem', ['voucher', 'allinventoryentries', 'allitemrights']), ...collect(root, 'stockitems', ['voucher', 'allinventoryentries'])];
  for (const node of itemNodes) {
    const name = (field(node, 'name') || attr(node, 'name') || field(node, 'itemname') || field(node, 'stockitemname')).trim();
    if (!name || draft.items.some((item) => item.name.toLowerCase() === name.toLowerCase())) continue;
    const unit = (field(node, 'unit') || attr(node, 'unit') || field(child(node, 'unit') ?? node, 'name')).trim();
    const hsn = (field(node, 'gsthsncode') || field(node, 'hsncode') || attr(node, 'gstHsnCode') ||
      field(child(node, 'gstdetails') ?? node, 'hsndesc') || descendants(child(node, 'gstdetails') ?? node, 'hsn')[0]?.text || '')
      .replace(/[^0-9A-Za-z]/g, '');
    const gstDetails = child(node, 'gstdetails') ?? node;
    const rateNode = descendants(gstDetails, 'slabrate')[0] ?? descendants(gstDetails, 'ratevalue')[0] ?? descendants(gstDetails, 'rate')[0];
    const rawRate = field(node, 'gstrate') || attr(node, 'gstRate') || field(gstDetails, 'gstrate') ||
      (rateNode ? rateNode.text || attr(rateNode, 'value') : '');
    const opening = parseTallyOpening(field(node, 'openingbalance') || attr(node, 'openingBalance'));
    const prices = child(node, 'tallyinventoryprices') ?? node;
    let selling = 0;
    for (const rate of collect(prices, 'rate')) {
      if (/sell/i.test(field(rate, 'name') || attr(rate, 'name'))) {
        selling = Math.abs(parseMoney(field(rate, 'value') || attr(rate, 'value')) ?? 0);
        break;
      }
    }
    const taxabilityText = field(node, 'taxability') || attr(node, 'taxability') || field(gstDetails, 'taxability') || attr(gstDetails, 'taxability');
    draft.items.push({
      name,
      alias: (field(node, 'alias') || attr(node, 'alias')).trim() || undefined,
      unit: unit || undefined,
      hsn: hsn || undefined,
      gstRate: firstNumber(rawRate) ?? 0,
      cessRate: firstNumber(field(node, 'cessrate'), attr(node, 'cessRate'), field(gstDetails, 'cessrate')) ?? 0,
      taxability: mapTaxability(taxabilityText),
      openingQty: opening.qty,
      openingRate: opening.qty > 0 ? Math.round((opening.value / opening.qty) * 10000) / 10000 : selling || opening.value,
    });
    if (unit && !draft.units.some((entry) => entry.name.toLowerCase() === unit.toLowerCase())) {
      draft.units.push({ name: unit, uqc: normaliseUqc(unit) ?? unit.toUpperCase().slice(0, 6) });
    }
    draft.stats.rows += 1;
  }

  // --- vouchers ------------------------------------------------------------------------
  const seenKeys = new Set<string>();
  for (const node of collect(root, 'voucher')) {
    const typeRaw = attr(node, 'voucherType', 'vchtype', 'vouchertypename', 'name') || field(node, 'vouchertype') || field(node, 'vchtype');
    const dateRaw = attr(node, 'date', 'effectiveDate', 'voucherDate') || field(node, 'date') || field(node, 'effectivedate');
    const entries = entryNodes(node, 'allinventoryentries', 'inventoryentry');
    const ledgerEntries = entryNodes(node, 'allledgerentries', 'ledgerentry');
    if (!typeRaw && !dateRaw && !entries.length && !ledgerEntries.length) continue; // voucher-type master, not a transaction
    draft.stats.rows += 1;

    const number = (attr(node, 'documentnumber', 'vouchernumber', 'number') || field(node, 'documentnumber') || field(node, 'vouchernumber') || field(node, 'number')).trim();
    const guid = attr(node, 'guid');
    const where = `voucher ${number || (guid ? guid.slice(0, 8) : String(draft.vouchers.length + 1))}`;
    const type = mapVoucherType(typeRaw);
    if (!type) {
      draft.stats.skipped += 1;
      addIssue(draft, 'warning', where, `Voucher type "${typeRaw || 'blank'}" has no Nexora equivalent — not imported.`);
      continue;
    }
    const date = parseDateLoose(dateRaw);
    if (!date) {
      draft.stats.skipped += 1;
      addIssue(draft, 'error', where, `Date "${dateRaw || 'blank'}" is unreadable, so the voucher cannot be placed in a financial year.`);
      continue;
    }
    const party = (attr(node, 'partyname', 'partyledgername') || field(node, 'partyledgername') || field(node, 'partyname')).trim();
    const partyGstin = gstinOf(attr(node, 'partygstin') || field(node, 'partygstin'));
    if (!party) {
      draft.stats.skipped += 1;
      addIssue(draft, 'error', where, 'No party ledger on the voucher — Nexora needs someone who owes or is owed.');
      continue;
    }
    const dedupeKey = `${type}|${date}|${number.toUpperCase()}`;
    if (number && seenKeys.has(dedupeKey)) {
      draft.stats.skipped += 1;
      addIssue(draft, 'warning', where, `Duplicate ${type} number "${number}" on ${date} — only the first copy is imported.`);
      continue;
    }
    seenKeys.add(dedupeKey);

    const lines: ImportLine[] = [];
    const tax: Record<TaxHead, number> = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
    let taxableFromEntries = 0;
    let ledgerTotal = 0;
    for (const entry of entries) {
      const { amount, isCredit } = entryAmount(entry);
      const itemName = itemNameOf(entry);
      if (!itemName) {
        if (amount) lines.push({ ledger: ledgerNameOf(entry) || undefined, taxable: amount, isCredit });
        continue;
      }
      const rights = child(entry, 'allitemrights');
      const qty = parseMoney(field(entry, 'quantity') || field(rights ?? entry, 'quantity'));
      const rate = parseMoney(field(entry, 'rate') || field(rights ?? entry, 'rate'));
      const value = amount || (qty != null && rate != null ? Math.abs(qty * rate) : 0);
      if (!value) continue;
      taxableFromEntries += value;
      lines.push({ item: itemName, quantity: qty != null ? Math.abs(qty) : undefined, rate: rate != null ? Math.abs(rate) : undefined, taxable: value, isCredit });
    }
    for (const entry of ledgerEntries) {
      const name = ledgerNameOf(entry);
      const { amount, isCredit } = entryAmount(entry);
      if (!name || !amount) continue;
      const head = taxHeadOf(name);
      if (head) tax[head] += amount;
      // When the voucher carries inventory, the party leg is already represented by those
      // lines and printing it again would double the taxable value. Money vouchers
      // (receipt / payment / contra / journal) have no inventory, so every ledger entry —
      // including the party — is a real line of the entry.
      else if (!entries.length || name.toLowerCase() !== party.toLowerCase()) {
        ledgerTotal += amount;
        lines.push({ ledger: name, taxable: amount, isCredit });
      }
    }
    if (!lines.length) {
      draft.stats.skipped += 1;
      addIssue(draft, 'warning', where, 'Voucher has no usable inventory or ledger entries.');
      continue;
    }
    if (taxableFromEntries > 0 && tax.cgst + tax.sgst + tax.igst + tax.cess > 0) {
      // Tally prints tax once per voucher, not per line. Spread it pro rata so the preview
      // can show a rate; the service recomputes the real figures through the GST engine.
      const base = taxableFromEntries;
      const rate = Math.round(((tax.cgst + tax.sgst + tax.igst) / base) * 1000) / 10;
      for (const line of lines) {
        if (!line.item) continue;
        if (rate > 0) line.gstRate = rate;
        if (tax.cess > 0) line.cessRate = Math.round((tax.cess / base) * 1000) / 10;
      }
    }
    const moneyType = type === 'receipt' || type === 'payment' || type === 'contra';
    draft.vouchers.push({
      type,
      number: number || undefined,
      date,
      party,
      partyGstin,
      cashBank: moneyType ? lines.find((line) => line.ledger)?.ledger : undefined,
      placeOfSupplyCode: stateCodeOf(attr(node, 'placeofsupply', 'pos') || field(node, 'placeofsupply') || field(node, 'partystate') || field(child(node, 'gstdetails') ?? node, 'placeofsupply')) ?? (partyGstin ? undefined : draft.company.stateCode),
      refNumber: (attr(node, 'referencenumber', 'referencename', 'chequeno') || field(node, 'referencenumber') || field(node, 'referencename')).trim() || undefined,
      narration: (attr(node, 'narration') || field(node, 'narration')).trim() || undefined,
      lines,
      sourceTax: tax,
      sourceTotal: ledgerTotal || undefined,
      where,
    });
  }

  draft.vouchers.sort((a, b) => (a.date === b.date ? String(a.number).localeCompare(String(b.number)) : a.date < b.date ? -1 : 1));

  if (!draft.company.name) draft.company.name = 'Imported Tally company';
  if (!draft.company.booksBeginFrom) draft.company.booksBeginFrom = draft.vouchers[0]?.date;
  if (!draft.company.financialYear && draft.company.booksBeginFrom) draft.company.financialYear = financialYearLabel(draft.company.booksBeginFrom);
  if (!draft.vouchers.length && !draft.ledgers.length && !draft.items.length) {
    addIssue(draft, 'error', 'file', 'The XML has no masters or vouchers Nexora can read. Export "Masters and Transactions" from Tally, or a Vouchers report with all fields.');
  } else if (!draft.vouchers.length) {
    addIssue(draft, 'warning', 'file', 'Masters were read but no vouchers — check the period selected in the Tally export.');
  }
  if (!draft.ledgers.length && draft.vouchers.length) {
    addIssue(draft, 'warning', 'file', 'No ledger masters were read — every party and account name in the vouchers becomes a new ledger with a zero opening.');
  }
  return draft;
}
