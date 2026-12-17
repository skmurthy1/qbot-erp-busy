/**
 * P-218 — the invoice as a PDF file.
 *
 * The sheet the firm already prints (the BUSY-style letter, or whatever layout the
 * workspace saved) is rasterised from the same renderer the print path uses, so the
 * PDF a client receives and the paper copy cannot drift apart. The rasteriser and the
 * PDF writer are loaded on demand: a workspace that never shares pays nothing for them.
 */

import type { TenantClient } from '@/types/admin';
import type { ErpDataset, Voucher } from '@/types/erp';
import { pickPrintTemplate, voucherPrintExtras } from './printTemplates';
import { normalizeInvoicePrintSettings } from './printSettings';
import { voucherHtml } from './print';
import { VOUCHER_META } from './constants';
import { waShareLink } from './whatsapp';

export interface InvoicePdf {
  blob: Blob;
  fileName: string;
}

const RASTER_SCALE = 2.5;

/** Paper sizes a template can name, in millimetres. */
const PAPER_MM: Record<string, [number, number]> = {
  a3: [297, 420],
  a4: [210, 297],
  a5: [148, 210],
  a6: [105, 148],
  letter: [215.9, 279.4],
  legal: [215.9, 355.6],
};

export interface PageSpec {
  widthMm: number;
  heightMm: number | 'auto';
  topMm: number;
  rightMm: number;
  bottomMm: number;
  leftMm: number;
}

function lengthMm(raw: string): number | null {
  const match = raw.trim().match(/^(-?[\d.]+)\s*(mm|cm|in|pt|px)?$/i);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  switch ((match[2] ?? 'mm').toLowerCase()) {
    case 'cm':
      return value * 10;
    case 'in':
      return value * 25.4;
    case 'pt':
      return value * (25.4 / 72);
    case 'px':
      return value * (25.4 / 96);
    default:
      return value;
  }
}

/**
 * The geometry the print sheet was laid out for, read from its own `@page` rule.
 * The sheet is the printable content box, so the PDF must place it inside the
 * same margins instead of stretching it to the paper edge.
 */
export function parsePageSpec(html: string): PageSpec {
  const rule = html.match(/@page\s*\{([^}]*)\}/i)?.[1] ?? '';
  const sizeRaw = rule.match(/(?:^|;)\s*size\s*:\s*([^;]+)/i)?.[1]?.trim() ?? '';
  const marginRaw = rule.match(/(?:^|;)\s*margin\s*:\s*([^;]+)/i)?.[1]?.trim() ?? '0';

  let widthMm = 210;
  let heightMm: number | 'auto' = 297;
  const landscape = /\blandscape\b/i.test(sizeRaw);
  const words = sizeRaw.replace(/\b(portrait|landscape)\b/gi, '').trim().split(/\s+/);
  const named = PAPER_MM[(words[0] ?? '').toLowerCase()];
  if (named) {
    [widthMm, heightMm] = landscape ? [named[1], named[0]] : named;
  } else if (words.length === 2 && /^auto$/i.test(words[1])) {
    widthMm = lengthMm(words[0]) ?? widthMm;
    heightMm = 'auto';
  }

  let topMm = 0;
  let rightMm = 0;
  let bottomMm = 0;
  let leftMm = 0;
  const sides = marginRaw.split(/\s+/).map(lengthMm);
  if (sides.length >= 1 && sides.length <= 4 && sides.every((side) => side !== null)) {
    const [top, right, bottom, left] = sides as number[];
    topMm = top;
    rightMm = right ?? top;
    bottomMm = bottom ?? top;
    leftMm = left ?? right ?? top;
  }

  return { widthMm, heightMm, topMm, rightMm, bottomMm, leftMm };
}

function cleanFilePart(value: string): string {
  return value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `NEXORA SOFTWARES - Sales 88.pdf` — recognisable in the client's chat list. */
export function invoicePdfName(client: TenantClient, voucher: Voucher): string {
  const label = VOUCHER_META[voucher.type]?.label || 'Voucher';
  return `${cleanFilePart(client.businessName || 'Invoice')} - ${cleanFilePart(`${label} ${voucher.number}`)}.pdf`;
}

/** Whether this browser can hand a file to the OS share sheet (WhatsApp on phones). */
export function canSharePdfFiles(): boolean {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof navigator.canShare !== 'function'
  ) {
    return false;
  }
  try {
    return navigator.canShare({
      files: [new File([new Blob()], 'invoice.pdf', { type: 'application/pdf' })],
    });
  } catch {
    return false;
  }
}

function waitForFrame(frame: HTMLIFrameElement, html: string): Promise<Document> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error('The invoice sheet did not render.')),
      15000,
    );
    // about:blank fires a load of its own; only a frame with the written sheet counts.
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument;
      if (doc?.body?.children.length) {
        window.clearTimeout(timer);
        resolve(doc);
      }
    });
    frame.srcdoc = html;
  });
}

async function imagesReady(doc: Document): Promise<void> {
  await Promise.all(
    Array.from(doc.images).map((image) =>
      image.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            image.addEventListener('load', () => resolve(), { once: true });
            image.addEventListener('error', () => resolve(), { once: true });
          }),
    ),
  );
  await doc.fonts?.ready;
}

/**
 * html2canvas measures its font baseline with a probe it appends to the host
 * page, so the app's global rules (the base line-height and the img reset)
 * shift every string in the raster ~5px below its box. The sheet document has
 * neither rule, and `@page` output never sees them; normalise the probe while
 * the raster runs so the PDF matches the printed sheet.
 */
const METRICS_GUARD = `
div[style*="visibility: hidden"][style*="white-space: nowrap"] { line-height: normal !important; }
div[style*="visibility: hidden"][style*="white-space: nowrap"] img { display: inline !important; }
`;

async function withMetricsGuard<T>(task: () => Promise<T>): Promise<T> {
  const style = document.createElement('style');
  style.textContent = METRICS_GUARD;
  document.head.appendChild(style);
  try {
    return await task();
  } finally {
    style.remove();
  }
}

export async function buildInvoicePdf(
  dataset: ErpDataset,
  client: TenantClient,
  voucher: Voucher,
): Promise<InvoicePdf> {
  const settings = normalizeInvoicePrintSettings(dataset.invoicePrint);
  const template = pickPrintTemplate(dataset.printTemplates, voucher.type);
  const extras = voucherPrintExtras(dataset, client, voucher);
  const html = voucherHtml(client, voucher, template, extras, settings);
  const spec = parsePageSpec(html);
  const contentW = spec.widthMm - spec.leftMm - spec.rightMm;

  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // Lay the sheet out at its printed content width, not the viewport's.
  const frameWidthPx = Math.max(1, Math.round((contentW * 96) / 25.4));
  frame.style.cssText = `position:fixed;left:-12000px;top:0;width:${frameWidthPx}px;height:1500px;border:0;visibility:hidden;`;
  document.body.appendChild(frame);

  try {
    const [doc, { default: html2canvas }, { jsPDF }] = await Promise.all([
      waitForFrame(frame, html),
      import('html2canvas'),
      import('jspdf'),
    ]);
    await imagesReady(doc);

    const sheets = Array.from(doc.querySelectorAll<HTMLElement>('body > section, body > .sheet'));
    const targets = sheets.length ? sheets : [doc.body];

    const canvases: HTMLCanvasElement[] = [];
    await withMetricsGuard(async () => {
      for (const target of targets) {
        const canvas = await html2canvas(target, {
          scale: RASTER_SCALE,
          useCORS: true,
          backgroundColor: '#ffffff',
          logging: false,
        });
        if (canvas.width && canvas.height) canvases.push(canvas);
      }
    });
    if (!canvases.length) throw new Error('The invoice sheet rendered empty.');

    const imageW = contentW;
    const ratioMm = (canvas: HTMLCanvasElement) => (canvas.height / canvas.width) * imageW;
    const pageH =
      spec.heightMm === 'auto'
        ? spec.topMm + ratioMm(canvases[0]) + spec.bottomMm
        : spec.heightMm;
    const contentH =
      spec.heightMm === 'auto' ? ratioMm(canvases[0]) : pageH - spec.topMm - spec.bottomMm;

    const pdf = new jsPDF({
      unit: 'mm',
      format: [spec.widthMm, pageH],
      orientation: 'portrait',
      compress: true,
    });

    let pages = 0;
    for (const canvas of canvases) {
      const imageH = ratioMm(canvas);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      let offset = 0;
      do {
        // Page 1 is the document's own first page; every later slice or sheet is added.
        if (pages > 0) pdf.addPage([spec.widthMm, pageH]);
        // The slice is dropped into the paper's content box, exactly where print puts it.
        pdf.addImage(dataUrl, 'JPEG', spec.leftMm, spec.topMm - offset, imageW, imageH);
        pages += 1;
        offset += contentH;
      } while (contentH > 1 && offset < imageH - 0.5);
    }

    const blob = pdf.output('blob');
    return { blob, fileName: invoicePdfName(client, voucher) };
  } catch (error) {
    console.error('[invoice-pdf] failed', error);
    throw error;
  } finally {
    frame.remove();
  }
}

export function savePdfFile(pdf: InvoicePdf): void {
  const url = URL.createObjectURL(pdf.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = pdf.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export type WhatsAppDelivery = 'shared' | 'cancelled' | 'downloaded' | 'blocked';

/**
 * Hand the invoice to the party's WhatsApp.
 *
 * Where the browser can share files (WhatsApp on a phone), the PDF goes into the OS
 * share sheet with the message and the operator picks WhatsApp. A desktop browser
 * cannot push a file into WhatsApp, so there the chat is opened with the message and
 * the PDF is downloaded; the file is one attach away.
 */
export async function deliverInvoiceOnWhatsApp(
  dataset: ErpDataset,
  client: TenantClient,
  voucher: Voucher,
  message: string,
  phone: string | null | undefined,
): Promise<WhatsAppDelivery> {
  const shareLink = waShareLink(phone, message);
  const canShare = canSharePdfFiles();
  // Opened before any await so the popup still belongs to the click.
  const chat = canShare ? null : window.open(shareLink, '_blank', 'noopener');

  const pdf = await buildInvoicePdf(dataset, client, voucher);

  if (canShare) {
    const file = new File([pdf.blob], pdf.fileName, { type: 'application/pdf' });
    try {
      await navigator.share({ files: [file], text: message });
      return 'shared';
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return 'cancelled';
    }
  }

  savePdfFile(pdf);
  if (chat) return 'downloaded';
  return window.open(shareLink, '_blank', 'noopener') ? 'downloaded' : 'blocked';
}
