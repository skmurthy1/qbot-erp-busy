import type { MarketingPost } from '@/types/marketing';
import { useToast } from '@/components/ui/Toast';
import { uid } from '@/lib/id';
import { channelMeta } from '@/lib/marketing/channels';
import { istInputToIso } from '@/lib/marketing/schedule';
import {
  canApprove,
  canPublish,
  canSchedule,
  validateForApproval,
  validateForPublish,
  validateForSchedule,
} from '@/lib/marketing/transitions';
import { useMarketing } from '@/state/marketing/MarketingProvider';

function firstError(errors: string[]): string {
  return errors[0] ?? 'This action is not available for the current status.';
}

export function usePostActions() {
  const { state, dispatch, publishNow } = useMarketing();
  const { toast } = useToast();

  const approve = (post: MarketingPost): boolean => {
    if (!canApprove(post.status)) {
      toast('Only drafts, planned, in-review or held posts can be approved.', 'error');
      return false;
    }
    const errors = validateForApproval(post);
    if (errors.length > 0) {
      toast(firstError(errors), 'error');
      return false;
    }
    dispatch({ type: 'post/approve', ids: [post.id] });
    toast('Approved. Nothing has been sent.', 'success');
    return true;
  };

  const requestApproval = (post: MarketingPost): boolean => {
    if (['in_review', 'approved', 'published', 'completed', 'cancelled'].includes(post.status)) {
      toast('This post is already past the review step.', 'error');
      return false;
    }
    dispatch({ type: 'post/requestApproval', ids: [post.id] });
    toast('Sent for approval.');
    return true;
  };

  const schedule = (post: MarketingPost, inputValue: string): boolean => {
    const scheduledFor = istInputToIso(inputValue);
    if (!scheduledFor) {
      toast('Choose an IST date and time.', 'error');
      return false;
    }
    if (!canSchedule(post.status, state.settings.approvalRequired)) {
      toast(
        state.settings.approvalRequired
          ? 'Approve this post before scheduling it.'
          : 'This status cannot be scheduled.',
        'error',
      );
      return false;
    }
    const errors = validateForSchedule({ ...post, scheduledFor }, state.assets);
    if (errors.length > 0) {
      toast(firstError(errors), 'error');
      return false;
    }
    dispatch({ type: 'post/schedule', ids: [post.id], scheduledFor });
    toast('Scheduled in the simulated queue.', 'success');
    return true;
  };

  const unschedule = (post: MarketingPost): void => {
    dispatch({ type: 'post/unschedule', ids: [post.id] });
    toast('Removed from the simulated queue.');
  };

  const publish = (post: MarketingPost): boolean => {
    if (post.channelKind !== 'social') {
      toast('Manual channels are tasks. Mark the task complete instead.', 'error');
      return false;
    }
    const account = state.accounts.find((item) => item.platform === post.channel);
    if (!account?.connected) {
      toast(`${post.channel} is disconnected in this simulation. Reconnect it in Setup.`, 'error');
      return false;
    }
    if (!canPublish(post.status, state.settings.approvalRequired)) {
      toast('Approve this post before publishing it.', 'error');
      return false;
    }
    const errors = validateForPublish(post, state.assets, state.settings.approvalRequired);
    if (errors.length > 0) {
      toast(firstError(errors), 'error');
      return false;
    }
    if (!publishNow(post.id)) {
      toast('This simulated publish is already running.', 'error');
      return false;
    }
    toast(`Simulated publish started for ${post.channel}.`);
    return true;
  };

  const retry = (post: MarketingPost): void => {
    if (post.status !== 'failed') return;
    dispatch({
      type: 'post/schedule',
      ids: [post.id],
      scheduledFor: new Date().toISOString(),
    });
    toast('Retry queued. It runs at the next due check, or use Run due now.', 'success');
  };

  const complete = (post: MarketingPost): void => {
    dispatch({ type: 'post/complete', ids: [post.id] });
    toast('Task marked complete. No message was sent.', 'success');
  };

  const cancel = (post: MarketingPost): void => {
    dispatch({ type: 'post/cancel', ids: [post.id] });
    toast('Post cancelled.');
  };

  const move = (post: MarketingPost, dateKey: string): void => {
    dispatch({ type: 'post/moveDate', ids: [post.id], dateKey });
    toast(`Moved to ${dateKey}.`);
  };

  const remove = (post: MarketingPost): void => {
    dispatch({ type: 'post/delete', ids: [post.id] });
    toast('Post deleted.');
  };

  const duplicate = (post: MarketingPost): MarketingPost => {
    const at = new Date().toISOString();
    const copy: MarketingPost = {
      ...post,
      id: uid('post'),
      groupId: null,
      status: 'draft',
      scheduledFor: null,
      publishedAt: undefined,
      completedAt: undefined,
      permalink: undefined,
      metrics: undefined,
      source: 'composer',
      logs: [{ at, kind: 'created', message: `Duplicated from ${post.assetCode}.` }],
      createdAt: at,
      updatedAt: at,
    };
    dispatch({ type: 'post/duplicate', copies: [copy] });
    toast('Duplicated as a draft.');
    return copy;
  };

  const note = (post: MarketingPost, text: string): void => {
    dispatch({ type: 'post/note', id: post.id, notes: text });
    toast('Note saved.');
  };

  return {
    approve,
    requestApproval,
    schedule,
    unschedule,
    publish,
    retry,
    complete,
    cancel,
    move,
    remove,
    duplicate,
    note,
    approvalRequired: state.settings.approvalRequired,
    connectedAccounts: state.accounts.filter((account) => account.connected).length,
    channelNote: (post: MarketingPost) => channelMeta(post.channel).note,
  };
}
