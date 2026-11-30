// Shared renderer for the books of account — R-004 cash book and R-005/R-006 bank
// book. Both screens print the same structure (summary, day-wise totals, then one
// detail table per ledger), so the tie-out line lives here and cannot drift
// between the two.
import Link from 'next/link';
import { formatDate } from '@/lib/domain/date';
import { formatAmount } from '@/lib/domain/money';
import { VOUCHER_META, type VoucherType } from '@/lib/domain/types';
import type { MoneyBook, MoneyBookSection } from '@/lib/domain/books';

function amount(value: number): string {
  return value === 0 ? '—' : formatAmount(value);
}

function SectionTable({ code, section }: { code: string; section: MoneyBookSection }) {
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="page-head" style={{ marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>{section.ledgerName}</h2>
        <p className="small muted">
          opening {amount(section.opening)} · in {amount(section.receipts)} · out {amount(section.payments)} ·
          closing {amount(section.closing)}
        </p>
      </div>
      {section.lines.length === 0 ? (
        <p className="muted small">No movement in this period.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Voucher</th>
              <th>Particulars</th>
              <th>Narration</th>
              <th className="num">In</th>
              <th className="num">Out</th>
              <th className="num">Contra</th>
              <th className="num">Running</th>
            </tr>
          </thead>
          <tbody>
            {section.lines.map((line, index) => (
              <tr key={`${line.voucherId}-${index}`}>
                <td>{formatDate(line.date)}</td>
                <td>
                  <Link href={`/firm/${code}/vouchers/${line.voucherId}`}>{line.voucherNumber || '—'}</Link>
                  <span className="small muted">
                    {' '}· {VOUCHER_META[line.voucherType as VoucherType]?.label ?? line.voucherType}
                  </span>
                </td>
                <td>{line.particulars || line.ref || '—'}</td>
                <td className="small muted">{line.narration || '—'}</td>
                <td className="num">{amount(line.in)}</td>
                <td className="num">{amount(line.out)}</td>
                <td className="num">{line.isTransfer ? amount(Math.max(line.in, line.out)) : '—'}</td>
                <td className="num strong">{amount(line.running)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4}>Totals — {section.ledgerName}</td>
              <td className="num">{amount(section.receipts)}</td>
              <td className="num">{amount(section.payments)}</td>
              <td className="num">{amount(section.transfers)}</td>
              <td className="num">{amount(section.closing)}</td>
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}

export default function MoneyBookView({ code, book }: { code: string; book: MoneyBook }) {
  // closing = opening + receipts − payments, by construction (moneyBook()). The
  // banner is the guard against a future change that breaks the identity, which is
  // the one property a CA actually checks when they cast a cash book.
  const drift = Math.round((book.opening + book.receipts - book.payments - book.closing) * 100) / 100;
  return (
    <>
      <div className="cards">
        <div className="card"><div className="label">Opening</div><div className="value">₹{formatAmount(book.opening, 0)}</div></div>
        <div className="card"><div className="label">Receipts</div><div className="value">₹{formatAmount(book.receipts, 0)}</div></div>
        <div className="card"><div className="label">Payments</div><div className="value">₹{formatAmount(book.payments, 0)}</div></div>
        <div className="card"><div className="label">Contra (memo)</div><div className="value">₹{formatAmount(book.transfers, 0)}</div></div>
        <div className="card"><div className="label">Closing</div><div className="value">₹{formatAmount(book.closing, 0)}</div></div>
      </div>
      {drift === 0 ? (
        <p className="ok-box">
          The book ties: opening + receipts − payments = closing. Contra is inside receipts and payments, so
          it is shown as a memo only.
        </p>
      ) : (
        <p className="error-box">Book does not tie — off by {formatAmount(drift)}.</p>
      )}

      <h2>Day-wise summary</h2>
      <div className="card">
        {book.days.length === 0 ? (
          <p className="muted small">No cash movements between {formatDate(book.from)} and {formatDate(book.to)}.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">Receipts</th>
                <th className="num">Payments</th>
                <th className="num">Contra</th>
                <th className="num">Net</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {book.days.map((day) => (
                <tr key={day.date}>
                  <td>{formatDate(day.date)}</td>
                  <td className="num">{amount(day.receipts)}</td>
                  <td className="num">{amount(day.payments)}</td>
                  <td className="num">{amount(day.transfers)}</td>
                  <td className="num">{amount(Math.round((day.receipts - day.payments) * 100) / 100)}</td>
                  <td className="num strong">{amount(day.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{amount(book.receipts)}</td>
                <td className="num">{amount(book.payments)}</td>
                <td className="num">{amount(book.transfers)}</td>
                <td className="num">{amount(Math.round((book.receipts - book.payments) * 100) / 100)}</td>
                <td className="num">{amount(book.closing)}</td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>

      <h2>
        Ledger detail{' '}
        <span className="small muted">
          ({book.sections.length} {book.sections.length === 1 ? 'account' : 'accounts'})
        </span>
      </h2>
      {book.sections.length === 0 ? (
        <div className="card empty">
          <p>
            No ledger of this kind has an opening balance or any movement in the period. Masters with zero
            activity stay out of the book — they are listed under Masters.
          </p>
        </div>
      ) : (
        book.sections.map((section) => <SectionTable key={section.ledgerId} code={code} section={section} />)
      )}
    </>
  );
}
