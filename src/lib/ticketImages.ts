/**
 * Screenshots attached to support tickets. The browser shrinks each picture to a small
 * JPEG data URL before it lands in the ticket message, because the whole workspace
 * document syncs to the cloud and lives inside the browser's ~5 MB localStorage budget.
 */
import type { TicketAttachment } from '@/types/support';
import { uid } from './id';

export const MAX_TICKET_IMAGES = 2;
export const MAX_TICKET_IMAGE_EDGE = 1600;
/** Characters of the finished `data:` URL, roughly 180 KB of JPEG bytes. */
export const MAX_TICKET_IMAGE_CHARS = 240_000;
export const TICKET_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const JPEG_QUALITIES = [0.82, 0.7, 0.58, 0.46, 0.36, 0.28] as const;

export class TicketImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TicketImageError';
  }
}

export function isAllowedTicketImageType(type: string): boolean {
  return (TICKET_IMAGE_TYPES as readonly string[]).includes(type);
}

export function fitWithin(
  width: number,
  height: number,
  maxEdge: number = MAX_TICKET_IMAGE_EDGE,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** First JPEG quality whose data URL fits the cap, or null when none is small enough. */
export function bestJpegQuality(
  draw: (quality: number) => string,
  qualities: readonly number[] = JPEG_QUALITIES,
): string | null {
  for (const quality of qualities) {
    const dataUrl = draw(quality);
    if (dataUrl.length <= MAX_TICKET_IMAGE_CHARS) return dataUrl;
  }
  return null;
}

export function jpegName(name: string): string {
  const base = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
    .trim()
    .slice(0, 80);
  return `${base || 'screenshot'}.jpg`;
}

export function remainingTicketImageSlots(used: number): number {
  return Math.max(0, MAX_TICKET_IMAGES - Math.max(0, used));
}

async function loadBitmap(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('decode failed'));
      element.src = url;
    });
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function prepareTicketImage(file: Blob & { name?: string }): Promise<TicketAttachment> {
  if (!isAllowedTicketImageType(file.type)) {
    throw new TicketImageError('Only PNG, JPG, WebP or GIF images can be attached.');
  }
  let loaded;
  try {
    loaded = await loadBitmap(file);
  } catch {
    throw new TicketImageError('Could not read that image. Try another file.');
  }
  try {
    const size = fitWithin(loaded.width, loaded.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, size.width);
    canvas.height = Math.max(1, size.height);
    const context = canvas.getContext('2d');
    if (!context) throw new TicketImageError('This browser cannot resize images.');
    // JPEG has no alpha channel; paint white first so transparent PNGs do not turn black.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(loaded.source, 0, 0, canvas.width, canvas.height);
    const dataUrl = bestJpegQuality((quality) => canvas.toDataURL('image/jpeg', quality));
    if (!dataUrl) {
      throw new TicketImageError(
        'That screenshot is still too large after compression. Crop it and try again.',
      );
    }
    return {
      id: uid('att'),
      name: jpegName(file.name ?? 'screenshot'),
      mime: 'image/jpeg',
      dataUrl,
    };
  } finally {
    loaded.close();
  }
}
