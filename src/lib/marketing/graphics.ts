import type { CardTemplate } from '@/types/marketing';

export type CardSize = 'portrait' | 'square';

export const CARD_SIZES: Record<CardSize, { width: number; height: number }> = {
  portrait: { width: 1080, height: 1350 },
  square: { width: 1080, height: 1080 },
};

export interface CardOptions {
  template: CardTemplate;
  size: CardSize;
  hook: string;
  cta?: string;
  statValue?: string;
  statLabel?: string;
  checklist?: string[];
}

const COLORS = {
  cream: '#f7f2e7',
  ink: '#2e2a24',
  muted: '#6b6355',
  navy: '#34347a',
  red: '#b4392f',
  rule: 'rgba(46, 42, 36, 0.08)',
  margin: 'rgba(180, 57, 47, 0.42)',
};

/** Greedy word wrap. `measure` returns the rendered width for a candidate line. */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (line: string) => number,
): string[] {
  const paragraphs = text.split(/\n/);
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let index = 1; index < words.length; index += 1) {
      const candidate = `${current} ${words[index]}`;
      if (measure(candidate) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[index];
      }
    }
    lines.push(current);
  }

  return lines;
}

export function chooseFontSize(options: {
  text: string;
  maxWidth: number;
  maxLines: number;
  max: number;
  min: number;
  measure: (text: string, size: number) => number;
}): number {
  const { text, maxWidth, maxLines, max, min, measure } = options;
  for (let size = max; size >= min; size -= 2) {
    const lines = wrapText(text, maxWidth, (line) => measure(line, size));
    if (lines.length <= maxLines) return size;
  }
  return min;
}

async function loadFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const request = Promise.all([
    document.fonts.load('600 80px "Noto Serif"'),
    document.fonts.load('400 40px "IBM Plex Sans"'),
    document.fonts.load('500 24px "IBM Plex Mono"'),
  ]).catch(() => undefined);
  await Promise.race([
    request,
    new Promise((resolve) => window.setTimeout(resolve, 900)),
  ]);
}

function drawRuledPaper(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  ctx.fillStyle = COLORS.cream;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1;
  for (let y = 96; y < height - 40; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
    ctx.stroke();
  }

  ctx.strokeStyle = COLORS.margin;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(74, 0);
  ctx.lineTo(74, height);
  ctx.stroke();
}

function drawStamp(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  const x = width - 150;
  const y = height - 138;
  ctx.strokeStyle = 'rgba(52, 52, 122, 0.28)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(x, y, 54, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = 'rgba(52, 52, 122, 0.42)';
  ctx.font = '500 19px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('DEMO', x, y);
  ctx.textAlign = 'left';
}

function drawFooter(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  ctx.fillStyle = COLORS.muted;
  ctx.font = '500 20px "IBM Plex Mono", monospace';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('NEXORA BOOKS · DEMO BUILD', 120, height - 62);
  ctx.textAlign = 'right';
  ctx.fillText('NO PRODUCTION CLAIM', width - 120, height - 62);
  ctx.textAlign = 'left';
}

function drawEyebrow(
  ctx: CanvasRenderingContext2D,
  text: string,
): void {
  ctx.fillStyle = COLORS.red;
  ctx.font = '500 22px "IBM Plex Mono", monospace';
  ctx.textBaseline = 'top';
  ctx.fillText(text.toUpperCase(), 120, 100);
}

export async function renderCard(options: CardOptions): Promise<{ blob: Blob; width: number; height: number }> {
  await loadFonts();

  const { width, height } = CARD_SIZES[options.size];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable in this browser.');

  drawRuledPaper(ctx, width, height);
  const contentWidth = width - 240;
  const hook = options.hook.trim() || 'Your hook goes here.';

  if (options.template === 'quote') {
    drawEyebrow(ctx, 'Ledger note');
    const size = chooseFontSize({
      text: hook,
      maxWidth: contentWidth,
      maxLines: 7,
      max: 82,
      min: 44,
      measure: (text, fontSize) => {
        ctx.font = `600 ${fontSize}px "Noto Serif", Georgia, serif`;
        return ctx.measureText(text).width;
      },
    });
    ctx.fillStyle = COLORS.ink;
    ctx.font = `600 ${size}px "Noto Serif", Georgia, serif`;
    ctx.textBaseline = 'top';
    const lines = wrapText(hook, contentWidth, (line) => ctx.measureText(line).width);
    lines.forEach((line, index) => {
      ctx.fillText(line, 120, 220 + index * size * 1.18);
    });

    const lineY = 220 + lines.length * size * 1.18 + 38;
    ctx.strokeStyle = COLORS.navy;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(120, lineY);
    ctx.lineTo(320, lineY);
    ctx.stroke();

    if (options.cta) {
      ctx.fillStyle = COLORS.navy;
      ctx.font = '400 32px "IBM Plex Sans", Arial, sans-serif';
      const ctaLines = wrapText(options.cta, contentWidth, (line) => ctx.measureText(line).width);
      ctaLines.slice(0, 3).forEach((line, index) => {
        ctx.fillText(line, 120, lineY + 46 + index * 44);
      });
    }
  } else if (options.template === 'stat') {
    drawEyebrow(ctx, 'One number');
    const value = options.statValue?.trim() || '—';
    const valueSize = chooseFontSize({
      text: value,
      maxWidth: contentWidth,
      maxLines: 1,
      max: 190,
      min: 88,
      measure: (text, fontSize) => {
        ctx.font = `600 ${fontSize}px "Noto Serif", Georgia, serif`;
        return ctx.measureText(text).width;
      },
    });
    ctx.fillStyle = COLORS.navy;
    ctx.font = `600 ${valueSize}px "Noto Serif", Georgia, serif`;
    ctx.textBaseline = 'top';
    ctx.fillText(value, 120, 250);

    ctx.fillStyle = COLORS.ink;
    ctx.font = '400 42px "IBM Plex Sans", Arial, sans-serif';
    const label = options.statLabel?.trim() || hook;
    const labelLines = wrapText(label, contentWidth, (line) => ctx.measureText(line).width);
    labelLines.slice(0, 4).forEach((line, index) => {
      ctx.fillText(line, 120, 500 + index * 54);
    });

    ctx.strokeStyle = COLORS.navy;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(120, 470);
    ctx.lineTo(280, 470);
    ctx.stroke();

    if (options.cta) {
      ctx.fillStyle = COLORS.muted;
      ctx.font = '400 30px "IBM Plex Sans", Arial, sans-serif';
      const ctaLines = wrapText(options.cta, contentWidth, (line) => ctx.measureText(line).width);
      ctaLines.slice(0, 2).forEach((line, index) => {
        ctx.fillText(line, 120, height - 220 + index * 42);
      });
    }
  } else {
    drawEyebrow(ctx, 'Checklist');
    const titleSize = chooseFontSize({
      text: hook,
      maxWidth: contentWidth,
      maxLines: 3,
      max: 62,
      min: 40,
      measure: (text, fontSize) => {
        ctx.font = `600 ${fontSize}px "Noto Serif", Georgia, serif`;
        return ctx.measureText(text).width;
      },
    });
    ctx.fillStyle = COLORS.ink;
    ctx.font = `600 ${titleSize}px "Noto Serif", Georgia, serif`;
    ctx.textBaseline = 'top';
    const titleLines = wrapText(hook, contentWidth, (line) => ctx.measureText(line).width);
    titleLines.forEach((line, index) => {
      ctx.fillText(line, 120, 190 + index * titleSize * 1.16);
    });

    let y = 190 + titleLines.length * titleSize * 1.16 + 52;
    const items = (options.checklist ?? []).filter((item) => item.trim()).slice(0, 5);
    for (const item of items) {
      ctx.fillStyle = COLORS.red;
      ctx.fillRect(120, y + 10, 14, 14);

      ctx.fillStyle = COLORS.ink;
      ctx.font = '400 34px "IBM Plex Sans", Arial, sans-serif';
      const lines = wrapText(item, contentWidth - 46, (line) => ctx.measureText(line).width);
      lines.slice(0, 2).forEach((line, index) => {
        ctx.fillText(line, 166, y + index * 42);
      });
      y += Math.max(1, Math.min(2, lines.length)) * 42 + 34;
      if (y > height - 260) break;
    }
  }

  drawStamp(ctx, width, height);
  drawFooter(ctx, width, height);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/png'),
  );
  if (!blob) throw new Error('Could not export the card as PNG.');
  return { blob, width, height };
}
