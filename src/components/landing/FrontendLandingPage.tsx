import { PaperBackground } from '@/components/layout/PaperBackground';
import { openAdminConsole } from '@/lib/adminWindow';
import { DemoVideoSection } from './DemoVideoSection';
import { FeatureGrid } from './FeatureGrid';
import { GatewaySection } from './GatewaySection';
import { Hero } from './Hero';
import { LandingFooter } from './LandingFooter';
import { LandingHeader } from './LandingHeader';
import { PricingSection } from './PricingSection';
import { useAppState } from '@/state/AppStateProvider';

export function FrontendLandingPage() {
  const { trialDays } = useAppState();
  const openAdmin = () => openAdminConsole('clients');

  return (
    <PaperBackground>
      <LandingHeader onAdminClick={openAdmin} />
      <main>
        <Hero trialDays={trialDays} />
        <FeatureGrid />
        <DemoVideoSection />
        <GatewaySection onAdminClick={openAdmin} />
        <PricingSection />
      </main>
      <LandingFooter onAdminClick={openAdmin} />
    </PaperBackground>
  );
}
