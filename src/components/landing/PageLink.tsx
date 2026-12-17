import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { siteNavigate } from '@/lib/siteNav';

type PageLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** An <a> to another marketing page that swaps pages without a reload. */
export function PageLink({ href, onClick, ...rest }: PageLinkProps) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    siteNavigate(href);
  };

  return <a href={href} onClick={handleClick} {...rest} />;
}
