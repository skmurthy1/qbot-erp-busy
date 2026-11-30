import { describe, expect, it } from 'vitest';
import { CARD_SIZES, chooseFontSize, wrapText } from './graphics';

const charWidth = (line: string) => line.length * 10;

describe('wrapText', () => {
  it('greedily wraps at word boundaries', () => {
    expect(wrapText('one two three four', 70, charWidth)).toEqual([
      'one two',
      'three',
      'four',
    ]);
  });

  it('keeps explicit line breaks as separate paragraphs', () => {
    expect(wrapText('first line\nsecond line', 500, charWidth)).toEqual([
      'first line',
      'second line',
    ]);
  });

  it('preserves blank paragraphs and collapses extra spaces', () => {
    expect(wrapText('one   two\n\nthree', 500, charWidth)).toEqual(['one two', '', 'three']);
  });

  it('never splits a single long word', () => {
    expect(wrapText('supercalifragilistic', 40, charWidth)).toEqual(['supercalifragilistic']);
  });

  it('returns one empty line for blank content', () => {
    expect(wrapText('   ', 100, charWidth)).toEqual(['']);
  });
});

describe('chooseFontSize', () => {
  const measure = (text: string, size: number) => text.length * size;

  it('steps down until the text fits the line budget', () => {
    expect(
      chooseFontSize({
        text: 'abc def',
        maxWidth: 300,
        maxLines: 1,
        max: 80,
        min: 40,
        measure,
      }),
    ).toBe(42);
  });

  it('keeps the largest size when one word cannot break', () => {
    expect(
      chooseFontSize({
        text: 'abcdef',
        maxWidth: 300,
        maxLines: 2,
        max: 80,
        min: 40,
        measure,
      }),
    ).toBe(80);
  });

  it('falls back to the minimum size', () => {
    const words = Array.from({ length: 12 }, () => 'word').join(' ');
    expect(
      chooseFontSize({
        text: words,
        maxWidth: 100,
        maxLines: 1,
        max: 80,
        min: 44,
        measure,
      }),
    ).toBe(44);
  });
});

describe('card sizes', () => {
  it('uses 1080×1350 portrait and 1080×1080 square', () => {
    expect(CARD_SIZES.portrait).toEqual({ width: 1080, height: 1350 });
    expect(CARD_SIZES.square).toEqual({ width: 1080, height: 1080 });
  });
});
