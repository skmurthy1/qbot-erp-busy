import { describe, expect, it } from 'vitest';
import { createSeedState } from '@/services/seed';
import {
  EMPTY_TOGGLES,
  MAX_LOGO_BYTES,
  datasetInvoicePrint,
  defaultInvoicePrintSettings,
  invoiceHeading,
  layoutName,
  normalizeInvoicePrintSettings,
  resolveInvoicePrint,
} from './printSettings';

const seed = createSeedState('2026-11-17');
const client = seed.clients[0];
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('normalizeInvoicePrintSettings', () => {
  it('returns the defaults for a workspace that has never saved settings', () => {
    const settings = normalizeInvoicePrintSettings(undefined);

    expect(settings).toEqual(defaultInvoicePrintSettings());
    expect(settings.layout).toBe('gst');
    expect(settings.headingMode).toBe('auto');
    expect(settings.toggles.outerBox).toBe(true);
    expect(settings.logo.enabled).toBe(false);
  });

  it('refuses values outside the pickers and clamps logo dimensions', () => {
    const settings = normalizeInvoicePrintSettings({
      layout: 'poster' as never,
      headingMode: 'shout' as never,
      bodyMode: 'manual' as never,
      taxType: 'vat' as never,
      logo: {
        enabled: true,
        dataUrl: 'javascript:alert(1)',
        widthMm: 500,
        heightMm: 1,
        position: 'diagonal' as never,
        printType: 'watermark' as never,
      },
    });

    expect(settings.layout).toBe('gst');
    expect(settings.headingMode).toBe('auto');
    expect(settings.bodyMode).toBe('automatic');
    expect(settings.taxType).toBe('gst');
    expect(settings.logo.enabled).toBe(true);
    expect(settings.logo.dataUrl).toBe('');
    expect(settings.logo.widthMm).toBe(80);
    expect(settings.logo.heightMm).toBe(6);
    expect(settings.logo.position).toBe('left');
    expect(settings.logo.printType).toBe('both');
  });

  it('keeps a real image data URL and every toggle it was given', () => {
    const settings = normalizeInvoicePrintSettings({
      layout: 'retail',
      headingMode: 'custom',
      customHeading: 'CASH MEMO',
      logo: { enabled: true, dataUrl: PNG, widthMm: 30, heightMm: 18, position: 'center', printType: 'logo' },
      toggles: { ...EMPTY_TOGGLES, pageNo: true, narration: false },
    });

    expect(settings.layout).toBe('retail');
    expect(settings.customHeading).toBe('CASH MEMO');
    expect(settings.logo.dataUrl).toBe(PNG);
    expect(settings.logo.widthMm).toBe(30);
    expect(settings.logo.position).toBe('center');
    expect(settings.logo.printType).toBe('logo');
    expect(settings.toggles.pageNo).toBe(true);
    expect(settings.toggles.narration).toBe(false);
    expect(settings.toggles.outerBox).toBe(true);
  });

  it('caps the logo at the documented upload size', () => {
    expect(MAX_LOGO_BYTES).toBe(150 * 1024);
  });
});

describe('resolveInvoicePrint', () => {
  it('fills company details from the workspace when the firm left them blank', () => {
    const resolved = resolveInvoicePrint(undefined, client, {
      address: 'Plot 14, MIDC, Pune',
      bank: { bankName: 'HDFC Bank', accountNo: '50210', ifsc: 'HDFC0001234' },
    });

    expect(resolved.companyName).toBe(client.businessName);
    expect(resolved.companyGstin).toBe(client.gstin);
    expect(resolved.companyAddress).toBe('Plot 14, MIDC, Pune');
    expect(resolved.bankDetails).toBe('HDFC Bank · A/c 50210 · IFSC HDFC0001234');
    expect(resolved.signatory).toBe(`For ${client.businessName}`);
  });

  it('keeps the firm’s own answers over the workspace defaults', () => {
    const resolved = resolveInvoicePrint(
      {
        ...defaultInvoicePrintSettings(),
        companyName: 'Mehta Texprint LLP',
        companyGstin: '27AAPFU0939F1ZV',
        bankDetails: 'ICICI · A/c 9911',
        signatory: 'R. Mehta',
      },
      client,
    );

    expect(resolved.companyName).toBe('Mehta Texprint LLP');
    expect(resolved.companyGstin).toBe('27AAPFU0939F1ZV');
    expect(resolved.bankDetails).toBe('ICICI · A/c 9911');
    expect(resolved.signatory).toBe('R. Mehta');
  });

  it('fills the company PAN from the profile when the firm left it blank', () => {
    const withPan = { ...client, pan: 'AAPFU0939F' };

    expect(resolveInvoicePrint(undefined, withPan).companyPan).toBe('AAPFU0939F');
    expect(
      resolveInvoicePrint({ ...defaultInvoicePrintSettings(), companyPan: 'AAAPL1234C' }, withPan).companyPan,
    ).toBe('AAAPL1234C');
  });
});

describe('datasetInvoicePrint', () => {
  it('prints the address saved on the company profile when print settings are blank', () => {
    const withProfile = {
      ...client,
      address: 'Plot 14, MIDC',
      addressLine2: 'Bhagya Nagar',
      city: 'Pune',
      stateCode: '27',
      pincode: '411001',
    };
    const resolved = datasetInvoicePrint(seed.erpData[client.id], withProfile);

    expect(resolved.companyAddress).toBe('Plot 14, MIDC, Bhagya Nagar, Pune, Maharashtra 411001');
  });

  it('keeps the address the firm typed in print settings over the profile', () => {
    const dataset = {
      ...seed.erpData[client.id],
      invoicePrint: { ...defaultInvoicePrintSettings(), companyAddress: 'Typed in print settings' },
    };
    const resolved = datasetInvoicePrint(dataset, { ...client, address: 'Plot 14, MIDC', stateCode: '27' });

    expect(resolved.companyAddress).toBe('Typed in print settings');
  });
});

describe('invoiceHeading', () => {
  const base = defaultInvoicePrintSettings();

  it('auto names a registered sale a tax invoice and an unregistered one a bill of supply', () => {
    expect(invoiceHeading(base, 'sales', true)).toBe('TAX INVOICE');
    expect(invoiceHeading(base, 'sales', false)).toBe('BILL OF SUPPLY');
    expect(invoiceHeading(base, 'receipt', true)).toBe('RECEIPT');
  });

  it('honours the other heading modes literally', () => {
    expect(invoiceHeading({ ...base, headingMode: 'custom', customHeading: 'CASH MEMO' }, 'sales', true)).toBe('CASH MEMO');
    expect(invoiceHeading({ ...base, headingMode: 'sale-type' }, 'sales', true)).toBe('SALES');
    expect(invoiceHeading({ ...base, headingMode: 'none' }, 'sales', true)).toBe('');
  });
});

describe('layoutName', () => {
  it('names the three sheets the picker offers', () => {
    expect(layoutName('gst')).toBe('GST tax invoice');
    expect(layoutName('retail')).toBe('Retail / thermal');
    expect(layoutName('classic')).toBe('Simple A5 / classic');
  });
});
