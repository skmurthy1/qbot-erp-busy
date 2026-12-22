import { PaperBackground } from '@/components/layout/PaperBackground';
import type { SitePage } from '@/lib/route';
import { compareRivalForPage } from '@/lib/compare';
import { HOME_FAQS, PRICING_FAQS } from '@/lib/faq';
import { REFUND_DOC, TERMS_DOC } from '@/lib/legal';
import { AboutPage } from './AboutPage';
import { CompareDetail } from './CompareDetail';
import { CompareHub } from './CompareHub';
import { CtaBand } from './CtaBand';
import { DemoVideoSection } from './DemoVideoSection';
import { FaqSection } from './FaqSection';
import { FeatureGrid } from './FeatureGrid';
import { GatewaySection } from './GatewaySection';
import { Hero } from './Hero';
import { HowItWorks } from './HowItWorks';
import { LandingFooter } from './LandingFooter';
import { LandingHeader } from './LandingHeader';
import { LegalDocPage } from './LegalDocPage';
import { PricingSection } from './PricingSection';
import { PrivacyPolicy } from './PrivacyPolicy';
import { SiteOverview } from './SiteOverview';
import { SitePageIntro } from './SitePageIntro';
import { useAppState } from '@/state/AppStateProvider';

const PRODUCT_LIMITS = [
  'No GST portal or IRP connection. GSTR-1 is exported as JSON for the portal\u2019s offline utility, and e-invoice and e-Way bill details are recorded in registers \u2014 you upload and submit on the portal.',
  'No offline desktop mode. CloudBills runs in the browser with a cloud workspace, so it needs an internet connection while you work.',
  'No silent data migration. BUSY .DAT and Tally XML/CSV imports are guided and mapped, and opening balances should be checked before you switch over fully.',
];

function ProductLimits() {
  return (
    <section aria-labelledby="product-limits" className="border-t border-border bg-muted/25">
      <div className="mx-auto grid max-w-[1180px] gap-8 px-5 py-12 lg:grid-cols-[0.8fr_1.2fr] lg:py-16">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">
            Honest limits
          </p>
          <h2
            id="product-limits"
            className="mt-3 font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl"
          >
            What CloudBills deliberately does not do.
          </h2>
        </div>
        <ul className="space-y-3">
          {PRODUCT_LIMITS.map((line) => (
            <li
              key={line}
              className="rounded-sm border border-border bg-card px-4 py-3 text-sm leading-relaxed text-foreground/90"
            >
              {line}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function FrontendLandingPage({ sitePage }: { sitePage: SitePage }) {
  const { trialDays } = useAppState();
  const rival = compareRivalForPage(sitePage);

  return (
    <PaperBackground>
      <LandingHeader page={sitePage} />
      <main>
        {sitePage === 'home' ? (
          <>
            <Hero trialDays={trialDays} />
            <SiteOverview />
            <HowItWorks />
            <FeatureGrid />
            <FaqSection
              items={HOME_FAQS}
              kicker="FAQ"
              heading="Questions, answered."
              lede="What CloudBills is, what GST has to do with it, and what it costs — in plain words."
              id="home-faq"
            />
            <CtaBand title={`Open your own ledger, free for ${trialDays} days.`} />
          </>
        ) : null}

        {sitePage === 'product' ? (
          <>
            <SitePageIntro
              kicker="Product"
              title="Everything the day book touches, in one place."
              lede="Masters, vouchers, GST return working papers and the migration that brings your BUSY or Tally history across. Each screen is built around something a business actually does."
            />
            <FeatureGrid showHeading={false} />
            <ProductLimits />
            <CtaBand title="See it on your own vouchers." />
          </>
        ) : null}

        {sitePage === 'demo' ? (
          <>
            <SitePageIntro
              kicker="Demo"
              title="Watch the ledger post itself."
              lede="A walkthrough of the working screens — voucher entry, the day book, a GST filing — played like a guided tour rather than a slideshow."
            />
            <DemoVideoSection showHeading={false} />
            <CtaBand
              title="Try the workspace yourself."
              copy="The video is the tour; the free trial workspace is the real thing. It opens with sample books — post a voucher and watch the day book update. No card required."
            />
          </>
        ) : null}

        {sitePage === 'pricing' ? (
          <>
            <SitePageIntro
              kicker="Pricing"
              title="Plans that fit the firm."
              lede="Monthly or yearly billing, with a 7-day free trial on every plan and no card required. Switch cycles from your subscription screen without a sales call."
            />
            <PricingSection showHeading={false} />
            <FaqSection
              items={PRICING_FAQS}
              kicker="Pricing FAQ"
              heading="Pricing questions, answered."
              lede="Trials, GST, billing cycles and which plan suits a CA practice."
              id="pricing-faq"
            />
            <CtaBand />
          </>
        ) : null}

        {sitePage === 'portals' ? (
          <>
            <SitePageIntro
              kicker="Portals"
              title="One sign-in. Two consoles."
              lede="Businesses and chartered accountants use the same sign-in form. The email on your account decides whether you land in the business workspace or the CA firm console."
            />
            <GatewaySection showHeading={false} />
            <CtaBand />
          </>
        ) : null}

        {sitePage === 'compare' ? <CompareHub /> : null}

        {rival ? <CompareDetail rival={rival} /> : null}

        {sitePage === 'about' ? <AboutPage /> : null}

        {sitePage === 'privacy' ? <PrivacyPolicy /> : null}

        {sitePage === 'terms' ? <LegalDocPage doc={TERMS_DOC} self="/terms" /> : null}

        {sitePage === 'refund' ? <LegalDocPage doc={REFUND_DOC} self="/refund" /> : null}
      </main>
      <LandingFooter />
    </PaperBackground>
  );
}
