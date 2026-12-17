import { describe, expect, it } from 'vitest';
import { createSeedState } from '@/services/seed';
import { reducer } from '@/state/reducer';
import type { ISODate } from '@/types/admin';
import type { PrintTemplate, Voucher } from '@/types/erp';
import { resolveCopies, voucherHtml } from './print';
import {
  COPIES_MAX,
  DEFAULT_ACCENT,
  DEFAULT_LAYOUT,
  MARGIN_MAX,
  MARGIN_MIN,
  conditionalsUsed,
  defaultPrintTemplates,
  duplicatePrintTemplate,
  newPrintTemplate,
  normalizePrintTemplate,
  pickPrintTemplate,
  printContext,
  resolveTemplate,
  rupeeInWords,
  templateErrors,
  templateProblem,
  unknownTokens,
  voucherPrintExtras,
} from './printTemplates';
import { defaultInvoicePrintSettings } from './printSettings';

const client = createSeedState('2026-11-17').clients[0];

/** Rich enough to exercise every block a sheet can switch on. */
const voucher: Voucher = {
  id: 'vch-tpl',
  clientId: client.id,
  number: 'SAL/2026-27/0100',
  type: 'sales',
  date: '2026-11-17' as ISODate,
  partyName: 'Mehta Garments',
  partyGstin: '27AABCM1234K1Z8',
  narration: 'Against work order MGR-44',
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
  paymentMode: 'bank',
  cheque: { number: '044128', date: '2026-11-20' as ISODate },
  einvoice: {
    irn: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2',
    ackNumber: '18110001234567',
    generatedAt: '2026-11-17T09:02:00.000Z',
  },
  ewayBill: {
    number: '321654321098',
    vehicle: 'MH12AB1234',
    validUntil: '2026-11-19' as ISODate,
    generatedAt: '2026-11-17T09:03:00.000Z',
  },
};

function sheet(patch: Partial<PrintTemplate> = {}): PrintTemplate {
  return normalizePrintTemplate({ ...newPrintTemplate('Test sheet'), ...patch });
}

describe('resolveTemplate', () => {
  it('substitutes the placeholders a firm can see', () => {
    const ctx = printContext(client, voucher, null, { bank: { accountNo: '50210', ifsc: 'HDFC0001' } });
    expect(resolveTemplate('{company_name} · {voucher_no} · A/c {bank_account}', ctx)).toBe(
      `${client.businessName} · SAL/2026-27/0100 · A/c 50210`,
    );
  });

  it('leaves a token it has no value for, so the designer can report it', () => {
    const ctx = printContext(client, voucher);
    expect(resolveTemplate('Ref {order_number}', ctx)).toBe('Ref {order_number}');
    expect(unknownTokens('Ref {order_number}')).toEqual(['order_number']);
    expect(unknownTokens('Ref {voucher_no}', '{#cheque}{cheque_no}{/cheque}')).toEqual([]);
  });

  it('keeps a conditional block only when the voucher carries the fact', () => {
    const text = '{#cheque}Paid by cheque {cheque_no}.{/cheque}{#rcm}Under reverse charge.{/rcm}';
    expect(resolveTemplate(text, printContext(client, voucher))).toBe('Paid by cheque 044128.');
    expect(resolveTemplate(text, printContext(client, { ...voucher, cheque: undefined }))).toBe('');
  });

  it('closes a block by name, and treats the name without case', () => {
    const ctx = printContext(client, { ...voucher, rcm: true });
    // The closing tag has to name the same condition, so this one is never closed at all.
    expect(resolveTemplate('{#rcm}kept{/cheque}', ctx)).toBe('{#rcm}kept{/cheque}');
    expect(resolveTemplate('{#RCM}kept{/Rcm}', ctx)).toBe('kept');
  });

  it('reads the layout switches too, not only the facts on the voucher', () => {
    const ctx = printContext(client, voucher, sheet({ flags: { ...DEFAULT_LAYOUT, hsn: false } }));
    expect(resolveTemplate('{#hsn}HSN shown{/hsn}{#quantity}Qty shown{/quantity}', ctx)).toBe('Qty shown');
  });
});

describe('rupeeInWords', () => {
  it('groups Indian digits, not thousands', () => {
    expect(rupeeInWords(5900)).toBe('Five Thousand Nine Hundred Rupees Only');
    expect(rupeeInWords(100000)).toBe('One Lakh Rupees Only');
    expect(rupeeInWords(12345678)).toBe(
      'One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Rupees Only',
    );
  });

  it('carries paise and never invents a negative', () => {
    expect(rupeeInWords(1050.75)).toBe('One Thousand Fifty Rupees and Seventy Five Paise Only');
    expect(rupeeInWords(0)).toBe('Zero Rupees Only');
    expect(rupeeInWords(-500)).toBe('Five Hundred Rupees Only');
  });
});

describe('template validation', () => {
  it('accepts every sheet that ships with the company', () => {
    defaultPrintTemplates().forEach((template) => {
      expect(templateErrors(template)).toEqual([]);
    });
  });

  it('refuses a block that is never closed and a condition that does not exist', () => {
    expect(templateProblem(sheet({ footer: '{#cheque}no end' }))).toContain('matching {/condition}');
    expect(templateProblem(sheet({ footer: '{#wholesale}x{/wholesale}' }))).toContain('{#wholesale}');
  });

  it('refuses a nameless sheet and values the renderer cannot use', () => {
    const raw: PrintTemplate = {
      ...newPrintTemplate('Raw'),
      name: '',
      accent: 'crimson',
      marginMm: MARGIN_MAX + 40,
      copies: COPIES_MAX + 5,
    };
    const errors = templateErrors(raw);
    expect(errors).toHaveLength(4);
    expect(errors.join(' ')).toContain('needs a name');
    expect(errors.join(' ')).toContain('hex value');
    expect(errors.join(' ')).toContain(`between ${MARGIN_MIN} and ${MARGIN_MAX} mm`);
    expect(errors.join(' ')).toContain(`between 1 and ${COPIES_MAX}`);
  });

  it('lists the conditions a sheet used, in the order it wrote them', () => {
    expect(
      conditionalsUsed('{#interstate}a{/interstate} {#cheque}b{/cheque} {#interstate}c{/interstate}'),
    ).toEqual(['interstate', 'cheque']);
  });
});

describe('normalisation and selection', () => {
  it('fills a flag a stored sheet predates and clamps what is out of range', () => {
    const raw = {
      id: 'tpl-old',
      name: 'Old sheet',
      types: ['sales'],
      flags: { hsn: true },
      paper: 'Letter',
      marginMm: 999,
      accent: 'nope',
      copies: 40,
    } as unknown as Partial<PrintTemplate>;
    const done = normalizePrintTemplate(raw);
    expect(done.flags.quantity).toBe(true);
    expect(done.paper).toBe('A4');
    expect(done.marginMm).toBe(MARGIN_MAX);
    expect(done.accent).toBe(DEFAULT_ACCENT);
    expect(done.copies).toBe(COPIES_MAX);
    expect(templateErrors(done)).toEqual([]);
    expect(normalizePrintTemplate({ ...raw, marginMm: 2 }).marginMm).toBe(MARGIN_MIN);
  });

  it('prefers a firm sheet, then the built-in that names the type, then the catch-all', () => {
    const firm = sheet({ id: 'tpl-firm', name: 'Firm sales', types: ['sales'] });
    const templates = [...defaultPrintTemplates(), firm];
    expect(pickPrintTemplate(templates, 'sales')?.name).toBe('Firm sales');
    expect(pickPrintTemplate(templates, 'journal')?.name).toBe('Standard tax invoice');
    expect(pickPrintTemplate(templates, 'payment')?.name).toBe('Payment / receipt advice');
    expect(pickPrintTemplate(templates, 'quotation')?.name).toBe('Order copy (no tax)');
    expect(pickPrintTemplate([], 'sales')).toBeNull();
    expect(pickPrintTemplate(undefined, 'sales')).toBeNull();
  });

  it('ships a standard sheet identical to the layout the app has always printed', () => {
    const [standard] = defaultPrintTemplates();
    expect(standard.flags).toEqual(DEFAULT_LAYOUT);
    expect(standard.builtIn).toBe(true);
  });

  it('copies a sheet without inheriting its identity or its built-in guard', () => {
    const original = defaultPrintTemplates()[0];
    const copy = duplicatePrintTemplate(original);
    expect(copy.id).not.toBe(original.id);
    expect(copy.builtIn).toBe(false);
    expect(copy.name).toBe('Standard tax invoice (copy)');
    expect(copy.flags).toEqual(original.flags);
  });
});

describe('the printed sheet', () => {
  it('prints with no template exactly the columns it always printed', () => {
    const plain = voucherHtml(client, voucher);
    expect(plain).toContain(
      '<th>Item / ledger</th><th>HSN / SAC</th><th class="num">Qty</th><th class="num">Rate</th>',
    );
    expect(plain).toContain(
      '<tr><td>Consulting services</td><td class="mono">9983</td><td class="num">1 Nos</td>',
    );
    expect(plain).toContain('Against work order MGR-44');
    expect(plain).toContain('Statutory compliance');
    expect(plain).toContain('IRN: a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2 · ACK No: 18110001234567');
    expect(plain).toContain('e-Way Bill: 321654321098 · Vehicle MH12AB1234');
    expect(plain).toContain('Amount in words');
    expect(plain).toContain('ORIGINAL FOR Mehta Garments');
    expect(plain).toContain('@page { size: A4; margin: 16mm; }');
  });

  it('drops a switched-off column from the header and the rows together', () => {
    const html = voucherHtml(
      client,
      voucher,
      sheet({ flags: { ...DEFAULT_LAYOUT, hsn: false, rate: false } }),
    );
    expect(html).not.toContain('HSN / SAC');
    expect(html).not.toContain('<th class="num">Rate</th>');
    expect(html).toContain('<th>Item / ledger</th><th class="num">Qty</th><th class="num">GST</th>');
    // four header cells, and each line row still carries four cells
    expect(html.match(/<th[ >]/g)).toHaveLength(4);
    expect(html).toContain(
      '<tr><td>Consulting services</td><td class="num">1 Nos</td><td class="num">18%</td><td class="num">₹5,000.00</td></tr>',
    );
  });

  it('hides the narration, the tax breakup and the compliance note when the sheet says so', () => {
    const html = voucherHtml(
      client,
      voucher,
      sheet({ flags: { ...DEFAULT_LAYOUT, narration: false, taxBreakup: false, compliance: false } }),
    );
    expect(html).not.toContain('Against work order MGR-44');
    expect(html).not.toContain('<td>CGST</td>');
    expect(html).not.toContain('Statutory compliance');
    expect(html).toContain('<td>Total</td>');
  });

  it('adds the blocks a firm switches on and writes its own text', () => {
    const html = voucherHtml(
      client,
      voucher,
      sheet({
        heading: 'TAX INVOICE UNDER GST',
        footer: 'Thank you {party_name}.{#cheque} Cheque {cheque_no}.{/cheque}',
        flags: { ...DEFAULT_LAYOUT, amountInWords: true, originalFor: true },
        accent: '#0055aa',
        paper: 'A5',
        marginMm: 10,
      }),
      { bank: { bankName: 'HDFC Bank', accountNo: '50210', ifsc: 'HDFC0001234' } },
    );
    expect(html).toContain('<p class="strap-line">TAX INVOICE UNDER GST</p>');
    expect(html).toContain('Thank you Mehta Garments. Cheque 044128.');
    expect(html).toContain('<strong>Amount in words:</strong> Five Thousand Nine Hundred Rupees Only');
    expect(html).toContain('ORIGINAL FOR Mehta Garments');
    expect(html).toContain('@page { size: A5; margin: 10mm; }');
    expect(html).toContain('color: #0055aa');
    expect(html).toContain('Bank details');
  });

  it('prints the bank block only when the company has an account on a ledger', () => {
    const withBank = sheet({ flags: { ...DEFAULT_LAYOUT, bankDetails: true } });
    expect(
      voucherHtml(client, voucher, withBank, { bank: { accountNo: '50210', ifsc: 'HDFC0001234' } }),
    ).toContain('<strong>Bank details</strong><br/>A/c 50210 · IFSC HDFC0001234');
    expect(voucherHtml(client, voucher, withBank)).not.toContain('Bank details');
  });

  it('lets the operator override the copy count, and the sheet decide at the default', () => {
    const two = sheet({ copies: 2 });
    expect(resolveCopies(1, two)).toBe(2);
    expect(resolveCopies(4, two)).toBe(4);
    expect(resolveCopies(1, null)).toBe(1);
  });
});

describe('reducer', () => {
  const state = createSeedState('2026-11-25');
  const clientId = state.clients[0].id;
  const datasetOf = (next: typeof state) => next.erpData[clientId];

  it('ships the built-in sheets with the company', () => {
    expect(datasetOf(state).printTemplates.map((row) => row.id).sort()).toEqual([
      'tpl-advice',
      'tpl-order',
      'tpl-retail',
      'tpl-standard',
    ]);
  });

  it('saves a sound sheet and audits it', () => {
    const template = sheet({ id: 'tpl-new', name: 'Site bill', types: ['sales'], heading: 'FOR {party_name}' });
    const next = reducer(state, { type: 'print/save', clientId, template, actor: 'Owner' });
    const held = datasetOf(next).printTemplates.find((row) => row.id === 'tpl-new');
    expect(held?.name).toBe('Site bill');
    expect(datasetOf(next).audit[0].action).toBe('Print template created');
    expect(datasetOf(next).audit[0].detail).toContain('sales · A4 · 1 copy');
    expect(datasetOf(next).printTemplates).toHaveLength(datasetOf(state).printTemplates.length + 1);
  });

  it('refuses a sheet the renderer cannot resolve, leaving the state untouched', () => {
    const broken = sheet({ id: 'tpl-bad', footer: '{#nonsense}x{/nonsense}' });
    expect(reducer(state, { type: 'print/save', clientId, template: broken, actor: 'Owner' })).toBe(state);
  });

  it('keeps a built-in sheet when a firm asks to delete it', () => {
    expect(reducer(state, { type: 'print/delete', clientId, templateId: 'tpl-standard', actor: 'Owner' })).toBe(
      state,
    );
    expect(reducer(state, { type: 'print/delete', clientId, templateId: 'tpl-missing', actor: 'Owner' })).toBe(
      state,
    );
  });

  it('deletes a sheet the firm wrote itself', () => {
    const saved = reducer(state, { type: 'print/save', clientId, template: sheet({ id: 'tpl-temp', name: 'Temp' }), actor: 'Owner' });
    const gone = reducer(saved, { type: 'print/delete', clientId, templateId: 'tpl-temp', actor: 'Owner' });
    expect(datasetOf(gone).printTemplates.some((row) => row.id === 'tpl-temp')).toBe(false);
    expect(datasetOf(gone).audit[0].action).toBe('Print template deleted');
  });

  it('keeps a sheet built-in when the payload claims otherwise', () => {
    const smuggled = { ...defaultPrintTemplates()[0], builtIn: false, name: 'Standard tax invoice' };
    const next = reducer(state, { type: 'print/save', clientId, template: smuggled, actor: 'Owner' });
    expect(datasetOf(next).printTemplates.find((row) => row.id === 'tpl-standard')?.builtIn).toBe(true);
    expect(datasetOf(next).audit[0].action).toBe('Print template amended');
  });

  it('duplicates a built-in into a sheet the firm can edit', () => {
    const next = reducer(state, { type: 'print/duplicate', clientId, templateId: 'tpl-retail', actor: 'Owner' });
    const copy = datasetOf(next).printTemplates[0];
    expect(copy.name).toBe('Retail bill (copy)');
    expect(copy.builtIn).toBe(false);
    expect(datasetOf(next).audit[0].action).toBe('Print template duplicated');
    expect(
      reducer(next, { type: 'print/delete', clientId, templateId: copy.id, actor: 'Owner' }).erpData[clientId]
        .printTemplates.length,
    ).toBe(datasetOf(state).printTemplates.length);
  });
});

describe('the party address read from the bill', () => {
  it('prints the address read from the uploaded bill when the party ledger has none', () => {
    const state = createSeedState('2026-12-13');
    const firm = state.clients[0];
    const dataset = state.erpData[firm.id];
    const bill: Voucher = {
      ...voucher,
      partyName: 'Enlivening Technologies Private Limited',
      partyGstin: '29AADCE7184P1ZT',
      partyAddress:
        '14/3A, 1A4, 4th Floor, Balarajs Arcade\nWhitefield Road, Opp: Brigade\nCosmopolis, Whitefield, Bengaluru',
    };
    const extras = voucherPrintExtras(dataset, firm, bill);
    expect(extras.billingAddress).toContain('Balarajs Arcade');
    const html = voucherHtml(firm, bill, null, extras, {
      ...defaultInvoicePrintSettings(),
      layout: 'letter',
    });
    expect(html).toContain('Balarajs Arcade');
    expect(html).toContain('Cosmopolis, Whitefield, Bengaluru');
  });
});

describe('the party address on the GST sheet', () => {
  it('prints the address under the party name without switching on the billing/shipping split', () => {
    const html = voucherHtml(client, voucher, null, {
      billingAddress: '14/3A, 1A4, 4th Floor, Balarajs Arcade\nWhitefield Road, Opp: Brigade',
    });
    expect(html).toContain('Balarajs Arcade');
  });
});
