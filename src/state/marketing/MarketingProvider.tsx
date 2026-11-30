import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MarketingPost, MarketingState } from '@/types/marketing';
import { isSocialChannel } from '@/lib/marketing/channels';
import { clearMediaStore } from '@/lib/marketing/assetStore';
import { simulatedPermalink, SimulatedPublisher } from '@/services/marketingPublisher';
import { createSeedState } from './seed';
import { marketingReducer, type MarketingAction } from './reducer';
import {
  clearMarketingState,
  loadMarketingState,
  saveMarketingState,
  type SaveResult,
} from './storage';

interface MarketingContextValue {
  state: MarketingState;
  dispatch: React.Dispatch<MarketingAction>;
  saveStatus: SaveResult;
  runDueNow: () => number;
  publishNow: (postId: string) => boolean;
  resetStudio: () => Promise<void>;
}

const MarketingContext = createContext<MarketingContextValue | null>(null);

const publisher = new SimulatedPublisher();

function repairPublishing(state: MarketingState): MarketingState {
  const at = new Date().toISOString();
  let changed = false;
  const posts = state.posts.map((post) => {
    if (post.status !== 'publishing') return post;
    changed = true;
    return {
      ...post,
      status: 'published' as const,
      publishedAt: post.publishedAt ?? at,
      permalink: post.permalink ?? simulatedPermalink(post),
      logs: [
        ...post.logs,
        {
          at,
          kind: 'published' as const,
          message: 'Recovered after reload: the simulated publish had already been queued.',
        },
      ].slice(-60),
      updatedAt: at,
    };
  });
  return changed ? { ...state, posts, updatedAt: at } : state;
}

function initState(): MarketingState {
  const loaded = loadMarketingState();
  return loaded ? repairPublishing(loaded) : createSeedState();
}

export function MarketingProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(marketingReducer, undefined, initState);
  const [saveStatus, setSaveStatus] = useState<SaveResult>('ok');

  const stateRef = useRef(state);
  stateRef.current = state;

  const inFlight = useRef<Set<string>>(new Set());
  const timers = useRef<Set<number>>(new Set());

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSaveStatus(saveMarketingState(state));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [state]);

  const startPublish = useCallback(
    (post: MarketingPost, shouldFail: boolean) => {
      if (inFlight.current.has(post.id)) return;
      inFlight.current.add(post.id);
      dispatch({ type: 'post/publishStart', id: post.id });

      const timer = window.setTimeout(() => {
        timers.current.delete(timer);
        inFlight.current.delete(post.id);
        if (shouldFail) {
          dispatch({
            type: 'post/publishFail',
            id: post.id,
            message: 'Simulated failure: the publisher returned an error. Retry is safe.',
          });
          return;
        }
        void publisher
          .publish(post)
          .then((result) => {
            dispatch({
              type: 'post/publishSuccess',
              id: post.id,
              permalink: result.permalink,
              publishedAt: result.publishedAt,
            });
          })
          .catch((error: unknown) => {
            dispatch({
              type: 'post/publishFail',
              id: post.id,
              message:
                error instanceof Error
                  ? error.message
                  : 'Simulated publish failed. Retry is safe.',
            });
          });
      }, 650);

      timers.current.add(timer);
    },
    [dispatch],
  );

  const runDue = useCallback(
    (consumeFailure: boolean): number => {
      const current = stateRef.current;
      const now = new Date().toISOString();
      const due = current.posts
        .filter((post) => {
          if (post.status !== 'scheduled' || !post.scheduledFor) return false;
          if (!isSocialChannel(post.channel)) return false;
          if (post.scheduledFor > now) return false;
          if (inFlight.current.has(post.id)) return false;
          return current.accounts.some(
            (account) => account.platform === post.channel && account.connected,
          );
        })
        .sort((left, right) => (left.scheduledFor ?? '').localeCompare(right.scheduledFor ?? ''))
        .slice(0, 10);

      if (due.length === 0) return 0;

      let failRemaining = consumeFailure && current.settings.failNextPublish;
      due.forEach((post) => {
        const shouldFail = failRemaining;
        if (failRemaining) {
          failRemaining = false;
        }
        startPublish(post, shouldFail);
      });

      if (current.settings.failNextPublish && consumeFailure) {
        dispatch({ type: 'settings/update', patch: { failNextPublish: false } });
      }
      dispatch({ type: 'settings/update', patch: { lastRunAt: now } });
      return due.length;
    },
    [dispatch, startPublish],
  );

  const runDueNow = useCallback(() => runDue(true), [runDue]);

  const publishNow = useCallback(
    (postId: string): boolean => {
      const current = stateRef.current;
      const post = current.posts.find((item) => item.id === postId);
      if (!post || inFlight.current.has(post.id)) return false;
      const shouldFail = current.settings.failNextPublish;
      startPublish(post, shouldFail);
      if (shouldFail) {
        dispatch({ type: 'settings/update', patch: { failNextPublish: false } });
      }
      return true;
    },
    [dispatch, startPublish],
  );

  useEffect(() => {
    if (!state.settings.autoRunDue) return;
    const first = window.setTimeout(() => runDue(false), 1400);
    const interval = window.setInterval(() => runDue(false), 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [state.settings.autoRunDue, runDue]);

  useEffect(() => {
    const active = timers.current;
    return () => {
      for (const timer of active) window.clearTimeout(timer);
      active.clear();
    };
  }, []);

  const resetStudio = useCallback(async () => {
    clearMarketingState();
    await clearMediaStore().catch(() => undefined);
    dispatch({ type: 'marketing/reset', state: createSeedState() });
  }, [dispatch]);

  const value = useMemo<MarketingContextValue>(
    () => ({ state, dispatch, saveStatus, runDueNow, publishNow, resetStudio }),
    [state, dispatch, saveStatus, runDueNow, publishNow, resetStudio],
  );

  return <MarketingContext.Provider value={value}>{children}</MarketingContext.Provider>;
}

export function useMarketing(): MarketingContextValue {
  const context = useContext(MarketingContext);
  if (!context) {
    throw new Error('useMarketing must be used inside MarketingProvider.');
  }
  return context;
}
