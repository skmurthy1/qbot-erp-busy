// CA-console section strip. The pages under /ca have no shared layout file (each
// one is a standalone screen), so the navigation lives in this component and every
// screen passes its own id in to mark the current page.
import Link from 'next/link';

const LINKS = [
  { href: '/ca', label: 'Practice grid' },
  { href: '/ca/users', label: 'Users & access' },
  { href: '/ca/audit', label: 'Audit trail' },
  { href: '/ca/import', label: 'Import BUSY / Tally' },
  { href: '/ca/restore', label: 'Restore backup' },
  { href: '/ca/firms/new', label: '+ New client firm' },
];

export default function CaNav({ active = '/ca' }: { active?: string }) {
  return (
    <nav className="chips" aria-label="CA console">
      {LINKS.map((link) => (
        <Link key={link.href} href={link.href} className={link.href === active ? 'chip active' : 'chip'}>
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
