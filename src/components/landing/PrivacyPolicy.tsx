import type { ReactNode } from 'react';
import { SitePageIntro } from './SitePageIntro';

const SECTIONS = [
  { id: 'who-we-are', label: 'Who we are' },
  { id: 'what-we-store', label: 'What we store' },
  { id: 'cookies', label: 'Cookies and browser storage' },
  { id: 'google-drive', label: 'Google Drive backup' },
  { id: 'how-we-use', label: 'How we use it' },
  { id: 'who-can-see', label: 'Who can see it' },
  { id: 'how-long', label: 'How long we keep it' },
  { id: 'keeping-safe', label: 'Keeping it safe' },
  { id: 'your-choices', label: 'Your choices' },
  { id: 'changes', label: 'Changes to this policy' },
  { id: 'contact', label: 'Contact' },
];

const LINK = 'text-foreground underline decoration-border underline-offset-2 transition-colors hover:text-primary';

function PolicySection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24">
      <h2
        id={`${id}-title`}
        className="font-serif text-xl leading-snug tracking-[-0.01em] sm:text-2xl"
      >
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted-foreground">
        {children}
      </div>
    </section>
  );
}

export function PrivacyPolicy() {
  return (
    <>
      <SitePageIntro
        kicker="Legal"
        title="Privacy policy"
        lede="What CloudBills stores about you and your books, where it lives, who can see it, and what the optional Google Drive backup does."
      />

      <section className="border-b border-border">
        <div className="mx-auto grid max-w-[1180px] gap-10 px-5 py-12 lg:grid-cols-[220px_minmax(0,1fr)] lg:py-16">
          <aside className="hidden lg:sticky lg:top-24 lg:block lg:self-start">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              On this page
            </p>
            <ul className="mt-3 space-y-2 border-l border-border pl-3 text-xs">
              {SECTIONS.map((section) => (
                <li key={section.id}>
                  <a
                    href={`#${section.id}`}
                    className="block text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {section.label}
                  </a>
                </li>
              ))}
            </ul>
          </aside>

          <div className="min-w-0 max-w-3xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
              Last updated · 19 December 2026
            </p>

            <div className="mt-8 space-y-10">
              <PolicySection id="who-we-are" title="Who we are">
                <p>
                  CloudBills is a cloud billing and accounting application for Indian businesses
                  and the chartered accountants who serve them, available at{' '}
                  <span className="text-foreground">cloudbills.in</span>. It is operated by
                  Nexora Softwares (&ldquo;CloudBills&rdquo;, &ldquo;we&rdquo;,
                  &ldquo;us&rdquo;). This policy explains what happens to the information you
                  put into CloudBills.
                </p>
              </PolicySection>

              <PolicySection id="what-we-store" title="What we store">
                <ul className="list-disc space-y-1.5 pl-5">
                  <li>
                    <span className="text-foreground">Account details</span> — the name, email
                    address, phone number and firm details you enter when you create or manage
                    an account, and whether your email address has been confirmed.
                  </li>
                  <li>
                    <span className="text-foreground">Your password</span> — kept only as a
                    salted one-way hash (PBKDF2-SHA256). The password itself is never stored,
                    logged or emailed back to you.
                  </li>
                  <li>
                    <span className="text-foreground">Your books</span> — the workspace you
                    build: masters, vouchers, day book, ledgers, GST returns and settings.
                  </li>
                  <li>
                    <span className="text-foreground">Documents you upload</span> — bills,
                    receipts and other files (images, PDF, Word and text files, up to 20&nbsp;MB
                    each) that you attach to vouchers. They are kept on our server storage with
                    your company&rsquo;s books. Text is read by OCR tools running on our own
                    server; nothing is sent to an outside OCR or AI service.
                  </li>
                  <li>
                    <span className="text-foreground">Session and sign-in records</span> — a
                    session cookie that keeps you signed in, a one-time link when you ask for a
                    password reset or email verification, and counters that limit repeated
                    sign-in attempts per account and per network address.
                  </li>
                </ul>
              </PolicySection>

              <PolicySection id="cookies" title="Cookies and browser storage">
                <p>
                  CloudBills sets one essential session cookie, used only to keep you signed in.
                  It is not used for advertising or tracking.
                </p>
                <p>
                  Your browser also keeps a working copy of your books, your preferences, and
                  the Google Drive backup switch and its history in local storage, so the app
                  can open quickly and remember your choices on that device. We use no
                  advertising or analytics scripts, and the site loads no third-party trackers.
                </p>
              </PolicySection>

              <PolicySection id="google-drive" title="Google Drive backup (optional)">
                <p>
                  CloudBills can keep a copy of your books in your own Google Drive. This is
                  off until you turn it on yourself, from the Data &amp; backup screen in your
                  workspace or in your CA firm console, and it can be turned off at any time.
                </p>
                <ul className="list-disc space-y-1.5 pl-5">
                  <li>
                    When you connect, Google&rsquo;s sign-in window asks for your permission to
                    use the scope <code className="font-mono text-xs text-foreground">drive.file</code>.
                    That scope lets CloudBills see and manage only the files it creates itself —
                    not the rest of your Drive.
                  </li>
                  <li>
                    Google gives the page a short-lived access token, valid for about an hour.
                    It is held only in that browser tab&rsquo;s memory. It is never sent to our
                    servers and never written to disk or browser storage, and it disappears when
                    the tab is closed.
                  </li>
                  <li>
                    While a CloudBills tab is open and connected, the page builds a backup in
                    your browser and uploads it straight from your browser to a folder called
                    &ldquo;CloudBills backups&rdquo; in your Google Drive, checking every minute
                    and sending a fresh copy only when something has changed. The file is named{' '}
                    <code className="font-mono text-xs text-foreground">
                      nexora-&lt;firm&gt;-backup-&lt;date&gt;.json
                    </code>
                    ; one file per firm per day, rewritten as the books change. Nothing passes
                    through our servers on the way.
                  </li>
                  <li>
                    The file is the same plain backup CloudBills can export. It is not encrypted
                    and has no password, so anyone who can open your Drive or that file can read
                    your books. Treat it with the same care as your books.
                  </li>
                  <li>
                    To stop, switch the backup off on the Data &amp; backup screen. To remove
                    access entirely, remove CloudBills under Third-party apps in your Google
                    Account. Files already in your Drive stay there until you delete them.
                  </li>
                </ul>
                <div className="mt-4 rounded-sm border border-border bg-card p-4 text-sm leading-relaxed text-foreground/85">
                  CloudBills&rsquo; use and transfer to any other app of information received
                  from Google APIs will adhere to the{' '}
                  <a
                    href="https://developers.google.com/terms/api-services-user-data-policy"
                    className={LINK}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Google API Services User Data Policy
                  </a>
                  , including the Limited Use requirements.
                </div>
              </PolicySection>

              <PolicySection id="how-we-use" title="How we use it">
                <p>
                  We use your information to run the service: to keep and show your books, to
                  send the emails you ask for (email verification and password resets), to
                  protect accounts with sign-in limits, and to answer your support questions.
                </p>
                <p>
                  We do not sell your data, we do not show advertising, and we do not use your
                  books or documents to train anything. We share information only with the
                  hosting provider that runs the service, with a CA firm that manages your
                  account through the firm console, and where the law requires it.
                </p>
              </PolicySection>

              <PolicySection id="who-can-see" title="Who can see it">
                <ul className="list-disc space-y-1.5 pl-5">
                  <li>You, when signed in to your CloudBills account.</li>
                  <li>
                    The CA firm that manages your account, if one does: the firm console shows
                    the books of the clients it serves.
                  </li>
                  <li>
                    Us and our hosting provider, only as far as needed to operate, secure and
                    support the service.
                  </li>
                  <li>Anyone else only if you ask us to, or if the law requires it.</li>
                </ul>
              </PolicySection>

              <PolicySection id="how-long" title="How long we keep it">
                <p>
                  Your account and books are kept while your account stays open, and are
                  removed when you close it. Removing a voucher or document removes it from
                  your workspace.
                </p>
                <p>
                  Our server keeps nightly backups of the database and uploaded documents for
                  14 days, then deletes them. Backups in your Google Drive are yours to keep
                  or delete; switching the feature off does not delete the copies already
                  there.
                </p>
              </PolicySection>

              <PolicySection id="keeping-safe" title="Keeping it safe">
                <p>
                  Every page is served over HTTPS. Passwords are stored only as salted hashes,
                  repeated sign-in attempts are rate-limited, and uploaded documents are stored
                  separately per company and only shown to signed-in accounts that can open
                  them. No system is perfectly secure, so keep your password to yourself and
                  sign out on shared computers.
                </p>
              </PolicySection>

              <PolicySection id="your-choices" title="Your choices">
                <ul className="list-disc space-y-1.5 pl-5">
                  <li>
                    Download a copy of your books at any time from the Data &amp; backup screen.
                  </li>
                  <li>Correct or delete entries in your workspace yourself, or ask us for help.</li>
                  <li>
                    Stop Google Drive backups at any time, from CloudBills or from your Google
                    Account.
                  </li>
                  <li>
                    To close your account and have its data removed, write to us at the address
                    below.
                  </li>
                </ul>
              </PolicySection>

              <PolicySection id="changes" title="Changes to this policy">
                <p>
                  If this policy changes, we update this page and the &ldquo;last
                  updated&rdquo; date above. A change that affects how your data is handled
                  will also be noted inside the app.
                </p>
              </PolicySection>

              <PolicySection id="contact" title="Contact">
                <p>
                  Nexora Softwares — for any question about this policy or your data, email{' '}
                  <a href="mailto:nexorasoftwares@gmail.com" className={LINK}>
                    nexorasoftwares@gmail.com
                  </a>{' '}
                  or call / WhatsApp{' '}
                  <a href="tel:+918197590985" className={LINK}>
                    +91 81975 90985
                  </a>
                  .
                </p>
              </PolicySection>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
