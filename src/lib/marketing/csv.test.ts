import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from './csv';

describe('parseCsv', () => {
  it('parses quoted commas, quotes and newlines', () => {
    const rows = parseCsv('a,b\r\n"one, two","say ""hi"""\r\n"line\nbreak",plain\r\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['one, two', 'say "hi"'],
      ['line\nbreak', 'plain'],
    ]);
  });

  it('strips a BOM and ignores a trailing blank line', () => {
    const rows = parseCsv('\uFEFFdate,channel\n2026-11-23,LinkedIn\n');
    expect(rows).toEqual([
      ['date', 'channel'],
      ['2026-11-23', 'LinkedIn'],
    ]);
  });

  it('keeps an empty middle field', () => {
    expect(parseCsv('a,,c')).toEqual([['a', '', 'c']]);
  });
});

describe('toCsv', () => {
  it('escapes commas, quotes and newlines with CRLF rows', () => {
    const text = toCsv([
      ['a', 'b'],
      ['one, two', 'say "hi"'],
      ['line\nbreak', ''],
    ]);
    expect(text).toBe('a,b\r\n"one, two","say ""hi"""\r\n"line\nbreak",');
  });
});
