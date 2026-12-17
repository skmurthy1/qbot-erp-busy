// OCR for scans and screenshots. The toolchain is optional: without Tesseract the
// upload still works and falls back to attach-only, so the graceful path is pinned too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extractDocument } from '../intake/extract.mjs';
import { ocrStatus } from '../intake/ocr.mjs';
import { buildProposal } from '../intake/parse.mjs';

test('a plain text file is returned untouched and never marked OCR', async () => {
  const result = await extractDocument('text', Buffer.from('Invoice No: T/1\nTotal 118.00'));
  assert.equal(result.ocr, false);
  assert.match(result.text, /Invoice No: T\/1/);
});

test('an image with no OCR toolchain yields empty text, not a failure', async (t) => {
  const { tesseract } = await ocrStatus();
  if (tesseract) return t.skip('Tesseract is installed; the scanned-invoice test covers this path');
  const result = await extractDocument('image', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.deepEqual(result, { text: '', ocr: false });
});

test('reads an invoice from a screenshot when Tesseract is installed', async (t) => {
  const { tesseract } = await ocrStatus();
  if (!tesseract) return t.skip('Tesseract is not installed here');
  const page = await readFile(new URL('../../.tmp/intake-proof/test-pdf-page.png', import.meta.url));
  const result = await extractDocument('image', page);
  assert.equal(result.ocr, true);
  assert.match(result.text, /BILLED\s+TO/i);
  assert.match(result.text, /53,?100/);
});

test('an OCR reading of the sample scan fills the invoice fields', async (t) => {
  const { tesseract } = await ocrStatus();
  if (!tesseract) return t.skip('Tesseract is not installed here');
  const page = await readFile(new URL('../../.tmp/intake-proof/test-pdf-page.png', import.meta.url));
  const { text, ocr } = await extractDocument('image', page);
  const proposal = buildProposal({
    text,
    fileName: 'test.pdf',
    typeHint: 'sales',
    ownGstin: '29AOYPM2785A2ZD',
    ownName: 'NEXORA SOFTWARES',
    ocr,
  });
  assert.equal(proposal.partyName, 'Deccan Retail Ventures');
  assert.equal(proposal.partyGstin, '29AABCD1234E1Z5');
  assert.equal(proposal.date, '2026-12-10');
  assert.equal(proposal.taxable, 45000);
  assert.equal(proposal.amount, 53100);
  assert.equal(proposal.confidence, 'medium');
});
