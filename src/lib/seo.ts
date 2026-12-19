import { useEffect } from 'react';
import type { Route, SitePage } from '@/lib/route';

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
    title: 'CloudBills — GST billing, accounting & returns',
    description:
      'CloudBills — GST billing, vouchers, day book, ledgers and subscription control for Indian businesses and CA firms.',
    canonical: `${SITE_ORIGIN}/`,
    robots: INDEXABLE,
  },
  product: {
    title: 'Product · Every screen in CloudBills',
    description:
      'Masters, day book, GST vouchers, returns, BUSY .DAT migration, audit trail and WhatsApp reminders — what each screen does in CloudBills.',
    canonical: `${SITE_ORIGIN}/product`,
    robots: INDEXABLE,
  },
  demo: {
    title: 'Demo · Watch the ledger post itself',
    description:
      'A guided walkthrough of CloudBills: voucher entry, the day book and a GST filing, played like a tour rather than a slideshow.',
    canonical: `${SITE_ORIGIN}/demo`,
    robots: INDEXABLE,
  },
  pricing: {
    title: 'Pricing · Plans for Indian firms',
    description:
      'CloudBills pricing in INR — pick a plan, monthly or yearly, each starting with a trial. No sales call to switch cycles.',
    canonical: `${SITE_ORIGIN}/pricing`,
    robots: INDEXABLE,
  },
  portals: {
    title: 'Portals · Client and CA firm login',
    description:
      'Two doors into one ledger: the client ERP workspace for businesses and the firm console for chartered accountants.',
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
};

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
  }, [seo.title, seo.description, seo.robots, seo.canonical]);
}
