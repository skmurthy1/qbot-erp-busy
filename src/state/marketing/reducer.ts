import type {
  MarketingAsset,
  MarketingMetrics,
  MarketingPost,
  MarketingSettings,
  MarketingState,
  PostLogEntry,
  PostStatus,
  SocialChannel,
} from '@/types/marketing';
import { movePostToDate } from '@/lib/marketing/schedule';

export type MarketingAction =
  | { type: 'marketing/replace'; state: MarketingState }
  | { type: 'marketing/reset'; state: MarketingState }
  | { type: 'post/create'; posts: MarketingPost[] }
  | { type: 'post/update'; id: string; patch: Partial<MarketingPost>; log?: PostLogEntry }
  | { type: 'post/delete'; ids: string[] }
  | { type: 'post/duplicate'; copies: MarketingPost[] }
  | { type: 'post/approve'; ids: string[] }
  | { type: 'post/requestApproval'; ids: string[] }
  | { type: 'post/schedule'; ids: string[]; scheduledFor: string }
  | { type: 'post/unschedule'; ids: string[] }
  | { type: 'post/moveDate'; ids: string[]; dateKey: string }
  | { type: 'post/publishStart'; id: string }
  | { type: 'post/publishSuccess'; id: string; permalink: string; publishedAt: string }
  | { type: 'post/publishFail'; id: string; message: string }
  | { type: 'post/cancel'; ids: string[] }
  | { type: 'post/complete'; ids: string[] }
  | { type: 'post/metrics'; id: string; metrics: MarketingMetrics }
  | { type: 'post/note'; id: string; notes: string }
  | { type: 'asset/add'; assets: MarketingAsset[] }
  | { type: 'asset/update'; id: string; patch: Partial<MarketingAsset> }
  | { type: 'asset/delete'; id: string }
  | { type: 'account/toggle'; platform: SocialChannel }
  | { type: 'settings/update'; patch: Partial<MarketingSettings> }
  | { type: 'blocker/toggle'; id: string }
  | { type: 'posts/import'; posts: MarketingPost[]; mode: 'replace' | 'append' };

function stamp(): string {
  return new Date().toISOString();
}

function appendLog(post: MarketingPost, entry: PostLogEntry): MarketingPost {
  return {
    ...post,
    logs: [...post.logs, entry].slice(-60),
    updatedAt: entry.at,
  };
}

function mapPosts(
  state: MarketingState,
  ids: string[],
  mapper: (post: MarketingPost) => MarketingPost,
): MarketingState {
  const set = new Set(ids);
  return {
    ...state,
    posts: state.posts.map((post) => (set.has(post.id) ? mapper(post) : post)),
    updatedAt: stamp(),
  };
}

function setStatus(
  post: MarketingPost,
  status: PostStatus,
  entry: PostLogEntry,
): MarketingPost {
  return appendLog({ ...post, status }, entry);
}

export function marketingReducer(state: MarketingState, action: MarketingAction): MarketingState {
  switch (action.type) {
    case 'marketing/replace':
    case 'marketing/reset':
      return action.state;

    case 'post/create':
      return {
        ...state,
        posts: [...state.posts, ...action.posts],
        updatedAt: stamp(),
      };

    case 'post/update': {
      const at = stamp();
      return {
        ...state,
        posts: state.posts.map((post) => {
          if (post.id !== action.id) return post;
          const next = { ...post, ...action.patch, updatedAt: at };
          return action.log ? appendLog(next, action.log) : next;
        }),
        updatedAt: at,
      };
    }

    case 'post/delete': {
      const set = new Set(action.ids);
      return {
        ...state,
        posts: state.posts.filter((post) => !set.has(post.id)),
        updatedAt: stamp(),
      };
    }

    case 'post/duplicate':
      return {
        ...state,
        posts: [...state.posts, ...action.copies],
        updatedAt: stamp(),
      };

    case 'post/approve':
      return mapPosts(state, action.ids, (post) =>
        setStatus(post, 'approved', {
          at: stamp(),
          kind: 'approval',
          message: 'Approved for scheduling (simulation).',
        }),
      );

    case 'post/requestApproval':
      return mapPosts(state, action.ids, (post) =>
        setStatus(post, 'in_review', {
          at: stamp(),
          kind: 'approval',
          message: 'Sent for approval.',
        }),
      );

    case 'post/schedule':
      return mapPosts(state, action.ids, (post) =>
        setStatus(
          {
            ...post,
            scheduledFor: action.scheduledFor,
            plannedFor: post.plannedFor ?? action.scheduledFor,
          },
          'scheduled',
          {
            at: stamp(),
            kind: 'scheduled',
            message: `Scheduled for ${action.scheduledFor} (simulation).`,
          },
        ),
      );

    case 'post/unschedule':
      return mapPosts(state, action.ids, (post) =>
        setStatus(
          { ...post, scheduledFor: null },
          'approved',
          {
            at: stamp(),
            kind: 'scheduled',
            message: 'Removed from the simulated queue.',
          },
        ),
      );

    case 'post/moveDate':
      return mapPosts(state, action.ids, (post) => {
        const moved = movePostToDate(post, action.dateKey);
        return appendLog(
          { ...post, ...moved },
          {
            at: stamp(),
            kind: 'moved',
            message: `Moved to ${action.dateKey}.`,
          },
        );
      });

    case 'post/publishStart':
      return mapPosts(state, [action.id], (post) =>
        setStatus(post, 'publishing', {
          at: stamp(),
          kind: 'publishing',
          message: 'Simulated publish started.',
        }),
      );

    case 'post/publishSuccess':
      return mapPosts(state, [action.id], (post) =>
        setStatus(
          {
            ...post,
            permalink: action.permalink,
            publishedAt: action.publishedAt,
            status: 'published',
          },
          'published',
          {
            at: action.publishedAt,
            kind: 'published',
            message: `Simulated publish complete · ${action.permalink}`,
          },
        ),
      );

    case 'post/publishFail':
      return mapPosts(state, [action.id], (post) =>
        setStatus(post, 'failed', {
          at: stamp(),
          kind: 'failed',
          message: action.message,
        }),
      );

    case 'post/cancel':
      return mapPosts(state, action.ids, (post) =>
        setStatus(post, 'cancelled', {
          at: stamp(),
          kind: 'edited',
          message: 'Cancelled before publishing.',
        }),
      );

    case 'post/complete':
      return mapPosts(state, action.ids, (post) => {
        const at = stamp();
        return setStatus(
          { ...post, completedAt: at },
          'completed',
          {
            at,
            kind: 'completed',
            message: 'Manual task marked complete. Nothing was sent automatically.',
          },
        );
      });

    case 'post/metrics':
      return mapPosts(state, [action.id], (post) =>
        appendLog(
          { ...post, metrics: action.metrics },
          {
            at: action.metrics.enteredAt,
            kind: 'metrics',
            message: 'Metrics entered manually.',
          },
        ),
      );

    case 'post/note':
      return mapPosts(state, [action.id], (post) =>
        appendLog(
          { ...post, notes: action.notes },
          {
            at: stamp(),
            kind: 'note',
            message: 'Note updated.',
          },
        ),
      );

    case 'asset/add':
      return {
        ...state,
        assets: [...state.assets, ...action.assets],
        updatedAt: stamp(),
      };

    case 'asset/update':
      return {
        ...state,
        assets: state.assets.map((asset) =>
          asset.id === action.id ? { ...asset, ...action.patch } : asset,
        ),
        updatedAt: stamp(),
      };

    case 'asset/delete':
      return {
        ...state,
        assets: state.assets.filter((asset) => asset.id !== action.id),
        posts: state.posts.map((post) =>
          post.mediaIds.includes(action.id)
            ? { ...post, mediaIds: post.mediaIds.filter((id) => id !== action.id) }
            : post,
        ),
        updatedAt: stamp(),
      };

    case 'account/toggle':
      return {
        ...state,
        accounts: state.accounts.map((account) =>
          account.platform === action.platform
            ? { ...account, connected: !account.connected }
            : account,
        ),
        updatedAt: stamp(),
      };

    case 'settings/update':
      return {
        ...state,
        settings: { ...state.settings, ...action.patch },
        updatedAt: stamp(),
      };

    case 'blocker/toggle':
      return {
        ...state,
        blockers: state.blockers.map((blocker) =>
          blocker.id === action.id ? { ...blocker, done: !blocker.done } : blocker,
        ),
        updatedAt: stamp(),
      };

    case 'posts/import':
      return {
        ...state,
        posts: action.mode === 'replace' ? action.posts : [...state.posts, ...action.posts],
        updatedAt: stamp(),
      };

    default:
      return state;
  }
}
