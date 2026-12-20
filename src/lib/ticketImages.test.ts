import { describe, expect, it } from 'vitest';
import {
  MAX_TICKET_IMAGE_CHARS,
  MAX_TICKET_IMAGE_EDGE,
  MAX_TICKET_IMAGES,
  TicketImageError,
  bestJpegQuality,
  fitWithin,
  isAllowedTicketImageType,
  jpegName,
  prepareTicketImage,
  remainingTicketImageSlots,
} from './ticketImages';

describe('ticket image rules', () => {
  it('accepts the raster formats a browser canvas can redraw', () => {
    expect(isAllowedTicketImageType('image/png')).toBe(true);
    expect(isAllowedTicketImageType('image/jpeg')).toBe(true);
    expect(isAllowedTicketImageType('image/webp')).toBe(true);
    expect(isAllowedTicketImageType('image/gif')).toBe(true);
    expect(isAllowedTicketImageType('image/svg+xml')).toBe(false);
    expect(isAllowedTicketImageType('application/pdf')).toBe(false);
    expect(isAllowedTicketImageType('')).toBe(false);
  });

  it('sizes a picture to fit the long-edge limit and keeps its aspect ratio', () => {
    expect(fitWithin(3200, 1600)).toEqual({ width: MAX_TICKET_IMAGE_EDGE, height: 800 });
    expect(fitWithin(1000, 2000)).toEqual({ width: 800, height: MAX_TICKET_IMAGE_EDGE });
    expect(fitWithin(500, 400)).toEqual({ width: 500, height: 400 });
  });

  it('steps JPEG quality down until the data URL fits the size cap', () => {
    const tried: number[] = [];
    const result = bestJpegQuality((quality) => {
      tried.push(quality);
      const length =
        quality === 0.58
          ? MAX_TICKET_IMAGE_CHARS
          : quality > 0.58
            ? MAX_TICKET_IMAGE_CHARS + 10
            : MAX_TICKET_IMAGE_CHARS - 10;
      return 'x'.repeat(length);
    });
    expect(tried).toEqual([0.82, 0.7, 0.58]);
    expect(result).toHaveLength(MAX_TICKET_IMAGE_CHARS);
  });

  it('gives up when even the lowest quality is too large', () => {
    expect(bestJpegQuality(() => 'x'.repeat(MAX_TICKET_IMAGE_CHARS + 1))).toBeNull();
  });

  it('names the compressed copy with a .jpg extension', () => {
    expect(jpegName('Screenshot 2026-12-20 at 10.11.12.png')).toBe(
      'Screenshot 2026-12-20 at 10.11.12.jpg',
    );
    expect(jpegName('capture')).toBe('capture.jpg');
    expect(jpegName('a.b.webp')).toBe('a.b.jpg');
    expect(jpegName('   ')).toBe('screenshot.jpg');
  });

  it('allows at most two screenshots per ticket', () => {
    expect(MAX_TICKET_IMAGES).toBe(2);
    expect(remainingTicketImageSlots(0)).toBe(2);
    expect(remainingTicketImageSlots(1)).toBe(1);
    expect(remainingTicketImageSlots(2)).toBe(0);
    expect(remainingTicketImageSlots(5)).toBe(0);
  });

  it('refuses a non-image file before touching browser image APIs', async () => {
    await expect(prepareTicketImage(new Blob(['not an image'], { type: 'text/plain' }))).rejects.toBeInstanceOf(
      TicketImageError,
    );
    await expect(prepareTicketImage(new Blob(['<svg/>'], { type: 'image/svg+xml' }))).rejects.toBeInstanceOf(
      TicketImageError,
    );
  });
});
