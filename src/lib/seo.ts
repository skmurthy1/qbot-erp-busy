import { useEffect } from 'react';
import type { Route, SitePage } from '@/lib/route';
import { sitePagePath } from '@/lib/route';
import { HOME_FAQS, PRICING_FAQS, type FaqItem } from '@/lib/faq';
import { COMPARE_FAQS, COMPARE_RIVALS } from '@/lib/compare';

export const SITE_ORIGIN = 'https://cloudbills.in';

const INDEXABLE = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const NOINDEX = 'noindex, nofollow';

export interface RouteSeo {
  title: string;
  description: string;
  canonical: string | null;
  robots: string;
}

/** One indexable document per public page; app areas below stay out of the index. */
const SITE_PAGES: Record<SitePage, RouteSeo> = {
  home: {
    title: 'CloudBills — GST billing software for Indian businesses & CA firms',
    description:
      'CloudBills is browser-based GST billing and accounting software for GST-registered businesses in India and the chartered accountants who keep their books — GST invoices, Tally-style day book, GSTR-1 JSON, GSTR-2B reconciliation, statements and a CA firm console.',
    canonical: `${SITE_ORIGIN}/`,
    robots: INDEXABLE,
  },
  product: {
    title: 'Product · Every screen in CloudBills',
    description:
      'Masters, day book, GST vouchers with CGST/SGST/IGST split and HSN codes, GSTR-1 JSON export, GSTR-2B reconciliation, BUSY .DAT and Tally XML/CSV import, audit trail and WhatsApp reminders — what each screen does.',
    canonical: `${SITE_ORIGIN}/product`,
    robots: INDEXABLE,
  },
  demo: {
    title: 'Demo · Watch the ledger post itself',
    description:
      'A guided walkthrough of CloudBills: voucher entry on Tally-style function keys, the day book, GST return working papers and a filing calendar, played like a tour rather than a slideshow.',
    canonical: `${SITE_ORIGIN}/demo`,
    robots: INDEXABLE,
  },
  pricing: {
    title: 'Pricing · CloudBills plans from ₹500 a month',
    description:
      'CloudBills pricing in INR: Individual at ₹500 a month or ₹4,000 a year, CA Firm at ₹2,000 a month or ₹20,000 a year, GST extra where applicable. Every plan starts with a 7-day free trial and no card required.',
    canonical: `${SITE_ORIGIN}/pricing`,
    robots: INDEXABLE,
  },
  portals: {
    title: 'Portals · One sign-in for clients and CA firms',
    description:
      'One sign-in, two consoles: the client ERP workspace for businesses and the CA firm console for chartered accountants with a firm dashboard, client firms and bulk voucher entry.',
    canonical: `${SITE_ORIGIN}/portals`,
    robots: INDEXABLE,
  },
  privacy: {
    title: 'Privacy policy · CloudBills',
    description:
      'How CloudBills handles account details, books, uploaded documents and the optional Google Drive backup — what is stored, where, and for how long.',
    canonical: `${SITE_ORIGIN}/privacy`,
    robots: INDEXABLE,
  },
  compare: {
    title: 'CloudBills vs TallyPrime, BUSY, Zoho Books, Vyapar & myBillBook',
    description:
      'Honest side-by-side comparisons of CloudBills with TallyPrime, BUSY, Zoho Books, Vyapar and myBillBook — features, where each rival is the better choice, 3-year costs with check dates, and how to migrate.',
    canonical: `${SITE_ORIGIN}/compare`,
    robots: INDEXABLE,
  },
  'compare-tally': {
    title: 'CloudBills vs TallyPrime — honest comparison & price check',
    description:
      'CloudBills vs TallyPrime: desktop offline accounting against a browser GST workspace. Feature table, where TallyPrime is better, 3-year cost comparison and how to import Tally XML/CSV.',
    canonical: `${SITE_ORIGIN}/compare/tally`,
    robots: INDEXABLE,
  },
  'compare-busy': {
    title: 'CloudBills vs BUSY — honest comparison & price check',
    description:
      'CloudBills vs BUSY: direct portal uploads and desktop licences against a browser GST workspace. Feature table, 3-year cost with BUSY 21, BLS and BUSY Online, and BUSY .DAT import.',
    canonical: `${SITE_ORIGIN}/compare/busy`,
    robots: INDEXABLE,
  },
  'compare-zoho-books': {
    title: 'CloudBills vs Zoho Books — honest comparison & price check',
    description:
      'CloudBills vs Zoho Books: a broad cloud accounting suite with GST filing against a leaner browser day book. Feature table, honest trade-offs, 3-year cost and migration notes.',
    canonical: `${SITE_ORIGIN}/compare/zoho-books`,
    robots: INDEXABLE,
  },
  'compare-vyapar': {
    title: 'CloudBills vs Vyapar — honest comparison & price check',
    description:
      'CloudBills vs Vyapar: low-cost mobile-first invoicing against a full double-entry GST ledger. Feature table, where Vyapar is cheaper, 3-year cost and what CloudBills includes for the difference.',
    canonical: `${SITE_ORIGIN}/compare/vyapar`,
    robots: INDEXABLE,
  },
  'compare-mybillbook': {
    title: 'CloudBills vs myBillBook — honest comparison & price check',
    description:
      'CloudBills vs myBillBook: quick mobile invoicing and e-invoicing against full accounting, GST return working papers and a CA firm console. Feature table, 3-year cost and migration notes.',
    canonical: `${SITE_ORIGIN}/compare/mybillbook`,
    robots: INDEXABLE,
  },
  about: {
    title: 'About CloudBills · Built by Nexora Softwares',
    description:
      'Who builds CloudBills, what the product does and does not claim, how support works, and how to reach us — CloudBills is built and supported by Nexora Softwares in India.',
    canonical: `${SITE_ORIGIN}/about`,
    robots: INDEXABLE,
  },
  terms: {
    title: 'Terms of service · CloudBills',
    description:
      'The agreement between you and Nexora Softwares for CloudBills: what a subscription covers, plans and manual renewals, ownership of your books, acceptable use, support, liability limits and governing law.',
    canonical: `${SITE_ORIGIN}/terms`,
    robots: INDEXABLE,
  },
  refund: {
    title: 'Cancellation & refund policy · CloudBills',
    description:
      'How to cancel a CloudBills subscription and when money comes back: 7-day money-back on your first payment, no auto-renewal, refunds to the original payment method within 5–7 business days.',
    canonical: `${SITE_ORIGIN}/refund`,
    robots: INDEXABLE,
  },
};

const PAGE_CRUMB_NAMES: Partial<Record<SitePage, string>> = {
  product: 'Product',
  demo: 'Demo',
  pricing: 'Pricing',
  portals: 'Portals',
  about: 'About',
};

interface BreadcrumbItem {
  name: string;
  url: string;
}

const LEGAL_PAGES: SitePage[] = ['privacy', 'terms', 'refund'];

function breadcrumbFor(page: SitePage): BreadcrumbItem[] | null {
  // A legal document stands on its own: no trail and no FAQ block of its own.
  if (LEGAL_PAGES.includes(page)) return null;
  if (page === 'home') return [{ name: 'CloudBills', url: `${SITE_ORIGIN}/` }];
  if (page === 'compare') {
    return [
      { name: 'CloudBills', url: `${SITE_ORIGIN}/` },
      { name: 'Compare', url: `${SITE_ORIGIN}/compare` },
    ];
  }
  const rival = COMPARE_RIVALS.find((entry) => entry.sitePage === page);
  if (rival) {
    return [
      { name: 'CloudBills', url: `${SITE_ORIGIN}/` },
      { name: 'Compare', url: `${SITE_ORIGIN}/compare` },
      { name: rival.name, url: `${SITE_ORIGIN}${sitePagePath(page)}` },
    ];
  }
  const name = PAGE_CRUMB_NAMES[page];
  if (!name) return null;
  return [
    { name: 'CloudBills', url: `${SITE_ORIGIN}/` },
    { name, url: `${SITE_ORIGIN}${sitePagePath(page)}` },
  ];
}

function faqFor(page: SitePage): FaqItem[] | null {
  if (page === 'home') return HOME_FAQS;
  if (page === 'pricing') return PRICING_FAQS;
  if (page === 'compare') return COMPARE_FAQS;
  return COMPARE_RIVALS.find((entry) => entry.sitePage === page)?.faqs ?? null;
}

/**
 * Per-page structured data: breadcrumbs and the FAQ shown on that page, in one
 * JSON-LD graph the head swaps on navigation. App areas stay on the static graph.
 */
export function routeJsonLd(route: Route): string | null {
  if (route.area !== 'landing') return null;
  const page = route.sitePage;
  const url = `${SITE_ORIGIN}${sitePagePath(page)}`;
  const graph: Record<string, unknown>[] = [];

  const breadcrumb = breadcrumbFor(page);
  if (breadcrumb) {
    graph.push({
      '@type': 'BreadcrumbList',
      '@id': `${url}#breadcrumb`,
      itemListElement: breadcrumb.map((entry, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: entry.name,
        item: entry.url,
      })),
    });
  }

  const faqs = faqFor(page);
  if (faqs && faqs.length > 0) {
    graph.push({
      '@type': 'FAQPage',
      '@id': `${url}#faq`,
      mainEntity: faqs.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    });
  }

  if (graph.length === 0) return null;
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
}

/**
 * Each public page is a real document in the index. Everything behind `#/erp`,
 * `#/admin`, `#/firm` and `#/marketing` is an authenticated workspace, so it is kept
 * out of the index even if a crawler executes the app.
 */
export function seoForRoute(route: Route, signedIn = false): RouteSeo {
  if (route.area === 'landing') return SITE_PAGES[route.sitePage];

  const common = { canonical: null, robots: NOINDEX };
  if (route.area === 'erp') {
    if (route.erpScreen === 'signup') {
      return {
        ...common,
        title: 'Start a free trial · CloudBills',
        description:
          'Create a CloudBills workspace for GST invoicing, the day book and ledgers. The trial opens with sample books you can replace.',
      };
    }
    if (route.erpScreen === 'login' || !signedIn) {
      return {
        ...common,
        title: 'Sign in · CloudBills',
        description: 'Sign in to your CloudBills workspace with the email you registered.',
      };
    }
    return {
      ...common,
      title: 'Workspace · CloudBills',
      description: 'Your CloudBills workspace — day book, vouchers, ledgers and GST returns.',
    };
  }

  if (route.area === 'admin') {
    return {
      ...common,
      title: 'Admin console · CloudBills',
      description: 'CloudBills operator console for clients, CA firms and subscriptions.',
    };
  }
  if (route.area === 'firm') {
    return {
      ...common,
      title: 'CA firm console · CloudBills',
      description: 'CloudBills CA firm console for client books, staff and compliance.',
    };
  }
  return {
    ...common,
    title: 'Marketing studio · CloudBills',
    description: 'CloudBills marketing studio.',
  };
}

function upsertMeta(selector: string, attrs: Record<string, string>): HTMLMetaElement {
  let element = document.head.querySelector<HTMLMetaElement>(selector);
  if (!element) {
    element = document.createElement('meta');
    document.head.append(element);
  }
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  return element;
}

/** Keep the document head in step with the hash route. */
export function useRouteSeo(route: Route, signedIn = false): void {
  const seo = seoForRoute(route, signedIn);
  const ld = routeJsonLd(route);

  useEffect(() => {
    document.title = seo.title;
    upsertMeta('meta[name="description"]', { name: 'description', content: seo.description });
    upsertMeta('meta[name="robots"]', { name: 'robots', content: seo.robots });
    upsertMeta('meta[property="og:title"]', { property: 'og:title', content: seo.title });
    upsertMeta('meta[property="og:description"]', {
      property: 'og:description',
      content: seo.description,
    });
    const ogUrl = document.head.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (seo.canonical) {
      upsertMeta('meta[property="og:url"]', { property: 'og:url', content: seo.canonical });
    } else if (ogUrl) {
      ogUrl.remove();
    }
    upsertMeta('meta[name="twitter:title"]', { name: 'twitter:title', content: seo.title });
    upsertMeta('meta[name="twitter:description"]', {
      name: 'twitter:description',
      content: seo.description,
    });

    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (seo.canonical) {
      if (!canonical) {
        canonical = document.createElement('link');
        canonical.rel = 'canonical';
        document.head.append(canonical);
      }
      canonical.href = seo.canonical;
    } else if (canonical) {
      canonical.remove();
    }

    let routeLd = document.head.querySelector<HTMLScriptElement>('script[data-route-ld]');
    if (ld) {
      if (!routeLd) {
        routeLd = document.createElement('script');
        routeLd.type = 'application/ld+json';
        routeLd.setAttribute('data-route-ld', '');
        document.head.append(routeLd);
      }
      routeLd.textContent = ld;
    } else if (routeLd) {
      routeLd.remove();
    }
  }, [seo.title, seo.description, seo.robots, seo.canonical, ld]);
}
