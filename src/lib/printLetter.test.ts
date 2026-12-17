import { describe, expect, it } from 'vitest';
import type { Voucher, VoucherLine } from '@/types/erp';
import { createSeedState } from '@/services/seed';
import { voucherHtml } from './print';
import { letterUpiLink, payeeUpi } from './printLetter';
import { defaultInvoicePrintSettings } from './printSettings';
import { rupeeInWordsBusy } from './printTemplates';

const client = createSeedState('2026-11-17').clients[0];

const LINE: VoucherLine = {
  ledgerName: 'DIGITAL MARKETING SERVICES',
  taxable: 971880,
  gstRate: 18,
  hsn: '9983',
};

const sample: Voucher = {
  id: 'vch-letter',
  clientId: client.id,
  number: '19',
  type: 'sales',
  date: '2026-06-17',
  partyName: 'ASHWA TECHNOLOGIES',
  partyGstin: '29ACFFA2490P1ZU',
  lines: [LINE],
  subtotal: 971880,
  cgst: 87469.2,
  sgst: 87469.2,
  igst: 0,
  total: 1146818.4,
  createdAt: '2026-06-17T12:49:00.000Z',
};

const extras = {
  billingAddress: 'No 1 ABOVE ZAM ZAM SUPER MARKET, 2nd Floor, JYOTI NAGARA MAIN ROAD, Hormavu, Agara Village, Bengaluru, Bengaluru Urban, Karnataka, 560043',
  shippingAddress: 'No 1 ABOVE ZAM ZAM SUPER MARKET, 2nd Floor, JYOTI NAGARA MAIN ROAD, Hormavu, Agara Village, Bengaluru, Bengaluru Urban, Karnataka, 560043',
  partyStateCode: '29',
};

const settings = (patch: Partial<ReturnType<typeof defaultInvoicePrintSettings>> = {}) => ({
  ...defaultInvoicePrintSettings(),
  layout: 'letter' as const,
  companyName: 'NEXORA SOFTWARES',
  companyAddress:
    'NO 399/1, 1ST FLOOR, KSM BUILDING, KALKERE CHANNASANDRA MAIN ROAD, NEXT TO CANARA BANK, KALKERE VILLAGE, HORAMAVU, Bengaluru, Bengaluru Urban, Karnataka',
  companyGstin: '29AOYPM2785A2ZD',
  terms: 'Goods once sold will not be taken back.\nInterest @ 18% p.a. will be charged if the payment is not made with in the stipulated time.\nSubject to \'Karnataka\' Jurisdiction only.',
  ...patch,
});

const render = (
  voucher: Voucher = sample,
  patch = {},
  extrasOverride: Partial<typeof extras> = extras,
  clientOverride: typeof client = client,
) => voucherHtml(clientOverride, voucher, undefined, extrasOverride, settings(patch));

describe('BUSY letter tax invoice', () => {
  it('prints the sample’s literal labels and blocks', () => {
    const html = render();

    expect(html).toContain('data-layout="letter"');
    expect(html).toContain('Original Copy');
    expect(html).toContain('TAX INVOICE');
    expect(html).toContain('NEXORA SOFTWARES');
    expect(html).toContain('GSTIN : 29AOYPM2785A2ZD');
    expect(html).toContain('Invoice No.');
    expect(html).toContain('Dated');
    expect(html).toContain('Place of Supply');
    expect(html).toContain('Reverse Charge');
    expect(html).toContain('Billed to :');
    expect(html).toContain('Shipped to :');
    expect(html).toContain('GSTIN / UIN');
    expect(html).toContain('Description of Goods');
    expect(html).toContain('HSN/SAC');
    expect(html).toContain('Qty.');
    expect(html).toContain('Unit');
    expect(html).toContain('List Price');
    expect(html).toContain('Discount');
    expect(html).toContain('Price');
    expect(html).toContain('Amount(₹)');
    expect(html).toContain('Add : CGST');
    expect(html).toContain('Add : SGST');
    expect(html).toContain('Grand Total ₹');
    expect(html).toContain('Tax Rate');
    expect(html).toContain('Taxable Amt.');
    expect(html).toContain('CGST Amt.');
    expect(html).toContain('SGST Amt.');
    expect(html).toContain('Total Tax');
    expect(html).toContain('Terms &amp; Conditions');
    expect(html).toContain('E.&amp; O.E.');
    expect(html).toContain('Receiver\'s Signature');
    expect(html).toContain('for NEXORA SOFTWARES');
    expect(html).toContain('Authorised Signatory');
  });

  it('keeps the sample’s column order', () => {
    const html = render();
    const heads = [
      '>S.N.<',
      '>Description of Goods<',
      '>HSN/SAC<br />Code<',
      '>Qty.<',
      '>Unit<',
      '>List Price<',
      '>Discount<',
      '>Price<',
      '>Amount(₹)<',
    ].map((label) => html.indexOf(label));
    const sorted = [...heads].sort((left, right) => left - right);

    expect(heads.every((position) => position >= 0)).toBe(true);
    expect(heads).toEqual(sorted);
  });

  it('maps the voucher: dates, place of supply, lines and money', () => {
    const html = render();

    expect(html).toContain(': 19');
    expect(html).toContain('17-06-2026');
    expect(html).toContain('Karnataka (29)');
    expect(html).toContain(': N');
    expect(html).toContain('DIGITAL MARKETING SERVICES');
    expect(html).toContain('>9983<');
    expect(html).toContain('9,71,880.00');
    expect(html).toContain('87,469.20');
    expect(html).toContain('11,46,818.40');
    expect(html).toContain('9.00 %');
    expect(html).toContain('18%');
    expect(html).toContain('1,74,938.40');
    expect(html).toContain(
      'Rupees Eleven Lakh Forty Six Thousand Eight Hundred Eighteen and Paisa Forty Only',
    );
    expect(html).toContain('1. Goods once sold will not be taken back.');
    expect(html).toContain("3. Subject to 'Karnataka' Jurisdiction only.");
  });

  it('uses the sample’s fixed Letter geometry', () => {
    const html = render();

    expect(html).toContain('@page { size: Letter portrait; margin: 32.4pt 21.1pt 31.2pt 32.4pt; }');
    expect(html).toContain('<col style="width:22.6pt" />');
    expect(html).toContain('<col style="width:69.4pt" />');
    expect(html).toContain('.sheet { position: relative; width: 558.5pt; height: 728.4pt');
  });

  it('prints a purchase bill with the supplier as seller and the firm as the billed party', () => {
    const purchase: Voucher = {
      ...sample,
      type: 'purchase',
      number: 'PUR/2026-27/0001',
      partyName: 'FIXNOW IT SERVICES INDIA PVT LTD',
      partyGstin: '29AAECF7311E1ZT',
    };
    const html = render(purchase, {}, {
      billingAddress:
        '399/1, 1st Floor, KSM Complex K. Channasandra. Kalkere, Post, Horamavu, Bengaluru, Karnataka 560113',
      partyStateCode: '29',
    });

    // The sheet reproduces the bill the supplier issued: their name heads the letter,
    // their GSTIN sits under it, and the signature block is theirs.
    expect(html).toContain('<p class="coname">FIXNOW IT SERVICES INDIA PVT LTD</p>');
    expect(html).toContain('GSTIN : 29AAECF7311E1ZT');
    expect(html).toContain('for FIXNOW IT SERVICES INDIA PVT LTD');
    expect(html.match(/FIXNOW IT SERVICES INDIA PVT LTD/g) ?? []).toHaveLength(2);

    // The billed/shipped block belongs to the buyer, so it names the firm, not the supplier.
    expect(html).toContain('<p class="pname">NEXORA SOFTWARES</p>');
    expect(html).toContain('GSTIN / UIN</span><span>: 29AOYPM2785A2ZD');
    expect(html.match(/<p class="pname">NEXORA SOFTWARES<\/p>/g) ?? []).toHaveLength(2);

    // The firm's five-line address still fits the fixed party block without
    // clipping the GSTIN row, so the sheet switches to the tighter type.
    expect(html).toContain('class="parties dense"');
    expect(html).toContain('.parties.dense .paddr { font-size: 8.5pt; line-height: 10pt; }');
  });

  it('takes the purchase place of supply from the firm GSTIN, not the workspace default', () => {
    const purchase: Voucher = { ...sample, type: 'purchase', partyGstin: '29AAECF7311E1ZT' };
    const html = render(purchase, {}, { ...extras, partyStateCode: '29' }, {
      ...client,
      stateCode: '27',
    });

    expect(html).toContain('Karnataka (29)');
    expect(html).not.toContain('Maharashtra (27)');
  });

  it('keeps the firm as seller and the customer as billed party on a sales bill', () => {
    const html = render();

    expect(html).toContain('<p class="coname">NEXORA SOFTWARES</p>');
    expect(html).toContain('<p class="pname">ASHWA TECHNOLOGIES</p>');
    expect(html).toContain('GSTIN / UIN</span><span>: 29ACFFA2490P1ZU');
    expect(html).toContain('class="parties"');
    expect(html).not.toContain('parties dense');
  });

  it('splits inter-state tax into IGST only', () => {
    const inter: Voucher = { ...sample, cgst: 0, sgst: 0, igst: 174938.4 };
    const html = render(inter);

    expect(html).toContain('Add : IGST');
    expect(html).toContain('IGST Amt.');
    expect(html).toContain('18.00 %');
    expect(html).not.toContain('Add : CGST');
    expect(html).not.toContain('CGST Amt.');
  });

  it('prints a round-off row when the total was rounded', () => {
    const html = render({ ...sample, total: 1146818.8 });

    expect(html).toContain('Round Off');
    expect(html).toContain('+0.40');
  });

  it('honours the copy-title and pre-printed switches', () => {
    const html = render(sample, {
      toggles: { ...defaultInvoicePrintSettings().toggles, copyTitle: false },
    });
    expect(html).not.toContain('Original Copy');

    const prePrinted = render(sample, { prePrintedHeader: true });
    expect(prePrinted).not.toContain('class="coname"');
    expect(prePrinted).toContain('TAX INVOICE');
  });

  it('paginates a long list with the header and a page total on every page', () => {
    const lines: VoucherLine[] = Array.from({ length: 25 }, (_, index) => ({
      ledgerName: `Item ${index + 1}`,
      taxable: 1000,
      gstRate: 18,
      hsn: '9983',
      quantity: 1,
      rate: 1000,
      unit: 'Nos',
    }));
    const html = render({
      ...sample,
      lines,
      subtotal: 25000,
      cgst: 2250,
      sgst: 2250,
      total: 29500,
    });

    expect(html.match(/<section class="sheet" data-layout="letter">/g) ?? []).toHaveLength(3);
    expect(html.match(/Description of Goods/g) ?? []).toHaveLength(3);
    expect(html).toContain('Page 1 of 3');
    expect(html).toContain('Page 3 of 3');
    expect(html).toContain('Page total');
    expect(html).toContain('Continued overleaf');
    expect(html).toContain('Item 25');
    expect(html).toContain('29,500.00');
  });

  it('gives a described line its extra height without moving the totals', () => {
    const described = { ...LINE, description: 'Digital marketing services, June 2026' };
    const html = render({ ...sample, lines: [described] });

    expect(html).toContain('class="desc"');
    expect(html).toContain('height:226.7pt');
  });

  it('prints every sub-line a dealer prints under the item and reserves their height', () => {
    const dealerLine = {
      ...LINE,
      ledgerName: 'DELL LAPTOPS',
      hsn: '8471',
      quantity: 1,
      rate: 100000,
      unit: "NO'S",
      description: 'Dell Latitude 5440\nI5 8gb 512gb Ssd\nWindows 11\nms office',
    };
    const html = render({ ...sample, lines: [dealerLine], subtotal: 100000 });
    const height = Number(html.match(/<tr class="line" style="height:([\d.]+)pt">/)?.[1]);

    expect(html).toContain(
      'Dell Latitude 5440<br />I5 8gb 512gb Ssd<br />Windows 11<br />ms office',
    );
    expect(html).not.toContain('text-overflow: ellipsis');
    expect(height).toBeGreaterThanOrEqual(7 + 9 + 8.5 * 4);
  });

  it('reserves a second name line for a long item name so the foot stays on the sheet', () => {
    const long = { ...sample, lines: [{ ...LINE, ledgerName: 'IT CONSULTING AND SUPPORT SERVICES' }] };
    const html = render(long);
    const height = Number(html.match(/<tr class="line" style="height:([\d.]+)pt">/)?.[1]);

    expect(height).toBeGreaterThanOrEqual(25.3);
  });

  it('does not print the item name twice when the description only repeats it', () => {
    const plain = render({ ...sample, lines: [LINE] });
    const repeated = render({ ...sample, lines: [{ ...LINE, description: 'Digital marketing services' }] });
    const lineHeightOf = (html: string) => html.match(/<tr class="line" style="height:([\d.]+)pt">/)?.[1];

    expect(repeated).not.toContain('class="desc"');
    expect(lineHeightOf(repeated)).toBe(lineHeightOf(plain));
    expect(repeated.match(/DIGITAL MARKETING SERVICES/gi) ?? []).toHaveLength(1);
  });

  it('keeps ten described lines on one sheet and rolls the eleventh over', () => {
    const lines: VoucherLine[] = Array.from({ length: 11 }, (_, index) => ({
      ledgerName: `Item ${index + 1}`,
      description: `Service description ${index + 1}`,
      taxable: 1000,
      gstRate: 18,
      hsn: '9983',
      quantity: 1,
      rate: 1000,
      unit: 'Nos',
    }));
    const html = render({
      ...sample,
      lines,
      subtotal: 11000,
      cgst: 990,
      sgst: 990,
      total: 12980,
    });

    expect(html.match(/<section class="sheet" data-layout="letter">/g) ?? []).toHaveLength(2);
    expect(html).toContain('Page 1 of 2');
    expect(html).toContain('Item 10');
    expect(html).toContain('Item 11');
  });

  it('drops free lines when the switch is off', () => {
    const free: Voucher = {
      ...sample,
      lines: [LINE, { ledgerName: 'Free sample', taxable: 0, gstRate: 0, quantity: 1, rate: 0 }],
    };

    expect(render(free)).toContain('Free sample');
    expect(
      render(free, { toggles: { ...defaultInvoicePrintSettings().toggles, zeroAmountItems: false } }),
    ).not.toContain('Free sample');
  });

  const BANK = {
    bankDetails:
      'Kotak Mahindra Bank · A/c 3920392018 · IFSC KKBK0008090\nUPI: sulakhe.murthy86@kotak',
  };

  it('prints bank details and a scan-to-pay QR on a sales bill', () => {
    const html = render(sample, BANK);

    expect(html).toContain('class="fright withpay"');
    expect(html).toContain('class="paybank"');
    expect(html).toContain('Bank details');
    expect(html).toContain('Kotak Mahindra Bank');
    expect(html).toContain('A/c 3920392018');
    expect(html).toContain('IFSC KKBK0008090');
    expect(html).toContain('UPI: sulakhe.murthy86@kotak');
    expect(html).toContain('Scan to pay');
    expect(html).toContain('₹ 11,46,818.40');
    expect(html).toContain('class="qrbox"');
    expect(html).toContain('<svg');
  });

  it('encodes the bill amount in the UPI intent the QR carries', () => {
    const link = letterUpiLink(settings(BANK), sample);

    expect(link).toContain('upi://pay?');
    expect(link).toContain('pa=sulakhe.murthy86%40kotak');
    expect(link).toContain('pn=NEXORA%20SOFTWARES');
    expect(link).toContain('am=1146818.40');
    expect(link).toContain('tn=Invoice%2019');
    expect(payeeUpi('HDFC Bank · A/c 123 · IFSC HDFC0001234')).toBe('');
  });

  it('leaves the payment band off a bill with no bank details', () => {
    const html = render();

    expect(html).not.toContain('Bank details');
    expect(html).not.toContain('Scan to pay');
    expect(html).not.toContain('<svg');
  });

  it('keeps the payment band on the last sheet of a long bill', () => {
    const lines: VoucherLine[] = Array.from({ length: 25 }, (_, index) => ({
      ledgerName: `Item ${index + 1}`,
      taxable: 1000,
      gstRate: 18,
      hsn: '9983',
      quantity: 1,
      rate: 1000,
      unit: 'Nos',
    }));
    const html = render(
      { ...sample, lines, subtotal: 25000, cgst: 2250, sgst: 2250, total: 29500 },
      BANK,
    );

    expect(html.match(/<section class="sheet"/g) ?? []).toHaveLength(3);
    expect(html.match(/class="paybank"/g) ?? []).toHaveLength(1);
  });

  it('keeps the BUSY item-body height when the bank block is printed', () => {
    const described = { ...LINE, description: 'Digital marketing services, June 2026' };
    const withBank = render({ ...sample, lines: [described] }, BANK);

    expect(withBank).toContain('height:226.7pt');
    expect(withBank).toContain('class="paybank"');

    const lines: VoucherLine[] = Array.from({ length: 11 }, (_, index) => ({
      ledgerName: `Item ${index + 1}`,
      description: `Service description ${index + 1}`,
      taxable: 1000,
      gstRate: 18,
      hsn: '9983',
      quantity: 1,
      rate: 1000,
      unit: 'Nos',
    }));
    const paginated = render(
      { ...sample, lines, subtotal: 11000, cgst: 990, sgst: 990, total: 12980 },
      BANK,
    );

    expect(paginated.match(/<section class="sheet" data-layout="letter">/g) ?? []).toHaveLength(2);
    expect(paginated).toContain('Page 1 of 2');
  });
});

describe('rupeeInWordsBusy', () => {
  it('spells the sample total the BUSY way', () => {
    expect(rupeeInWordsBusy(1146818.4)).toBe(
      'Rupees Eleven Lakh Forty Six Thousand Eight Hundred Eighteen and Paisa Forty Only',
    );
  });

  it('leaves the paise clause off a whole-rupee amount', () => {
    expect(rupeeInWordsBusy(1250)).toBe('Rupees One Thousand Two Hundred Fifty Only');
    expect(rupeeInWordsBusy(0)).toBe('Rupees Zero Only');
  });
});
