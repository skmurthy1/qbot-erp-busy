/**
 * Loading Google's sign-in library without breaking the second time it is asked.
 *
 * Google's own note on this script is that it must not be loaded twice: a later tag replaces the earlier
 * one, and any token client built from the first copy stops answering. The two backup screens can each ask
 * for it, and a reconnect can ask again hours after the tab opened, so single-flight is the whole point.
 *
 * A failed load resolves to `null` rather than rejecting. The screens show "Google could not be reached"
 * and let the operator press the button again; nothing about a marketing script deserves an exception.
 */
import type { DriveGis } from '@/lib/driveAuth';

export const GIS_SRC = 'https://accounts.google.com/gsi/client';

export interface GisScriptTag {
  src: string;
  async: boolean;
  onload: (() => void) | null;
  onerror: (() => void) | null;
}

export interface GisDom {
  createElement: () => GisScriptTag;
  appendChild: (tag: GisScriptTag) => void;
  gis: () => DriveGis | undefined;
}

let pending: Promise<DriveGis | null> | null = null;

export function loadGis(dom: GisDom): Promise<DriveGis | null> {
  const already = dom.gis();
  if (already) return Promise.resolve(already);
  if (pending) return pending;
  pending = new Promise((resolve) => {
    const tag = dom.createElement();
    const settle = (value: DriveGis | null): void => {
      pending = null;
      resolve(value);
    };
    tag.onload = () => settle(dom.gis() ?? null);
    tag.onerror = () => settle(null);
    tag.async = true;
    tag.src = GIS_SRC;
    dom.appendChild(tag);
  });
  return pending;
}

/** The real page: Google puts `google.accounts.oauth2` on `window` once its script has run. */
export function browserDom(): GisDom {
  const holder = window as Window & { google?: { accounts?: { oauth2?: DriveGis } } };
  return {
    createElement: () => document.createElement('script') as unknown as GisScriptTag,
    appendChild: (tag) => {
      document.head.appendChild(tag as unknown as Node);
    },
    gis: () => holder.google?.accounts?.oauth2,
  };
}
