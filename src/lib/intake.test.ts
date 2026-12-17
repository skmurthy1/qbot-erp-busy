import { describe, expect, it } from 'vitest';
import { intakeItemStatus, readFailureMessage, type IntakeProposal } from './intake';

function proposal(overrides: Partial<IntakeProposal>): Pick<IntakeProposal, 'attachmentOnly' | 'confidence' | 'ocr'> {
  return { attachmentOnly: false, confidence: 'high', ...overrides };
}

describe('intakeItemStatus', () => {
  it('sends an OCR reading to review even when several fields were found', () => {
    expect(intakeItemStatus(proposal({ ocr: true }), false)).toBe('needs_review');
  });

  it('lets a clean text-layer reading go straight to review as ready', () => {
    expect(intakeItemStatus(proposal({}), false)).toBe('ready');
  });

  it('sends a low-confidence reading to review', () => {
    expect(intakeItemStatus(proposal({ confidence: 'low' }), false)).toBe('needs_review');
  });

  it('never offers row review on a hand-entered voucher type', () => {
    expect(intakeItemStatus(proposal({ ocr: true }), true)).toBe('attach_only');
  });
});

describe('readFailureMessage', () => {
  it('explains a OneDrive file that is only in the cloud', () => {
    const message = readFailureMessage({ name: 'NotReadableError' });
    expect(message).toMatch(/OneDrive/i);
    expect(message).toMatch(/Always keep on this device/i);
    expect(message).toMatch(/retry/i);
  });

  it('keeps a plain explanation for any other read failure', () => {
    expect(readFailureMessage({ name: 'Error' })).toMatch(/could not be read on this device/i);
  });
});
