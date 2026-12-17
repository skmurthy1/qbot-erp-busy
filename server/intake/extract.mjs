// Text extraction for the intake. PDF and Word never leave this server to be read:
// the text layer is pulled locally, so the feature stays free and works offline.
// A scan has no text layer; it is read by the host's own OCR instead.
import { createRequire } from 'node:module';
import { ocrImage, ocrPdf } from './ocr.mjs';

const require = createRequire(import.meta.url);
// pdf-parse 1.x is CommonJS and its index probes a bundled test file when it thinks
// it is running as the main module; the library entry itself is the safe import.
const pdfParse = require('pdf-parse/lib/pdf-parse.js');
const mammoth = require('mammoth');

const MAX_TEXT_CHARS = 400_000;
// A page with fewer readable characters than this has no usable text layer.
const MIN_TEXT_CHARS = 40;

/**
 * Text plus how it was obtained. PDFs keep their text layer when it exists; scans
 * and images are read by OCR when Tesseract is installed. Anything unreadable comes
 * back empty and `ocr: false`, and the caller offers attach-only.
 */
export async function extractDocument(kind, bytes, ext = 'png') {
  const text = await extractText(kind, bytes);
  if (kind === 'image') {
    const scanned = await ocrImage(bytes, ext);
    if (readable(scanned) > readable(text)) return { text: clip(scanned), ocr: true };
  }
  if (kind === 'pdf' && readable(text) < MIN_TEXT_CHARS) {
    const scanned = await ocrPdf(bytes);
    if (readable(scanned) > readable(text)) return { text: clip(scanned), ocr: true };
  }
  return { text, ocr: false };
}

function readable(value) {
  return String(value ?? '').replace(/\s+/g, '').length;
}

/**
 * Returns the document's plain text. A scanned PDF has no text layer and a damaged
 * file may not parse at all; both come back empty, and the caller offers attach-only
 * instead of pretending it read something.
 */
export async function extractText(kind, bytes) {
  try {
    if (kind === 'pdf') {
      const parsed = await pdfParse(bytes);
      return clip(parsed?.text ?? '');
    }
    if (kind === 'docx') {
      const parsed = await mammoth.extractRawText({ buffer: bytes });
      return clip(parsed?.value ?? '');
    }
    if (kind === 'text') {
      return clip(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
    }
  } catch (error) {
    console.warn('[intake] text extraction failed:', error?.message ?? error);
  }
  return '';
}

function clip(text) {
  return String(text).replace(/\u0000/g, ' ').slice(0, MAX_TEXT_CHARS);
}
