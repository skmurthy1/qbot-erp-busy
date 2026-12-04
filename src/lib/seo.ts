import { useEffect } from 'react';
import type { Route } from '@/lib/route';

export const SITE_ORIGIN = 'https://nexorasoftwares.space';

const INDEXABLE = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const NOINDEX = 'noindex, nofollow';

export interface RouteSeo {
  title: string;
  description: string;
  canonical: string | null;
  robots: string;
}

const LANDING: RouteSeo = {
  title: 'Nexora Books — GST billing, accounting & returns',
  description:
    'Nexora Books — GST billing, vouchers, day book, ledgers and subscription control for Indian businesses and CA firms.',
  canonical: `${SITE_ORIGIN}/`,
  robots: INDEXABLE,
};

/**
 * The marketing page is the only public document. Everything behind `#/erp`,
 * `#/admin`, `#/firm` and `#/marketing` is an authenticated workspace, so it is kept
 * out of the index even if a crawler executes the app.
 */
export function seoForRoute(route: Route, signedIn = false): RouteSeo {
  if (route.area === 'landing') return LANDING;

  const common = { canonical: null, robots: NOINDEX };
  if (route.area === 'erp') {
    if (route.erpScreen === 'signup') {
      return {
        ...common,
        title: 'Start a free trial · Nexora Books',
        description:
          'Create a Nexora Books workspace for GST invoicing, the day book and ledgers. The trial opens with sample books you can replace.',
      };
    }
    if (route.erpScreen === 'login' || !signedIn) {
      return {
        ...common,
        title: 'Sign in · Nexora Books',
        description: 'Sign in to your Nexora Books workspace with the email you registered.',
      };
    }
    return {
      ...common,
      title: 'Workspace · Nexora Books',
      description: 'Your Nexora Books workspace — day book, vouchers, ledgers and GST returns.',
    };
  }

  if (route.area === 'admin') {
    return {
      ...common,
      title: 'Admin console · Nexora Books',
      description: 'Nexora Books operator console for clients, CA firms and subscriptions.',
    };
  }
  if (route.area === 'firm') {
    return {
      ...common,
      title: 'CA firm console · Nexora Books',
      description: 'Nexora Books CA firm console for client books, staff and compliance.',
    };
  }
  return {
    ...common,
    title: 'Marketing studio · Nexora Books',
    description: 'Nexora Books marketing studio.',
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
