import { describe, expect, it } from 'vitest';
import { parseBusyDat } from '../importBusy';
import { parseTallyXml } from '../importTally';
import { detectImportSource, mapLedgerGroup, mapTaxability, mapVoucherType, normaliseUqc, parseDateLoose, parseMoney } from '../importModel';
import { attr, field, parseXml } from '../xml';

// A BUSY export as it actually arrives: pipe-delimited, sections in BUSY's own order,
// dates DD-MM-YYYY, an item table that references the document number, and a receipt that
// prints only its amount. This is the shape a CA gets from "Utilities → Data Management →
// Export → Voucher register" and then re-saves through Excel.
const BUSY_FILE = `
[COMPANY]
Company Name|GSTIN|State Code|Financial Year
Sharma Electronics Pvt Ltd|27AABCS1234F1Z5|27|2026-27

[LEDGERS]
Name|Under Group|Opening|Nature
Cash|Cash-in-hand|45,000.00|Dr
HDFC Bank A/c|Bank Accounts|1,20,000.00|Dr
Raj Traders|Sundry Debtors|60,000.00|Dr
Modern Supplies|Sundry Creditors|40,000.00|Cr
Capital A/c|Capital Account|1,85,000.00|Cr
Furniture Shop|Some Unknown Group|15,000|Dr

[ITEMS]
Item Name|HSN|Unit|GST Rate|Opening Qty|Opening Value
LED Bulb 9W|94054090|Nos|18|40|40000
Cement Bag 50Kg|25211000|Kg|12.5|0|0

[VOUCHERS]
Vch Type|Vch Date|Vch No|Party|Party GSTIN|Place of Supply|Taxable|CGST|SGST|IGST|Amount
Sales|01-04-2026|1|Raj Traders|27AAACR5555A1ZQ|27-Maharashtra|40000|3600|3600|0|47200
Sales|12-04-2026|2|Raj Traders||27|10000||||11800
Purchase|20-05-2026|7|Modern Supplies|24AAAAA1111A1Z5|24-Gujarat|100000|0|0|18000|118000
Receipt|05-04-2026|9|Raj Traders|||||||47200
Delivery Note|06-04-2026|3|Raj Traders||||||||0
Sales|31-Flurb-2026|4|Raj Traders|||500||||590

[VOUCHERITEMS]
Vch No|Item|Qty|Rate|Amount
1|LED Bulb 9W|40|1000|40000
`;

const TALLY_PRIME_FILE = `<?xml version="1.0" encoding="utf-8"?>
<tallymessage version="3.0" xmlns:tally="http://www.tallysolution.com">
  <company name="Patna Wholesale" booksBeginFrom="20260401">
    <master isall="true">
      <unit guid="u1"><name>Numbers</name><symbol>Nos</symbol></unit>
      <ledger guid="l1"><name>Raj Traders</name><parent>Sundry Debtors</parent><openingBalance>18000</openingBalance>
        <gstin>10AAACR1234A1ZP</gstin><state>Bihar</state></ledger>
      <ledger guid="l2"><name>Site Rent</name><parent>Indirect Expenses</parent><openingBalance>0</openingBalance></ledger>
      <stockitem guid="i1"><name>LED Bulb 9W</name><unit>Nos</unit><gstHsnCode>94054090</gstHsnCode>
        <openingBalance>10 Units @ ₹100.00 = ₹1,000.00</openingBalance>
        <gstrate>18.00</gstrate></stockitem>
    </master>
    <vouchers isall="true">
      <voucher guid="v1" yearno="1" date="20260401" voucherType="Sales" partyName="Raj Traders"
               documentNumber="INV-01" placeOfSupply="10-Bihar" narration="First bill">
        <allinventoryentries>
          <inventoryentry ledgerName="Sales" amount="10000.00" isDeemedPositive="false">
            <allitemrights><stockitem name="LED Bulb 9W"/><rate value="1000"/><quantity value="10"/></allitemrights>
          </inventoryentry>
        </allinventoryentries>
        <allledgerentries>
          <ledgerentry ledgerName="Output CGST" amount="-900.00" isDeemedPositive="true"/>
          <ledgerentry ledgerName="Output SGST" amount="-900.00" isDeemedPositive="true"/>
          <ledgerentry ledgerName="Raj Traders" amount="-11800.00" isDeemedPositive="true"/>
        </allledgerentries>
      </voucher>
      <voucher guid="v2" date="20260405" voucherType="Receipt" partyName="Raj Traders" documentNumber="RCP-1">
        <allledgerentries>
          <ledgerentry ledgerName="Cash" amount="11800" isDeemedPositive="false"/>
          <ledgerentry ledgerName="Raj Traders" amount="-11800" isDeemedPositive="true"/>
        </allledgerentries>
      </voucher>
    </vouchers>
  </company>
</tallymessage>`;

// The older "all fields" dialect Tally still writes for its own import format.
const TALLY_IMPORT_FILE = `<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <DATA><IMPORTDATA>
    <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC>
    <REQUESTDATA><TALLYMESSAGE xmlns:UDF="http://www.tallysolution.com">
      <VOUCHER VCHTYPE="Sales" ACTION="Create">
        <DATE>20260412</DATE><EFFECTIVEDATE>20260412</EFFECTIVEDATE>
        <VOUCHERNUMBER>2</VOUCHERNUMBER>
        <PARTYLEDGERNAME>Raj Traders</PARTYLEDGERNAME>
        <PLACEOFSUPPLY>Maharashtra</PLACEOFSUPPLY>
        <NARRATION><![CDATA[Counter sale & cash]]></NARRATION>
        <ALLINVENTORYENTRIES.LIST>
          <STOCKITEMNAME>LED Bulb 9W</STOCKITEMNAME>
          <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
          <RATE>500</RATE><QUANTITY>20</QUANTITY><AMOUNT>10000</AMOUNT>
        </ALLINVENTORYENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST>
          <LEDGERNAME>Output CGST</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>900</AMOUNT>
        </ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST>
          <LEDGERNAME>Output SGST</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>900</AMOUNT>
        </ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST>
          <LEDGERNAME>Raj Traders</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>11800</AMOUNT>
        </ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE></REQUESTDATA>
  </IMPORTDATA></DATA>
</ENVELOPE>`;

describe('shared import coercion', () => {
  it('reads money the way legacy software prints it', () => {
    expect(parseMoney('₹47,790.00')).toBe(47790);
    expect(parseMoney('(1,200)')).toBe(-1200);
    expect(parseMoney('4.500,00')).toBe(4500);
    expect(parseMoney('1,200.00 Cr')).toBe(-1200);
    expect(parseMoney('-12000')).toBe(-12000);
    expect(parseMoney('₹-1,20,000.00')).toBe(-120000);
    expect(parseMoney('1200-')).toBe(-1200);
    expect(parseMoney('—')).toBeNull();
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
  });

  it('reads dates in every shape the exports use', () => {
    expect(parseDateLoose('01-04-2026')).toBe('2026-04-01');
    expect(parseDateLoose('1-Apr-2026')).toBe('2026-04-01');
    expect(parseDateLoose('20260401')).toBe('2026-04-01');
    expect(parseDateLoose('20260401T093000')).toBe('2026-04-01');
    expect(parseDateLoose('2026-04-01')).toBe('2026-04-01');
    expect(parseDateLoose('31-Flurb-2026')).toBeNull();
    expect(parseDateLoose('31-02-2026')).toBeNull();
  });

  it('maps the two products\' group names onto the thirteen Nexora groups', () => {
    expect(mapLedgerGroup('Sundry Creditors').group).toBe('creditor');
    expect(mapLedgerGroup('Duties & Taxes').group).toBe('gst');
    expect(mapLedgerGroup('Cash-in-hand').group).toBe('cash');
    expect(mapLedgerGroup('Loans & Advances').group).toBe('asset');
    expect(mapLedgerGroup("Partners' Fund").group).toBe('capital');
    expect(mapLedgerGroup('Bridgeloan').group).toBe('liability');
    expect(mapLedgerGroup('Employee Welfare Board').known).toBe(false); // falls back to the caller's guess
    expect(mapLedgerGroup('Employee Welfare Board', 'liability').group).toBe('liability');
    expect(mapLedgerGroup('Total Trade Receivables', 'debtor').known).toBe(true);
  });

  it('maps voucher types, taxability and UQC codes', () => {
    expect(mapVoucherType('Sales Invoice')).toBe('sales');
    expect(mapVoucherType('CRN')).toBe('credit_note');
    expect(mapVoucherType('Sales Return')).toBe('credit_note');
    expect(mapVoucherType('Delivery Challan')).toBe('delivery_challan');
    expect(mapVoucherType('Manufacture')).toBeNull();
    expect(mapTaxability('Nil Rated')).toBe('NIL');
    expect(mapTaxability('NON_GST')).toBe('NON_GST');
    expect(mapTaxability('Zero Rated')).toBe('ZERO_RATED');
    expect(mapTaxability('Taxable')).toBe('RATE');
    expect(normaliseUqc('Number', null)).toBe('NOS');
    expect(normaliseUqc('kilogram', null)).toBe('KGS');
    expect(normaliseUqc('weird', 'BAG')).toBe('BAG');
  });

  it('sniffs the format from the first byte', () => {
    expect(detectImportSource(TALLY_PRIME_FILE)).toBe('tally');
    expect(detectImportSource(BUSY_FILE)).toBe('busy');
  });
});

describe('xml reader', () => {
  it('handles attributes, self-closing tags, entities and the .LIST suffix', () => {
    const root = parseXml(`<root a="1 &amp; 2"><ITEM.LIST><n>x</n></ITEM.LIST><empty/><t><![CDATA[a > b]]></t></root>`);
    const rootNode = root.children[0];
    expect(rootNode.name).toBe('root');
    expect(attr(rootNode, 'a')).toBe('1 & 2');
    expect(childNames(rootNode)).toEqual(['item', 'empty', 't']);
    expect(field(rootNode, 't')).toBe('a > b');
  });
});

function childNames(node: { children: { name: string }[] }): string[] {
  return node.children.map((entry) => entry.name);
}

describe('BUSY .DAT importer', () => {
  const draft = parseBusyDat(BUSY_FILE);

  it('reads the company header', () => {
    expect(draft.source).toBe('busy');
    expect(draft.company.name).toBe('Sharma Electronics Pvt Ltd');
    expect(draft.company.gstin).toBe('27AABCS1234F1Z5');
    expect(draft.company.stateCode).toBe('27');
    expect(draft.company.financialYear).toBe('2026-27');
  });

  it('reads the company header whatever column order BUSY printed it in', () => {
    const shaped = parseBusyDat(`
[COMPANY]
Company Name|GSTIN|PAN|State Code|Financial Year|Books Begin From|Address|Email
Vertex Traders|27AABCV9999K1ZP|AABCV9999K|27|2026-27|01-04-2026|12 MG Road, Nagpur|books@vertex.test
`);
    expect(shaped.company).toMatchObject({
      name: 'Vertex Traders',
      gstin: '27AABCV9999K1ZP',
      pan: 'AABCV9999K',
      stateCode: '27',
      financialYear: '2026-27',
      booksBeginFrom: '2026-04-01',
      address: '12 MG Road, Nagpur',
      email: 'books@vertex.test',
    });
  });

  it('reads ledger masters with groups and Dr/Cr openings', () => {
    const byName = new Map(draft.ledgers.map((row) => [row.name, row]));
    expect(byName.get('Raj Traders')).toMatchObject({ group: 'debtor', openingBalance: 60000, openingIsCredit: false });
    expect(byName.get('Modern Supplies')).toMatchObject({ group: 'creditor', openingBalance: 40000, openingIsCredit: true });
    expect(byName.get('HDFC Bank A/c')).toMatchObject({ group: 'bank', openingBalance: 120000 });
    const odd = byName.get('Furniture Shop')!;
    expect(odd.group).toBe('asset'); // keyword "furniture"
    expect(draft.issues.some((issue) => issue.message.includes('Some Unknown Group'))).toBe(true);
  });

  it('reads item masters with HSN, rate and derived opening rate', () => {
    const bulb = draft.items.find((item) => item.name === 'LED Bulb 9W')!;
    expect(bulb).toMatchObject({ hsn: '94054090', unit: 'Nos', gstRate: 18, openingQty: 40, openingRate: 1000 });
    const cement = draft.items.find((item) => item.name === 'Cement Bag 50Kg')!;
    expect(cement.gstRate).toBe(12.5);
    expect(draft.units.map((unit) => unit.name)).toEqual(expect.arrayContaining(['Nos', 'Kg']));
  });

  it('attaches voucher items to their document and keeps the file\'s own tax', () => {
    const first = draft.vouchers.find((voucher) => voucher.number === '1')!;
    expect(first.type).toBe('sales');
    expect(first.date).toBe('2026-04-01');
    expect(first.party).toBe('Raj Traders');
    expect(first.partyGstin).toBe('27AAACR5555A1ZQ');
    expect(first.placeOfSupplyCode).toBe('27');
    expect(first.lines).toEqual([{ item: 'LED Bulb 9W', quantity: 40, rate: 1000, taxable: 40000, cessRate: undefined }]);
    expect(first.sourceTax).toEqual({ cgst: 3600, sgst: 3600, igst: 0, cess: 0 });
    expect(first.sourceTotal).toBe(47200);
  });

  it('synthesises a single line when only a taxable value was exported', () => {
    const second = draft.vouchers.find((voucher) => voucher.number === '2')!;
    expect(second.lines).toEqual([{ ledger: 'Sales', taxable: 10000, gstRate: undefined }]);
  });

  it('keeps an inter-state purchase at the IGST head it printed', () => {
    const purchase = draft.vouchers.find((voucher) => voucher.number === '7')!;
    expect(purchase.type).toBe('purchase');
    expect(purchase.placeOfSupplyCode).toBe('24');
    expect(purchase.sourceTax?.igst).toBe(18000);
    expect(purchase.lines).toEqual([{ ledger: 'Purchases', taxable: 100000, gstRate: undefined }]);
  });

  it('carries a money voucher as one amount for the service to complete', () => {
    const receipt = draft.vouchers.find((voucher) => voucher.number === '9')!;
    expect(receipt.type).toBe('receipt');
    expect(receipt.lines).toEqual([{ taxable: 47200 }]);
  });

  it('reads a journal printed as ledger legs with their sides', () => {
    const journalDraft = parseBusyDat(`
[COMPANY]
Company Name|GSTIN|State Code
Vertex Traders|27AABCV9999K1ZP|27

[VOUCHERS]
Vch Type|Vch Date|Vch No|Party|Amount
Journal|15-04-2026|21|Raj Traders|

[VOUCHERITEMS]
Vch No|Item|Dr Amount|Cr Amount
21|Rent Paid|1200|
21|Raj Traders||1200
`);
    const journal = journalDraft.vouchers.find((voucher) => voucher.number === '21')!;
    expect(journal.type).toBe('journal');
    // The register's "item" column carries account names on a journal — the type decides.
    expect(journal.lines).toEqual([
      { ledger: 'Rent Paid', taxable: 1200 },
      { ledger: 'Raj Traders', taxable: 1200, isCredit: true },
    ]);
  });

  it('reads a journal leg printed as a signed amount as the credit it means', () => {
    const signed = parseBusyDat(`
[COMPANY]
Company Name|GSTIN|State Code
Vertex Traders|27AABCV9999K1ZP|27

[VOUCHERS]
Vch Type|Vch Date|Vch No|Party
Journal|15-04-2026|22|Rent Paid

[VOUCHERITEMS]
Vch No|Item|Qty|Rate|Amount
22|Rent Paid|||12000
22|Rent Payable A/c|||-12000
`);
    expect(signed.vouchers[0].lines).toEqual([
      { ledger: 'Rent Paid', taxable: 12000 },
      { ledger: 'Rent Payable A/c', taxable: 12000, isCredit: true },
    ]);
  });

  it('does not count the same tax twice when the header and the items both print it', () => {
    const bothDraft = parseBusyDat(`
[COMPANY]
Company Name|GSTIN|State Code
Vertex Traders|27AABCV9999K1ZP|27

[VOUCHERS]
Vch Type|Vch Date|Vch No|Party|Taxable|CGST|SGST|IGST|Amount
Sales|01-04-2026|31|Raj Traders|40000|3600|3600|0|47200

[VOUCHERITEMS]
Vch No|Item|Qty|Rate|Amount|CGST|SGST
31|LED Bulb 9W|40|1000|40000|3600|3600
`);
    const both = bothDraft.vouchers.find((voucher) => voucher.number === '31')!;
    expect(both.sourceTax).toEqual({ cgst: 3600, sgst: 3600, igst: 0, cess: 0 });
    expect(both.lines[0].gstRate).toBe(18);
    expect(bothDraft.issues.some((issue) => issue.message.includes('variance report'))).toBe(false);
  });

  it('takes the voucher total when item rows repeat it once per line', () => {
    const flatDraft = parseBusyDat(`
[COMPANY]
Company Name|GSTIN|State Code
Vertex Traders|27AABCV9999K1ZP|27

[VOUCHERS]
Vch Type|Vch Date|Vch No|Party|Taxable|CGST|SGST|IGST|Amount
Sales|01-04-2026|32|Raj Traders|40000|3600|3600|0|47200

[VOUCHERITEMS]
Vch No|Item|Qty|Rate|Amount|CGST|SGST
32|LED Bulb 9W|20|1000|20000|3600|3600
32|Cement Bag 50Kg|8|2500|20000|3600|3600
`);
    const flat = flatDraft.vouchers.find((voucher) => voucher.number === '32')!;
    expect(flat.sourceTax).toEqual({ cgst: 3600, sgst: 3600, igst: 0, cess: 0 });
    expect(flatDraft.issues.some((issue) => issue.message.includes('variance report'))).toBe(true);
  });

  it('reports what it refused instead of dropping it silently', () => {
    expect(draft.vouchers.some((voucher) => voucher.number === '3')).toBe(false); // delivery note has no Nexora posting type in R1? it maps
    const messages = draft.issues.map((issue) => issue.message).join(' | ');
    expect(messages).toContain('31-Flurb-2026');
    expect(draft.vouchers.some((voucher) => voucher.number === '4')).toBe(false);
  });

  it('sorts imported vouchers by date so the series numbering follows the ledger', () => {
    const dates = draft.vouchers.map((voucher) => voucher.date);
    expect([...dates].sort()).toEqual(dates);
  });
});

describe('Tally XML importer', () => {
  const draft = parseTallyXml(TALLY_PRIME_FILE);

  it('reads company, masters and units', () => {
    expect(draft.source).toBe('tally');
    expect(draft.company.name).toBe('Patna Wholesale');
    expect(draft.company.booksBeginFrom).toBe('2026-04-01');
    const raj = draft.ledgers.find((ledger) => ledger.name === 'Raj Traders')!;
    expect(raj).toMatchObject({ group: 'debtor', openingBalance: 18000, openingIsCredit: false, gstin: '10AAACR1234A1ZP', stateCode: '10' });
    expect(draft.ledgers.find((ledger) => ledger.name === 'Site Rent')!.group).toBe('expense');
    const bulb = draft.items.find((item) => item.name === 'LED Bulb 9W')!;
    expect(bulb).toMatchObject({ hsn: '94054090', unit: 'Nos', gstRate: 18, openingQty: 10, openingRate: 100 });
    expect(draft.units.some((unit) => unit.name === 'Numbers')).toBe(true);
  });

  it('reads a tax invoice: item lines, party, place of supply and the voucher\'s own tax', () => {
    const invoice = draft.vouchers.find((voucher) => voucher.number === 'INV-01')!;
    expect(invoice.type).toBe('sales');
    expect(invoice.date).toBe('2026-04-01');
    expect(invoice.party).toBe('Raj Traders');
    expect(invoice.placeOfSupplyCode).toBe('10');
    expect(invoice.narration).toBe('First bill');
    expect(invoice.lines[0]).toMatchObject({ item: 'LED Bulb 9W', quantity: 10, rate: 1000, taxable: 10000 });
    expect(invoice.lines[0].gstRate).toBe(18); // spread from the 1,800 of tax printed once on the voucher
    expect(invoice.sourceTax).toEqual({ cgst: 900, sgst: 900, igst: 0, cess: 0 });
    expect(invoice.lines.some((line) => line.ledger === 'Raj Traders')).toBe(false);
  });

  it('reads a receipt with both legs and their sides', () => {
    const receipt = draft.vouchers.find((voucher) => voucher.number === 'RCP-1')!;
    expect(receipt.type).toBe('receipt');
    expect(receipt.lines).toEqual([
      { ledger: 'Cash', taxable: 11800, isCredit: false },
      { ledger: 'Raj Traders', taxable: 11800, isCredit: true },
    ]);
    expect(receipt.cashBank).toBe('Cash');
  });

  it('reads the uppercase import dialect with .LIST collections', () => {
    const tally = parseTallyXml(TALLY_IMPORT_FILE);
    const invoice = tally.vouchers[0];
    expect(invoice.type).toBe('sales');
    expect(invoice.date).toBe('2026-04-12');
    expect(invoice.number).toBe('2');
    expect(invoice.placeOfSupplyCode).toBe('27'); // "Maharashtra" by name
    expect(invoice.narration).toBe('Counter sale & cash');
    expect(invoice.lines[0]).toMatchObject({ item: 'LED Bulb 9W', quantity: 20, rate: 500, taxable: 10000 });
    expect(invoice.sourceTax).toEqual({ cgst: 900, sgst: 900, igst: 0, cess: 0 });
    expect(tally.company.name).toBe('Imported Tally company');
  });

  it('refuses a non-XML body with a clear message', () => {
    const nope = parseTallyXml('Name,Amount\nSales,100');
    expect(nope.vouchers).toEqual([]);
    expect(nope.issues[0].severity).toBe('error');
  });
});
