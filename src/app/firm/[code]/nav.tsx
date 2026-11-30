'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '', label: 'Dashboard' },
  { href: '/vouchers', label: 'Vouchers' },
  { href: '/masters', label: 'Masters' },
  { href: '/reports', label: 'Reports' },
  { href: '/returns', label: 'Returns' },
];

export default function FirmNav({ code }: { code: string }) {
  const pathname = usePathname();
  const base = `/firm/${code}`;
  return (
    <nav>
      {LINKS.map((link) => {
        const href = `${base}${link.href}`;
        const active = link.href === '' ? pathname === base : pathname.startsWith(href);
        return (
          <Link key={link.href} href={href} aria-current={active ? 'page' : undefined}>
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
