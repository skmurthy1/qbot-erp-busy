// The R1 register index (blueprint §22.4). Every report screen carries the strip,
// so a CA who lands on one book can walk to the next without using the browser
// back button — and the list itself documents which catalogue rows exist.
import Link from 'next/link';

const REGISTERS = [
  { href: '/vouchers', label: 'Day book', code: 'R-001' },
  { href: '/reports', label: 'Trial balance · P&L · BS', code: 'R-007' },
  { href: '/reports/cash', label: 'Cash book', code: 'R-004' },
  { href: '/reports/bank', label: 'Bank book', code: 'R-005' },
  { href: '/reports/group', label: 'Group summary', code: 'R-020' },
  { href: '/reports/register', label: 'Voucher register', code: 'R-028' },
  { href: '/masters', label: 'Ledger masters', code: 'R-021' },
  { href: '/returns', label: 'GST returns', code: 'R-040' },
];

export default function ReportNav({ code, active }: { code: string; active: string }) {
  return (
    <nav className="chips" aria-label="Reports">
      {REGISTERS.map((item) => {
        const href = `/firm/${code}${item.href}`;
        const isActive = item.href === active;
        return (
          <Link key={item.href} href={href} className={isActive ? 'chip active' : 'chip'} title={item.code}>
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
