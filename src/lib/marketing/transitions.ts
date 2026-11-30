import type {
  MarketingAsset,
  MarketingPost,
  PostStatus,
} from '@/types/marketing';
import { channelMeta, composeText } from './channels';
import { hasHardViolation, lintPost } from './claims';

export type StatusTone = 'muted' | 'info' | 'success' | 'warning' | 'danger';

export interface StatusMeta {
  label: string;
  tone: StatusTone;
  description: string;
}

export const STATUS_META: Record<PostStatus, StatusMeta> = {
  draft: { label: 'Draft', tone: 'muted', description: 'Not on the calendar yet.' },
  planned: { label: 'Planned', tone: 'info', description: 'On the 90-day calendar.' },
  in_review: { label: 'In review', tone: 'warning', description: 'Waiting for approval.' },
  approved: { label: 'Approved', tone: 'success', description: 'Ready to schedule.' },
  scheduled: { label: 'Scheduled', tone: 'info', description: 'Queued for simulated publishing.' },
  publishing: { label: 'Publishing', tone: 'warning', description: 'Simulated publish in progress.' },
  published: { label: 'Published', tone: 'success', description: 'Simulated publish completed.' },
  failed: { label: 'Failed', tone: 'danger', description: 'Simulated publish failed; retry is safe.' },
  hold: { label: 'On hold', tone: 'warning', description: 'Paused by the owner.' },
  completed: { label: 'Completed', tone: 'success', description: 'Manual task marked done.' },
  cancelled: { label: 'Cancelled', tone: 'muted', description: 'Cancelled before publishing.' },
};

export const STATUS_ORDER: PostStatus[] = [
  'draft',
  'planned',
  'in_review',
  'approved',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'hold',
  'completed',
  'cancelled',
];

export function isEditable(status: PostStatus): boolean {
  return ['draft', 'planned', 'in_review', 'approved', 'failed', 'hold'].includes(status);
}

export function canApprove(status: PostStatus): boolean {
  return ['draft', 'planned', 'in_review', 'hold'].includes(status);
}

export function canSchedule(status: PostStatus, approvalRequired: boolean): boolean {
  if (approvalRequired) return status === 'approved';
  return ['draft', 'planned', 'approved', 'failed', 'hold'].includes(status);
}

export function canPublish(status: PostStatus, approvalRequired: boolean): boolean {
  if (approvalRequired) return ['approved', 'scheduled', 'failed'].includes(status);
  return ['draft', 'planned', 'approved', 'scheduled', 'failed'].includes(status);
}

export function isDone(status: PostStatus): boolean {
  return status === 'published' || status === 'completed';
}

export function isOpen(status: PostStatus): boolean {
  return !['published', 'completed', 'cancelled'].includes(status);
}

export function postText(post: MarketingPost): string {
  return composeText(post);
}

export function postMedia(post: MarketingPost, assets: MarketingAsset[]): MarketingAsset[] {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  return post.mediaIds
    .map((id) => byId.get(id))
    .filter((asset): asset is MarketingAsset => Boolean(asset));
}

export function validateCopy(post: MarketingPost): string[] {
  const errors: string[] = [];
  if (!post.hook.trim() && !post.caption.trim()) {
    errors.push('Add a hook or caption before this leaves draft.');
  }
  const violations = lintPost(post);
  if (hasHardViolation(violations)) {
    const ids = Array.from(
      new Set(violations.filter((v) => v.severity === 'hard').map((v) => v.ruleId)),
    );
    errors.push(`Claims check blocks this copy (${ids.join(', ')}).`);
  }
  const meta = channelMeta(post.channel);
  const text = postText(post);
  if (meta.kind === 'social' && text.length > meta.maxChars) {
    errors.push(`${post.channel} allows ${meta.maxChars} characters; this draft has ${text.length}.`);
  }
  return errors;
}

export function validateForApproval(post: MarketingPost): string[] {
  return validateCopy(post);
}

export function validateForSchedule(post: MarketingPost, assets: MarketingAsset[]): string[] {
  const errors = validateCopy(post);
  if (post.channelKind !== 'social') {
    errors.push('Manual channels are tasks; mark them complete instead of scheduling.');
    return errors;
  }
  if (!post.scheduledFor) {
    errors.push('Choose a date and time to schedule this post.');
  }
  const media = postMedia(post, assets);
  const meta = channelMeta(post.channel);
  if (meta.requiresMedia && media.length === 0) {
    errors.push(`${post.channel} needs an image or video before scheduling.`);
  }
  if (meta.requiresVideo && media.length > 0 && !media.some((asset) => asset.kind === 'video')) {
    errors.push(`${post.channel} needs a video file.`);
  }
  if (post.channel === 'X' && media.filter((asset) => asset.kind !== 'video').length > meta.maxImages) {
    errors.push(`X allows up to ${meta.maxImages} images.`);
  }
  return errors;
}

export function validateForPublish(
  post: MarketingPost,
  assets: MarketingAsset[],
  approvalRequired: boolean,
): string[] {
  const errors = validateCopy(post);
  if (post.channelKind !== 'social') {
    errors.push('Manual channels cannot be published. Mark the task complete.');
    return errors;
  }
  if (post.status === 'scheduled' || post.status === 'approved') {
    // fine
  } else if (approvalRequired) {
    errors.push('Approve this post before publishing.');
  }
  const media = postMedia(post, assets);
  const meta = channelMeta(post.channel);
  if (meta.requiresMedia && media.length === 0) {
    errors.push(`${post.channel} needs an image or video before publishing.`);
  }
  if (meta.requiresVideo && media.length > 0 && !media.some((asset) => asset.kind === 'video')) {
    errors.push(`${post.channel} needs a video file.`);
  }
  return errors;
}

export function buildSchedule(
  post: MarketingPost,
  scheduledFor: string,
): Pick<MarketingPost, 'scheduledFor' | 'plannedFor'> {
  return {
    scheduledFor,
    plannedFor: post.plannedFor ?? scheduledFor,
  };
}
