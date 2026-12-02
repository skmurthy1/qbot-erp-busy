import { slugify } from '@/lib/id';

export interface MarketingDoc {
  id: string;
  title: string;
  file: string;
  eyebrow: string;
  body: string;
}

// The launch-kit markdown is user-owned source that is not bundled. Enable
// VITE_MARKETING_STUDIO only after the files are committed under marketing/.
export const DOCS: MarketingDoc[] = [];

export function plainHeading(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/<[^>]+>/g, '')
    .trim();
}

export function headingId(text: string): string {
  return slugify(plainHeading(text)) || 'section';
}

export interface DocHeading {
  id: string;
  text: string;
  level: number;
}

export function extractHeadings(markdown: string): DocHeading[] {
  const headings: DocHeading[] = [];
  const pattern = /^(#{2,3})\s+(.+)$/gm;
  let match = pattern.exec(markdown);
  while (match) {
    const text = plainHeading(match[2]);
    if (text) {
      headings.push({ id: headingId(text), text, level: match[1].length });
    }
    match = pattern.exec(markdown);
  }
  return headings;
}
