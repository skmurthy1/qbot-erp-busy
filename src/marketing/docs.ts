import readme from '../../marketing/README.md?raw';
import claims from '../../marketing/09-claims-and-compliance.md?raw';
import positioning from '../../marketing/01-positioning-and-messaging.md?raw';
import launchPlan from '../../marketing/02-launch-plan.md?raw';
import websiteCopy from '../../marketing/03-website-copy.md?raw';
import socialContent from '../../marketing/04-social-content.md?raw';
import whatsappEmail from '../../marketing/05-whatsapp-email.md?raw';
import ads from '../../marketing/06-ads.md?raw';
import seo from '../../marketing/07-seo-content-plan.md?raw';
import salesDemo from '../../marketing/08-sales-demo.md?raw';
import { slugify } from '@/lib/id';

export interface MarketingDoc {
  id: string;
  title: string;
  file: string;
  eyebrow: string;
  body: string;
}

export const DOCS: MarketingDoc[] = [
  {
    id: 'readme',
    title: 'Launch kit overview',
    file: 'README.md',
    eyebrow: 'Start here',
    body: readme,
  },
  {
    id: 'claims',
    title: 'Claims and compliance',
    file: '09-claims-and-compliance.md',
    eyebrow: 'Guardrails',
    body: claims,
  },
  {
    id: 'positioning',
    title: 'Positioning and messaging',
    file: '01-positioning-and-messaging.md',
    eyebrow: 'Audience',
    body: positioning,
  },
  {
    id: 'launch',
    title: '90-day launch plan',
    file: '02-launch-plan.md',
    eyebrow: 'Plan',
    body: launchPlan,
  },
  {
    id: 'website',
    title: 'Website copy',
    file: '03-website-copy.md',
    eyebrow: 'Copy',
    body: websiteCopy,
  },
  {
    id: 'social',
    title: 'Social content',
    file: '04-social-content.md',
    eyebrow: 'Content',
    body: socialContent,
  },
  {
    id: 'whatsapp-email',
    title: 'WhatsApp and email',
    file: '05-whatsapp-email.md',
    eyebrow: 'Direct',
    body: whatsappEmail,
  },
  {
    id: 'ads',
    title: 'Paid acquisition',
    file: '06-ads.md',
    eyebrow: 'Ads',
    body: ads,
  },
  {
    id: 'seo',
    title: 'SEO content plan',
    file: '07-seo-content-plan.md',
    eyebrow: 'Search',
    body: seo,
  },
  {
    id: 'sales',
    title: 'Sales and demo',
    file: '08-sales-demo.md',
    eyebrow: 'Sales',
    body: salesDemo,
  },
];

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
