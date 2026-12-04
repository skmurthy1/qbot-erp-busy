import { describe, expect, it } from 'vitest';
import type { Voucher, VoucherLine } from '@/types/erp';
import { createSeedState } from '@/services/seed';
import { voucherHtml } from './print';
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

const render = (voucher: Voucher = sample, patch = {}) =>
  voucherHtml(client, voucher, undefined, extras, settings(patch));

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
