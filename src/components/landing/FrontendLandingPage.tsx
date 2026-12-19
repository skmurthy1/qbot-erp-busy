import { PaperBackground } from '@/components/layout/PaperBackground';
import type { SitePage } from '@/lib/route';
import { DemoVideoSection } from './DemoVideoSection';
import { FeatureGrid } from './FeatureGrid';
import { GatewaySection } from './GatewaySection';
import { Hero } from './Hero';
import { LandingFooter } from './LandingFooter';
import { LandingHeader } from './LandingHeader';
import { PricingSection } from './PricingSection';
import { PrivacyPolicy } from './PrivacyPolicy';
import { SiteOverview } from './SiteOverview';
import { SitePageIntro } from './SitePageIntro';
import { useAppState } from '@/state/AppStateProvider';

export function FrontendLandingPage({ sitePage }: { sitePage: SitePage }) {
  const { trialDays } = useAppState();

  return (
    <PaperBackground>
      <LandingHeader page={sitePage} />
      <main>
        {sitePage === 'home' ? (
          <>
            <Hero trialDays={trialDays} />
            <SiteOverview />
          </>
        ) : null}

        {sitePage === 'product' ? (
          <>
            <SitePageIntro
              kicker="Product"
              title="Everything the day book touches, in one place."
              lede="Masters, vouchers, GST returns and the migration that brings your BUSY history across. Each screen is built around something a shop actually does."
            />
            <FeatureGrid showHeading={false} />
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
          </>
        ) : null}

        {sitePage === 'pricing' ? (
          <>
            <SitePageIntro
              kicker="Pricing"
              title="Plans that fit the firm."
              lede="Monthly or yearly billing, with a trial on every plan. Switch cycles here without a sales call."
            />
            <PricingSection showHeading={false} />
          </>
        ) : null}

        {sitePage === 'portals' ? (
          <>
            <SitePageIntro
              kicker="Portals"
              title="Two doors. One ledger."
              lede="The same books, viewed from the shop floor or from the CA firm's desk. Pick the door that matches how you work."
            />
            <GatewaySection showHeading={false} />
          </>
        ) : null}

        {sitePage === 'privacy' ? <PrivacyPolicy /> : null}
      </main>
      <LandingFooter />
    </PaperBackground>
  );
}
