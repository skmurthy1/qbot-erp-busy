import type { MarketingPost } from '@/types/marketing';
import { Table, Td, Th, THead, Tr } from '@/components/ui/Table';
import { formatIst, postMoment } from '@/lib/marketing/schedule';
import { ChannelChip, EmptyState, PostStatusDot } from './primitives';

export function CalendarList({
  posts,
  onOpenPost,
}: {
  posts: MarketingPost[];
  onOpenPost: (id: string) => void;
}) {
  const rows = [...posts].sort((left, right) =>
    (postMoment(left) ?? '').localeCompare(postMoment(right) ?? ''),
  );

  if (rows.length === 0) {
    return (
      <EmptyState
        title="No posts match these filters"
        description="Clear one of the filters or switch to another month."
      />
    );
  }

  return (
    <Table minWidth={860}>
      <THead>
        <tr>
          <Th>When (IST)</Th>
          <Th>Channel</Th>
          <Th>Post</Th>
          <Th>Track</Th>
          <Th>Pillar</Th>
          <Th>Status</Th>
          <Th>Asset</Th>
        </tr>
      </THead>
      <tbody>
        {rows.map((post) => (
          <Tr key={post.id}>
            <Td mono className="whitespace-nowrap text-[11px]">
              {formatIst(postMoment(post))}
            </Td>
            <Td>
              <ChannelChip channel={post.channel} />
            </Td>
            <Td>
              <button
                type="button"
                onClick={() => onOpenPost(post.id)}
                className="max-w-[320px] truncate text-left text-xs underline decoration-border underline-offset-4 hover:decoration-primary"
              >
                {post.hook || post.assetCode}
              </button>
              {post.groupId ? (
                <span className="ml-2 font-mono text-[8px] uppercase tracking-[0.12em] text-brand-amber">
                  group
                </span>
              ) : null}
            </Td>
            <Td className="text-xs">{post.track}</Td>
            <Td className="max-w-[170px] truncate text-xs text-muted-foreground">{post.pillar}</Td>
            <Td>
              <PostStatusDot status={post.status} />
            </Td>
            <Td mono className="text-[10px] text-muted-foreground">
              {post.assetCode}
            </Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}
