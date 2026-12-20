const STEPS = [
  {
    n: '01',
    title: 'Bring your books across',
    copy: 'Import a BUSY-style .DAT export with field mapping, or bring Tally data in as XML or CSV. Take a JSON backup whenever you like.',
  },
  {
    n: '02',
    title: 'Post the voucher',
    copy: 'Ten Tally-style voucher types on function keys, or a plain keyboard and mouse. Every line carries its HSN code and rate, and CGST + SGST or IGST splits itself.',
  },
  {
    n: '03',
    title: 'Close the month',
    copy: 'GSTR-1 JSON for the GST portal\u2019s offline utility, GSTR-2B import and reconciliation, GSTR-3B working and an ITC workbench \u2014 then trial balance, P&L, balance sheet and ratios.',
  },
  {
    n: '04',
    title: 'Keep your CA in step',
    copy: 'The CA firm console works across client firms with bulk voucher entry. An MCA Rule 3-aligned audit trail records changes, and WhatsApp reminders chase payments with UPI links.',
  },
];

export function HowItWorks() {
  return (
    <section aria-labelledby="how-it-works" className="border-t border-border">
      <div className="mx-auto max-w-[1180px] px-5 py-16 lg:py-20">
        <div className="max-w-2xl">
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
            How it works
          </p>
          <h2
            id="how-it-works"
            className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            From opening balance to filed return, in four steps.
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
            If you know Tally or BUSY, you already know the rhythm. CloudBills moves the
            same routine into the browser — and stops short of the GST portal, where you
            upload and submit yourself.
          </p>
        </div>

        <ol className="mt-10 grid gap-px overflow-hidden rounded-sm border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((step) => (
            <li key={step.n} className="flex flex-col bg-card p-6">
              <span className="font-mono text-[11px] tracking-[0.18em] text-primary">
                {step.n}
              </span>
              <h3 className="mt-4 font-serif text-lg leading-snug">{step.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.copy}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
