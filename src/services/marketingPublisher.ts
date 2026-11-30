import type { MarketingPost } from '@/types/marketing';
import { channelMeta } from '@/lib/marketing/channels';

export interface PublishResult {
  permalink: string;
  publishedAt: string;
}

export interface Publisher {
  publish(post: MarketingPost): Promise<PublishResult>;
}

export function simulatedPermalink(post: MarketingPost): string {
  return `simulated://${channelMeta(post.channel).utmSource}/${post.id}`;
}

/**
 * The only publisher wired into this build. It never touches the network.
 * Swap this for a server-backed implementation when live publishing exists.
 */
export class SimulatedPublisher implements Publisher {
  async publish(post: MarketingPost): Promise<PublishResult> {
    await new Promise((resolve) => window.setTimeout(resolve, 850));
    return {
      permalink: simulatedPermalink(post),
      publishedAt: new Date().toISOString(),
    };
  }
}

/**
 * Deliberate placeholder. The studio is simulation-only until a server-side
 * proxy (for example Blotato) or platform OAuth apps are configured.
 */
export class LivePublisher implements Publisher {
  async publish(): Promise<PublishResult> {
    throw new Error(
      'Live publishing is not configured. This build is simulation-only and makes no network calls.',
    );
  }
}
