import { describe, expect, it } from 'vitest';
import type { Voucher } from '@/types/erp';
import { createSeedState } from '@/services/seed';
import { voucherHtml, withCopies } from './print';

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
});

describe('copy counts', () => {
  const html = voucherHtml(client, voucher);

  it('leaves a single copy untouched', () => {
    expect(withCopies(html, 1)).toBe(html);
    expect(withCopies(html, 0)).toBe(html);
  });

  it('repeats the page body once per copy with a page break between them', () => {
    const three = withCopies(html, 3);
    expect(three.match(/page-break-after: always/g) ?? []).toHaveLength(2);
    expect(three.indexOf('<body>')).toBe(html.indexOf('<body>'));
    expect(three).toContain('SAL/2026-27/0099');
    expect(three.match(/<body>/g) ?? []).toHaveLength(1);
    expect(three.match(/<\/body>/g) ?? []).toHaveLength(1);
    expect(three.endsWith('</html>')).toBe(true);
  });

  it('caps the run at six sheets', () => {
    expect(withCopies(html, 40).match(/page-break-after: always/g) ?? []).toHaveLength(5);
  });
});
