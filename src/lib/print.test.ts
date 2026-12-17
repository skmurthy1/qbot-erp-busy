import { describe, expect, it } from 'vitest';
import type { Voucher } from '@/types/erp';
import { createSeedState } from '@/services/seed';
import { voucherHtml, withCopies } from './print';
import { defaultInvoicePrintSettings } from './printSettings';
import { defaultPrintTemplates } from './printTemplates';

const client = createSeedState('2026-11-17').clients[0];

const voucher: Voucher = {
  id: 'vch-print-test',
  clientId: client.id,
  number: 'SAL/2026-27/0099',
  type: 'sales',
  date: '2026-11-17',
  partyName: 'Mehta Garments',
  lines: [
    {
      ledgerName: 'Consulting services',
      taxable: 5000,
      gstRate: 18,
      hsn: '9983',
      quantity: 1,
      rate: 5000,
      unit: 'Nos',
    },
  ],
  subtotal: 5000,
  cgst: 450,
  sgst: 450,
  igst: 0,
  total: 5900,
  createdAt: '2026-11-17T09:00:00.000Z',
};

describe('voucherHtml', () => {
  it('prints a dedicated HSN / SAC column with the line code', () => {
    const html = voucherHtml(client, voucher);

    expect(html).toContain('HSN / SAC');
    expect(html).toContain('<td class="mono">9983</td>');
    expect(html).toContain('1 Nos');
  });

  it('prints an em dash when a line has no HSN', () => {
    const html = voucherHtml(client, {
      ...voucher,
      lines: [{ ledgerName: 'Bank charges', taxable: 100, gstRate: 0 }],
    });

    expect(html).toContain('<td class="mono">—</td>');
  });
});

describe('invoice layouts and print settings', () => {
  const settings = (patch: Partial<ReturnType<typeof defaultInvoicePrintSettings>> = {}) => ({
    ...defaultInvoicePrintSettings(),
    ...patch,
  });

  it('renders the formal GST tax invoice with heading, HSN summary, tax and signature', () => {
    const html = voucherHtml(client, voucher, undefined, undefined, settings());

    expect(html).toContain('data-layout="gst"');
    expect(html).toContain('TAX INVOICE');
    expect(html).toContain('HSN / SAC');
    expect(html).toContain('<td>CGST</td>');
    expect(html).toContain('<td>SGST</td>');
    expect(html).toContain('Amount in words:');
    expect(html).toContain('Authorised Signatory');
    expect(html).toContain('HSN / SAC</th>');
  });

  it('renders the compact retail sheet and the classic A5 sheet from the same voucher', () => {
    const retail = voucherHtml(client, voucher, undefined, undefined, settings({ layout: 'retail' }));
    const classic = voucherHtml(client, voucher, undefined, undefined, settings({ layout: 'classic' }));

    expect(retail).toContain('data-layout="retail"');
    expect(retail).toContain('size: 80mm auto');
    expect(retail).toContain('Consulting services');

    expect(classic).toContain('data-layout="classic"');
    expect(classic).toContain('Georgia');
    expect(classic).toContain('SAL/2026-27/0099');
  });

  it('labels a purchase party as the supplier, never as the billed party', () => {
    const purchase: Voucher = {
      ...voucher,
      type: 'purchase',
      number: 'PUR/2026-27/0001',
      partyName: 'Fixnow IT Services',
    };
    const html = voucherHtml(client, purchase, undefined, undefined, settings());

    expect(html).toContain('<p class="label">Supplier</p>');
    expect(html).not.toContain('<p class="label">Billed to</p>');
  });

  it('splits tax per line by supply type', () => {
    const intra = voucherHtml(
      client,
      voucher,
      undefined,
      undefined,
      settings({ toggles: { ...defaultInvoicePrintSettings().toggles, gstSeparatelyTax: true } }),
    );
    const interVoucher: Voucher = { ...voucher, cgst: 0, sgst: 0, igst: 900 };
    const inter = voucherHtml(
      client,
      interVoucher,
      undefined,
      undefined,
      settings({ toggles: { ...defaultInvoicePrintSettings().toggles, gstSeparatelyTax: true } }),
    );

    expect(intra).toContain('<th class="num">CGST</th>');
    expect(intra).toContain('<th class="num">SGST</th>');
    expect(inter).toContain('<th class="num">IGST</th>');
    expect(inter).not.toContain('<th class="num">CGST</th>');
    expect(inter).toContain('<td>IGST</td>');
  });

  it('honours the print switches and the tax type', () => {
    const off = voucherHtml(
      client,
      { ...voucher, narration: 'Against work order MGR-44' },
      undefined,
      undefined,
      settings({
        toggles: {
          ...defaultInvoicePrintSettings().toggles,
          partyDetails: false,
          narration: false,
          copyTitle: false,
          dailyMessage: false,
        },
      }),
    );
    expect(off).not.toContain('Billed to');
    expect(off).not.toContain('Against work order');
    expect(off).not.toContain('ORIGINAL FOR');

    const daily = voucherHtml(
      client,
      voucher,
      undefined,
      undefined,
      settings({
        dailyMessage: 'Thank you for your business',
        toggles: { ...defaultInvoicePrintSettings().toggles, dailyMessage: true },
      }),
    );
    expect(daily).toContain('Thank you for your business');

    const paged = voucherHtml(
      client,
      voucher,
      undefined,
      undefined,
      settings({ toggles: { ...defaultInvoicePrintSettings().toggles, pageNo: true } }),
    );
    expect(paged).toContain('Page 1 of 1');

    const noTax = voucherHtml(client, voucher, undefined, undefined, settings({ taxType: 'none' }));
    expect(noTax).not.toContain('<td>CGST</td>');
    expect(noTax).not.toContain('<th class="num">GST</th>');
  });

  it('drops zero-amount lines when the switch is off', () => {
    const withFreeLine: Voucher = {
      ...voucher,
      lines: [
        ...voucher.lines,
        { ledgerName: 'Free sample', taxable: 0, gstRate: 0, quantity: 1, rate: 0 },
      ],
    };

    expect(voucherHtml(client, withFreeLine, undefined, undefined, settings())).toContain('Free sample');
    expect(
      voucherHtml(
        client,
        withFreeLine,
        undefined,
        undefined,
        settings({ toggles: { ...defaultInvoicePrintSettings().toggles, zeroAmountItems: false } }),
      ),
    ).not.toContain('Free sample');
  });

  it('prints the line description on the GST and retail sheets', () => {
    const described: Voucher = {
      ...voucher,
      lines: [
        {
          ...voucher.lines[0],
          description: '40s combed cotton, 63 inch width, dyed lot 22-B',
        },
      ],
    };

    const gst = voucherHtml(client, described, undefined, undefined, settings());
    const retail = voucherHtml(client, described, undefined, undefined, settings({ layout: 'retail' }));

    expect(gst).toContain('40s combed cotton, 63 inch width, dyed lot 22-B');
    expect(retail).toContain('40s combed cotton, 63 inch width, dyed lot 22-B');
  });

  it('does not repeat the item name as its own description', () => {
    const repeated: Voucher = {
      ...voucher,
      lines: [{ ...voucher.lines[0], description: voucher.lines[0].ledgerName.toUpperCase() }],
    };

    const gst = voucherHtml(client, repeated, undefined, undefined, settings());
    const retail = voucherHtml(client, repeated, undefined, undefined, settings({ layout: 'retail' }));

    expect(gst.match(/Consulting services/gi) ?? []).toHaveLength(1);
    expect(retail.match(/Consulting services/gi) ?? []).toHaveLength(1);
  });

  it('prints custom headings and leaves the header blank for pre-printed stationery', () => {
    const custom = voucherHtml(
      client,
      voucher,
      undefined,
      undefined,
      settings({ headingMode: 'custom', customHeading: 'CASH MEMO' }),
    );
    expect(custom).toContain('CASH MEMO');

    const prePrinted = voucherHtml(
      client,
      voucher,
      undefined,
      undefined,
      settings({ prePrintedHeader: true }),
    );
    expect(prePrinted).toContain('doc-title');
    expect(prePrinted).not.toContain('<h1>');
  });

  it('lets the saved sheet win over a legacy template heading and footer', () => {
    const retailTemplate = defaultPrintTemplates().find((row) => row.id === 'tpl-retail');
    const html = voucherHtml(client, voucher, retailTemplate, undefined, settings());

    expect(html).toContain('TAX INVOICE');
    expect(html).not.toContain('BILL OF SUPPLY');
    expect(html).not.toContain('Thank you for shopping with us.');
    expect(html).toContain('HSN / SAC');
  });
});

describe('statutory compliance block', () => {
  it('stays out of the way on a plain invoice', () => {
    expect(voucherHtml(client, voucher)).not.toContain('Statutory compliance');
  });

  it('prints the IRN and the e-way bill the way the portal issued them', () => {
    const html = voucherHtml(client, {
      ...voucher,
      irn: 'a'.repeat(64),
      einvoice: {
        irn: 'b'.repeat(64),
        ackNumber: 'c'.repeat(16),
        generatedAt: '2026-11-17T09:30:00.000Z',
      },
      ewayBill: {
        number: '120034567890123',
        vehicle: 'TN09AB1234',
        validUntil: '2026-11-19',
        generatedAt: '2026-11-17T10:00:00.000Z',
        distanceKm: 500,
        extensions: [{ at: '2026-11-18T08:00:00.000Z', validUntil: '2026-11-19', reason: '1', distanceKm: 300 }],
      },
    });

    expect(html).toContain('Statutory compliance');
    expect(html).toContain(`${'b'.repeat(64)} · ACK No: ${'c'.repeat(16)}`);
    expect(html).toContain('e-Way Bill: 120034567890123 · Vehicle TN09AB1234 · valid till 19 Nov 2026');
    expect(html).toContain('extended 1×');
    // The acknowledgement record wins over the bare IRN string, so the sheet carries
    // one IRN line however many fields the voucher holds.
    expect(html.match(/IRN: /g) ?? []).toHaveLength(1);
  });

  it('marks a withdrawn IRN and a cancelled bill instead of hiding them', () => {
    const html = voucherHtml(client, {
      ...voucher,
      einvoice: {
        irn: 'd'.repeat(64),
        ackNumber: 'e'.repeat(16),
        generatedAt: '2026-11-17T09:30:00.000Z',
        cancelledAt: '2026-11-17T18:00:00.000Z',
        cancelReason: '2',
      },
      ewayBill: {
        number: '120034567890124',
        vehicle: 'TN09AB1234',
        validUntil: '2026-11-19',
        generatedAt: '2026-11-17T10:00:00.000Z',
        cancelledAt: '2026-11-17T12:00:00.000Z',
        cancelReason: '1',
      },
    });

    expect(html).toContain('(ACK eeeeeeeeeeeeeeee) — CANCELLED 17 Nov 2026 · reason code 2');
    expect(html).toContain('e-Way Bill: 120034567890124 — CANCELLED · reason code 1');
    expect(html).not.toContain('valid till');
  });

  it("prints the supplier's own e-way number when this workspace generated none", () => {
    const purchase: Voucher = {
      ...voucher,
      type: 'purchase',
      partyName: 'FIXNOW IT SERVICES INDIA PVT LTD',
      ewayBillNo: '123456789012',
    };
    const html = voucherHtml(client, purchase);

    expect(html).toContain('Statutory compliance');
    expect(html).toContain("e-Way Bill: 123456789012 · from the supplier's bill");

    // A bill generated here outranks the number typed off the paper.
    const both = voucherHtml(client, {
      ...purchase,
      ewayBill: {
        number: '120034567890123',
        vehicle: 'TN09AB1234',
        validUntil: '2026-11-19',
        generatedAt: '2026-11-17T10:00:00.000Z',
        distanceKm: 500,
      },
    });
    expect(both).toContain('e-Way Bill: 120034567890123 · Vehicle TN09AB1234');
    expect(both).not.toContain('from the supplier\'s bill');
  });
});

describe('copy counts', () => {
  const html = voucherHtml(client, voucher);

  it('leaves a single copy untouched', () => {
    expect(withCopies(html, 1)).toBe(html);
    expect(withCopies(html, 0)).toBe(html);
  });

  it('repeats the page body once per copy with a page break between them', () => {
    const three = withCopies(html, 3);
    expect(three.match(/<div style="page-break-after: always"><\/div>/g) ?? []).toHaveLength(2);
    expect(three.indexOf('<body')).toBe(html.indexOf('<body'));
    expect(three).toContain('SAL/2026-27/0099');
    expect(three.match(/<body[^>]*>/g) ?? []).toHaveLength(1);
    expect(three.match(/<\/body>/g) ?? []).toHaveLength(1);
    expect(three.endsWith('</html>')).toBe(true);
  });

  it('caps the run at six sheets', () => {
    expect(withCopies(html, 40).match(/<div style="page-break-after: always"><\/div>/g) ?? []).toHaveLength(5);
  });
});
