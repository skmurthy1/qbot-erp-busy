// Intake reading: the file type is decided by its own bytes, and the proposal fills
// only what the text proves. These tests pin the behaviour the review screen relies on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { buildProposal } from '../intake/parse.mjs';
import { readIntakeBytes, safeFileName, sniffFile } from '../intake/store.mjs';
import { extractText } from '../intake/extract.mjs';

const INVOICE = `NEXORA SOFTWARES
GSTIN: 29AABCU9603R1ZM
TAX INVOICE

Invoice No: SAL/2026-27/0007
Invoice Date: 09-12-2026

Bill To
Zuvve Media Pvt Ltd
GSTIN: 29AACCZ1234F1Z5

Description        HSN     Qty    Rate     Amount
LED Bulb 9W        8539    10     120.00   1200.00   18%

Taxable Value      1200.00
CGST 9%            108.00
SGST 9%            108.00
Grand Total        1416.00
`;

const accounts = [
  { name: 'Zuvve Media Pvt Ltd', group: 'debtor' },
  { name: 'Sales', group: 'income' },
];

test('sniffs file types from their own bytes', () => {
  assert.equal(sniffFile(Buffer.from('%PDF-1.7 x'), 'a.pdf').kind, 'pdf');
  assert.equal(sniffFile(Buffer.from([0xff, 0xd8, 0xff, 0x00]), 'a.jpg').kind, 'image');
  assert.equal(sniffFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'a.png').ext, 'png');
  assert.equal(sniffFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), 'a.docx').kind, 'docx');
  assert.throws(() => sniffFile(Buffer.from('<html>'), 'a.html', 'text/html'));
  assert.throws(() => sniffFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), 'a.xlsx'));
});

test('sanitises stored names without losing the stem', () => {
  assert.equal(safeFileName('../..\\bill:1?.pdf', 'pdf'), 'bill-1-.pdf');
  assert.equal(safeFileName('   ', 'png'), 'document.png');
});

test('reads stored bytes from the live intake directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexora-intake-store-'));
  try {
    mkdirSync(join(dir, 'cl-test'), { recursive: true });
    writeFileSync(join(dir, 'cl-test', 'f1.txt'), 'live bytes');
    // Rows copied from the retired host still carry that host's absolute path.
    assert.equal(
      readIntakeBytes({ client_id: 'cl-test', path: '/root/nexora-busy/data/intake/cl-test/f1.txt' }, dir).toString(),
      'live bytes',
    );
    // A file absent under both the live directory and its recorded path stays a 404.
    assert.throws(
      () => readIntakeBytes({ client_id: 'cl-test', path: '/root/nexora-busy/data/intake/cl-test/f2.txt' }, dir),
      (error) => error.code === 'file_missing',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reads a GST invoice into a high-confidence sales proposal', () => {
  const proposal = buildProposal({
    text: INVOICE,
    fileName: 'invoice.pdf',
    typeHint: 'sales',
    accounts,
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'NEXORA SOFTWARES',
  });
  assert.equal(proposal.attachmentOnly, false);
  assert.equal(proposal.confidence, 'high');
  assert.equal(proposal.voucherType, 'sales');
  assert.equal(proposal.date, '2026-12-09');
  assert.equal(proposal.invoiceNumber, 'SAL/2026-27/0007');
  assert.equal(proposal.partyName, 'Zuvve Media Pvt Ltd');
  assert.equal(proposal.partyGstin, '29AACCZ1234F1Z5');
  assert.equal(proposal.amount, 1416);
  assert.equal(proposal.taxable, 1200);
  assert.deepEqual(proposal.tax, { cgst: 108, sgst: 108, igst: null });
  assert.equal(proposal.lines.length, 1);
  assert.equal(proposal.lines[0].hsn, '8539');
  assert.equal(proposal.lines[0].qty, 10);
  assert.equal(proposal.lines[0].rate, 120);
  assert.equal(proposal.lines[0].amount, 1200);
  assert.equal(proposal.lines[0].gstRate, 18);
});

test("reads the supplier's e-way bill number and leaves it blank when absent", () => {
  const supplierBill = `FIXNOW IT SERVICES INDIA PVT LTD
GSTIN: 29AAECF7311E1ZT
TAX INVOICE
Invoice No: PUR/2026-27/0002
Dated 09/12/2026
e-Way Bill No.: 123456789012
Taxable Value      100000.00
CGST 9%             9000.00
SGST 9%             9000.00
Grand Total        118000.00
`;
  const purchase = buildProposal({
    text: supplierBill,
    fileName: 'fixnow-sales-bill.pdf',
    typeHint: 'purchase',
    accounts: [{ name: 'FIXNOW IT SERVICES INDIA PVT LTD', group: 'creditor' }],
    ownGstin: '29AOYPM2785A2ZD',
    ownName: 'NEXORA SOFTWARES',
  });
  assert.equal(purchase.voucherType, 'purchase');
  assert.equal(purchase.ewayBillNo, '123456789012');

  const plain = buildProposal({
    text: INVOICE,
    fileName: 'invoice.pdf',
    typeHint: 'sales',
    accounts,
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'NEXORA SOFTWARES',
  });
  assert.equal(plain.ewayBillNo, null);
});

const DEALER_BILL = `
TAX INVOICE
FIXNOW IT SERVICES INDIA PVT LTD
GSTIN : 29AAECF7311E1ZT
Party Details :
NEXORA SOFTWARES
Invoice No.       :  2
Dated          :  10-06-2026
Place of Supply   :  Karnataka (29)

  1. DELL LAPTOPS                            8471        1.00 NO'S     1,00,000.00     1,00,000.00

Dell Latitude 5440
I5 8gb 51gb Ssd
Windows 11
ms office

                                                                                     1,00,000.00
                            Add   :  CGST                           @      9.00 %          9,000.00
                            Add   :  SGST                           @      9.00 %          9,000.00
Tax Rate
Taxable Amt.
CGST Amt.
18%           1,00,000.00    9,000.00    9,000.00    18,000.00
Rupees One Lakh Eighteen Thousand Only
Bank Details : FIXNOW IT SERVICES INDIA PVT LTD
`;

test('keeps the sub-lines printed under an item row as its description', () => {
  const proposal = buildProposal({
    text: DEALER_BILL,
    fileName: 'fixnow to nexora sales bill.pdf',
    typeHint: 'purchase',
    ownGstin: '29AOYPM2785A2ZD',
    ownName: 'NEXORA SOFTWARES',
  });

  assert.equal(proposal.lines.length, 1);
  assert.equal(proposal.lines[0].description, 'DELL LAPTOPS');
  assert.deepEqual(proposal.lines[0].details, [
    'Dell Latitude 5440',
    'I5 8gb 51gb Ssd',
    'Windows 11',
    'ms office',
  ]);
  assert.equal(proposal.lines[0].hsn, '8471');
  assert.equal(proposal.lines[0].amount, 100000);
});

test('picks the party GSTIN printed beside the name, not the seller first', () => {
  const proposal = buildProposal({
    text: 'SHAKTI ENTERPRISES\nGSTIN: 27AAACS1111A1Z1\nTAX INVOICE\nBill To\nAcme Traders\nGSTIN: 29AACCZ1234F1Z5\nTotal 1180.00',
    fileName: 'bill.txt',
    typeHint: 'sales',
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'Nexora Softwares',
  });
  assert.equal(proposal.partyName, 'Acme Traders');
  assert.equal(proposal.partyGstin, '29AACCZ1234F1Z5');
});

test('a purchase bill on a sales screen is read as a purchase', () => {
  const proposal = buildProposal({
    text: 'PURCHASE BILL\nBill No: PB/17\nDated 01/04/2026\nSupplier\nAcme Traders\nTotal 590.00',
    fileName: 'purchase.pdf',
    typeHint: 'sales',
    accounts: [{ name: 'Acme Traders', group: 'creditor' }],
  });
  assert.equal(proposal.voucherType, 'purchase');
  assert.equal(proposal.partyName, 'Acme Traders');
  assert.equal(proposal.amount, 590);
});

test('reads the party under a BILLED TO label', () => {
  const proposal = buildProposal({
    text: 'NEXORA SOFTWARES\nGSTIN: 29AABCU9603R1ZM\nTAX INVOICE\nBILLED TO\nDeccan Retail Ventures\nGSTIN: 29AABCD1234E1Z5\nInvoice No: SAL/2026-27/0001\n10 Dec 2026\nGrand Total 53100.00',
    fileName: 'scan.pdf',
    typeHint: 'sales',
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'NEXORA SOFTWARES',
  });
  assert.equal(proposal.partyName, 'Deccan Retail Ventures');
  assert.equal(proposal.partyGstin, '29AABCD1234E1Z5');
});

test('finds a worded date that stands on its own line', () => {
  const proposal = buildProposal({
    text: 'TAX INVOICE\nInvoice No: OCR/1\n10 Dec 2026\nGrand Total 118.00',
    fileName: 'scan.pdf',
    typeHint: 'sales',
  });
  assert.equal(proposal.date, '2026-12-10');
});

test('prefers the printed day-month date over a browser timestamp line', () => {
  const proposal = buildProposal({
    text: '12/10/26, 11:55 PM SAL/2026-27/0001\nTAX INVOICE\nNEXORA SOFTWARES 10 Dec 2026\nTotal 53100.00',
    fileName: 'scan.pdf',
    typeHint: 'sales',
  });
  assert.equal(proposal.date, '2026-12-10');
});

test('a scanned-invoice layout keeps the real party and refuses junk rows', () => {
  const scan = `12/10/26, 11:55 PM SAL/2026-27/0001 - NEXORA SOFTWARES
TAX
NI INVOICE
L SAL/2026-
27/0001
NEXORA SOFTWARES 10 Dec 2026
GSTIN 29AOYPM2785A2ZD
BILLED TO
Deccan Retail Ventures
29AABCD1234E1Z5
Place of supply 29
Website design and development
998314 % :
Design, build and launch of the company website (sample invoice) ! 249,000.00 18% 45,000.00
Subtotal 45,000.00
CGST 4,050.00
SGST 4,050.00
Total quantity 1
Total 53,100.00
Bank details
Kotak Mahindra Bank, Malleshwaram, Bengaluru 560055 - A/c 8250516456 - IFSC KKBK0000418 - UPI`;
  const proposal = buildProposal({
    text: scan,
    fileName: 'test.pdf',
    typeHint: 'sales',
    ownGstin: '29AACDI2244H1Z6',
    ownName: 'Deccan Hardware',
    ocr: true,
    accounts: [{ name: 'Bank', group: 'bank' }, { name: 'Sales', group: 'income' }],
  });
  assert.equal(proposal.partyName, 'Deccan Retail Ventures');
  assert.equal(proposal.partyGstin, '29AABCD1234E1Z5');
  assert.equal(proposal.date, '2026-12-10');
  assert.equal(proposal.taxable, 45000);
  assert.equal(proposal.amount, 53100);
  assert.deepEqual(proposal.lines, []);
});

test('a two-column scan keeps the bill-to name, not the place-of-supply heading', () => {
  // OCR merges side-by-side columns onto one line: "BILL TO" lands beside "PLACE OF SUPPLY".
  const scan = `NEXORA SOFTWARES TAX INVOICE
(GSTIN: 29AABCU9603R1ZM - Bengaluru, Karnataka Nox INTAKE/26-27/0001,
Date: 12-12-2026
BILL TO PLACE OF SUPPLY
\u2018Acme Traders Karnataka (29)
GSTIN: 29AACCZ12341Z5
Bengaluru, Kamataka
DESCRIPTION HSN av RATE AMOUNT cst
LED Bulb ow 2539 10 120.00 1200.00 18%
Taxable Value 1200.00
CGST 9% 108.00
SGST 9% 108.00
Grand Total 1416.00`;
  const proposal = buildProposal({
    text: scan,
    fileName: 'scan.png',
    typeHint: 'sales',
    ownGstin: '29AACDI2244H1Z6',
    ownName: 'Deccan Hardware',
    ocr: true,
  });
  assert.equal(proposal.partyName, 'Acme Traders');
  // The only readable GSTIN is the seller's; a misread party GSTIN must stay blank, not borrow it.
  assert.equal(proposal.partyGstin, null);
  assert.equal(proposal.taxable, 1200);
  assert.equal(proposal.amount, 1416);
  assert.equal(proposal.lines.length, 1);
  assert.equal(proposal.lines[0].qty, 10);
  assert.equal(proposal.lines[0].rate, 120);
  assert.equal(proposal.lines[0].amount, 1200);
  assert.match(proposal.warnings.join(' '), /No party GSTIN/i);
});

test('reads a photographed sales invoice: party, GSTIN and one clean service row', () => {
  // Real 300 DPI OCR of 51.pdf. Two side-by-side party columns merge onto one line, the
  // "Billed to" label carries a fragment ("F Shippedto"), the GSTIN sits five lines below
  // the name, and the row carries placeholder cells ("N.A.", "-|0.00").
  const scan = `Original Copy
TAX INVOICE
NEXORA SOFTWARES
NO 399/1, 1ST FLOOR, KSM BUILDING, KALKERE CHANNASANDRA MAIN ROAD, NEXT TO
CANARA BANK, KALKERE VILLAGE, HORAMAVU, Bengaluru, Bengaluru Urban, Karnataka
GSTIN : 29AOYPM2785A2ZD
Invoice No. : 51 Place of Supply : Karnataka (29)
Dated : 03-09-2026 ( 07:15PM ) Reverse Charge : N
Billed to F Shippedto :
ASHWA TECHNOLOGIES ASHWA TECHNOLOGIES
No 1 ABOVE ZAM ZAM SUPER MARKET, 2nd No 1 ABOVE ZAM ZAM SUPER MARKET, 2nd
Floor, JYOTI NAGARA MAIN ROAD, Hormavu Floor, JYOTI NAGARA MAIN ROAD, Hormavu
Agara Village, Bengaluru, Bengaluru Agara Village, Bengaluru, Bengaluru
Urban, Karnataka, 560043 Urban, Karnataka, 560043
GSTIN
UIN : 29ACFFA2490P1ZU GSTIN / UIN : 29ACFFA2490P1ZU
S.N| Description of Goods HSN/SAC Qty. | Unit List Price | Discount Price Amount(%)
Code
1 .| DIGITAL MARKETING SERVICES 9983 0.00 | N.A. -|0.00 % 0.00 963,787.00
963,787.00
Add : CGST @ 900 % 86,740.83
Add : SGST @ 900 % 86,740.83
Grand Total %| 1,137,268.66
Tax Rate Taxable Amt. CGST Amt. SGST Amt. Total Tax
18% 963,787.00 86,740.83 86,740.83 173,481.66
Rupees Eleven Lakh Thirty Seven Thousand Two Hundred and Sixty Eight and Paise Sixty Six Only
Terms & Conditions Receiver's Signature
E.& O.E.
1. Goods once sold will not be taken back.
2. Interest @ 18% p.a. will be charged if the payment for NEXORA SOFTWARES
is not made with in the stipulated time.
3. Subject to \u2018Karnataka\u2019 Jurisdiction only.
Authorised Signatory`;
  const proposal = buildProposal({
    text: scan,
    fileName: '51.pdf',
    typeHint: 'sales',
    ownGstin: '29AOYPM2785A2ZD',
    ownName: 'NEXORA SOFTWARES',
    ocr: true,
  });
  assert.equal(proposal.partyName, 'ASHWA TECHNOLOGIES');
  assert.equal(proposal.partyGstin, '29ACFFA2490P1ZU');
  assert.equal(
    proposal.partyAddress,
    'No 1 ABOVE ZAM ZAM SUPER MARKET, 2nd\nFloor, JYOTI NAGARA MAIN ROAD, Hormavu\nAgara Village, Bengaluru, Bengaluru\nUrban, Karnataka, 560043',
  );
  assert.equal(proposal.invoiceNumber, '51');
  assert.equal(proposal.date, '2026-09-03');
  assert.equal(Math.round(proposal.taxable), 963787);
  assert.equal(proposal.tax.cgst, 86740.83);
  assert.equal(proposal.amount, 1137268.66);
  assert.equal(proposal.lines.length, 1);
  assert.equal(proposal.lines[0].description, 'DIGITAL MARKETING SERVICES');
  assert.equal(proposal.lines[0].hsn, '9983');
  assert.equal(proposal.lines[0].qty, 1);
  assert.equal(proposal.lines[0].amount, 963787);
  assert.doesNotMatch(proposal.warnings.join(' '), /No party GSTIN/i);
  assert.doesNotMatch(proposal.warnings.join(' '), /could not be matched/i);
});

test('reads the buyer address block printed under the bill-to name', () => {
  // Real 300 DPI OCR of INV 61: both party columns merge onto every line, and the OCR
  // repeats the buyer name between the street lines ("Enlivening Technologies ...").
  const scan = `Original Copy
TAX INVOICE

NEXORA SOFTWARES

NO 399/1, 1ST FLOOR, KSM BUILDING, KALKERE CHANNASANDRA MAIN ROAD, NEXT TO
CANARA BANK, KALKERE VILLAGE, HORAMAVU, Bengaluru, Bengaluru Urban, Karnataka
GSTIN : 29AOYPM2785A2ZD

Invoice No. : 61 Place of Supply : Karnataka (29)
Dated : 15-10-2026 ( 11:08 AM ) Reverse Charge : N
Billed to F Shippedto :
ENLIVENING TECHNOLOGIES PRIVATE LIMITED ENLIVENING TECHNOLOGIES PRIVATE LIMITED
14/3A, 1A4, 4th Floor, Balarajs Arcade 14/3A, 1A4, 4th Floor, Balarajs Arcade
Enlivening Technologies Private Limited Enlivening Technologies Private Limited
Whitefield Road, Opp: Brigade Whitefield Road, Opp: Brigade
Cosmopolis, Whitefield, Bengaluru Cosmopolis, Whitefield, Bengaluru
GSTIN / UIN : 29AADCE7184P1ZT GSTIN / UIN : 29AADCE7184P1ZT
S.N| Description of Goods HSN/SAC Qty. | Unit List Price | Discount Price Amount(%)
Code
1 .| MAINTENANCE CONTRACT 9983 0.00 | N.A. -|0.00 % 0.00 707,000.00
707,000.00
Add : CGST @ 900 % 63,630.00
Add : SGST @ 900 % 63,630.00
Grand Total z 834,260.00
Tax Rate Taxable Amt. CGST Amt. SGST Amt. Total Tax
18% 707,000.00 63,630.00 63,630.00 127,260.00
Rupees Eight Lakh Thirty Four Thousand Two Hundred and Sixty Only
Terms & Conditions Receiver's Signature
E.& O.E.
1. Goods once sold will not be taken back.
2. Interest @ 18% p.a. will be charged if the payment for NEXORA SOFTWARES

is not made with in the stipulated time.
3. Subject to \u2018Karnataka\u2019 Jurisdiction only.

Authorised Signatory`;
  const proposal = buildProposal({
    text: scan,
    fileName: 'INV 61 ENLIVENING.pdf',
    typeHint: 'sales',
    ownGstin: '29AOYPM2785A2ZD',
    ownName: 'NEXORA SOFTWARES',
    ocr: true,
  });
  assert.equal(proposal.partyName, 'ENLIVENING TECHNOLOGIES PRIVATE LIMITED');
  assert.equal(proposal.partyGstin, '29AADCE7184P1ZT');
  assert.equal(
    proposal.partyAddress,
    '14/3A, 1A4, 4th Floor, Balarajs Arcade\nWhitefield Road, Opp: Brigade\nCosmopolis, Whitefield, Bengaluru',
  );
  assert.equal(proposal.invoiceNumber, '61');
  assert.equal(proposal.date, '2026-10-15');
  assert.equal(proposal.taxable, 707000);
  assert.equal(proposal.amount, 834260);
  assert.equal(proposal.lines.length, 1);
  assert.equal(proposal.lines[0].description, 'MAINTENANCE CONTRACT');
  assert.doesNotMatch(proposal.warnings.join(' '), /could not be matched/i);
  assert.doesNotMatch(proposal.warnings.join(' '), /No party GSTIN/i);
});

test('an OCR reading is flagged and never claims high confidence', () => {
  const proposal = buildProposal({
    text: INVOICE,
    fileName: 'scan.pdf',
    typeHint: 'sales',
    accounts,
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'NEXORA SOFTWARES',
    ocr: true,
  });
  assert.equal(proposal.ocr, true);
  assert.match(proposal.warnings[0], /scan/i);
  assert.notEqual(proposal.confidence, 'high');
});

test('a text-layer reading carries no OCR flag', () => {
  const proposal = buildProposal({
    text: INVOICE,
    fileName: 'invoice.pdf',
    typeHint: 'sales',
    accounts,
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'NEXORA SOFTWARES',
  });
  assert.equal(proposal.ocr ?? false, false);
});

test('ignores a "Total quantity" line when picking the bill total', () => {
  const proposal = buildProposal({
    text: 'TAX INVOICE\nBILLED TO\nDeccan Retail Ventures\n10 Dec 2026\nSubtotal 45,000.00\nCGST 4,050.00\nSGST 4,050.00\nTotal quantity 1\nTotal 53,100.00',
    fileName: 'scan.pdf',
    typeHint: 'sales',
    ownGstin: '29AABCU9603R1ZM',
    ownName: 'NEXORA SOFTWARES',
  });
  assert.equal(proposal.taxable, 45000);
  assert.equal(proposal.amount, 53100);
});

test('a service purchase bill keeps its one row and ignores the footer blocks', () => {
  // Real text layer from "fixnow to nexora.pdf": the item row has "--" qty/price, and the
  // page is followed by GST summary, amount in words, bank details, signature and terms.
  const purchase = `Original Copy
TAX INVOICE
FIXNOW IT SERVICES INDIA PVT LTD
Site No 2 (Sy No. 529), Shop No. 11 & 12, KSM Complex
4th Cross, Ksm Enclave, Banjara Layout, Kalkere, Horamavu Post, BANGALORE-560043
GSTIN :
Tel. : 8880522522   email : support@fixnow.in
GSTIN : 29AAECF7311E1ZT
Party Details :                                Invoice No.       :  2
NEXORA SOFTWARES                               Dated          :  10-06-2026   ( 08:20 PM )
Place of Supply   :  Karnataka (29)
Reverse Charge   :  N
GSTIN / UIN       :  29AOYPM2785A2ZD
S.N
. Description of Goods
HSN/SAC
    Qty. Unit        Price     Amount()
Code
  1. IT CONSULTING AND SUPPORT SERVICES          9983          -- --             --    18,00,000.00
                                                                                    18,00,000.00
                            Add   :  CGST                           @      9.00 %       1,62,000.00
                            Add   :  SGST                           @      9.00 %       1,62,000.00
                                                                    Grand Total  21,24,000.00
Tax Rate
Taxable Amt.
CGST Amt.
SGST Amt.
   Total Tax
18%          18,00,000.00  162000.00  162000.00  3,24,000.00
Rupees Twenty One Lakh Twenty Four Thousand Only
Bank Details : FIXNOW IT SERVICES INDIA PVT LTD
              ACCOUNT NO : 6649168064 , IFSC CODE - KKBK0008321, BRANCH-COFFEE BORD YELAHANKA
Terms & Conditions
Receiver's Signature
 :
E.& O.E.
1. Goods once sold will not be taken back.
2. Interest @ 18% p.a. will be charged if the payment
                For FIXNOW IT SERVICES INDIA PVT LTD
is not made with in the stipulated time.
3. Subject to 'Karnataka' Jurisdiction only.
                                Authorised Signatory`;
  const proposal = buildProposal({
    text: purchase,
    fileName: 'fixnow to nexora.pdf',
    typeHint: 'purchase',
    ownGstin: '29AOYPM2785A2ZD',
    ownName: 'NEXORA SOFTWARES',
    accounts: [{ name: 'Fixnow IT Services India Pvt Ltd', group: 'creditor' }],
  });
  assert.equal(proposal.voucherType, 'purchase');
  assert.equal(proposal.partyName, 'FIXNOW IT SERVICES INDIA PVT LTD');
  assert.equal(proposal.partyGstin, '29AAECF7311E1ZT');
  assert.equal(proposal.invoiceNumber, '2');
  assert.equal(proposal.date, '2026-06-10');
  assert.equal(proposal.taxable, 1800000);
  assert.deepEqual(proposal.tax, { cgst: 162000, sgst: 162000, igst: null });
  assert.equal(proposal.amount, 2124000);
  assert.equal(proposal.lines.length, 1);
  assert.equal(proposal.lines[0].description, 'IT CONSULTING AND SUPPORT SERVICES');
  assert.equal(proposal.lines[0].hsn, '9983');
  assert.equal(proposal.lines[0].qty, 1);
  assert.equal(proposal.lines[0].rate, 1800000);
  assert.equal(proposal.lines[0].amount, 1800000);
  assert.equal(proposal.lines[0].gstRate, 18);
  assert.deepEqual(proposal.warnings, []);
});

test('an unreadable page becomes attach-only, never an invented voucher', () => {
  const proposal = buildProposal({ text: '', fileName: 'scan.png', typeHint: 'receipt' });
  assert.equal(proposal.attachmentOnly, true);
  assert.equal(proposal.confidence, 'low');
  assert.equal(proposal.voucherType, 'receipt');
  assert.equal(proposal.partyName, null);
  assert.equal(proposal.amount, null);
  assert.match(proposal.warnings[0], /attached/i);
});

test('extracts text from a Word document', async () => {
  const docx = zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Invoice No: DOC/9</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  assert.equal(sniffFile(Buffer.from(docx), 'bill.docx').kind, 'docx');
  const text = await extractText('docx', Buffer.from(docx));
  assert.match(text, /Invoice No: DOC\/9/);
});
