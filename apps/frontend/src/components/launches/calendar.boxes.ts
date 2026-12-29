import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { groupBy, partition, sortBy } from 'lodash';
import type { Integration, Post, Tags } from '@prisma/client';
import {
  CalendarOutcome,
  calendarOutcomeBadge,
} from '@gitroom/frontend/components/launches/calendar.outcome';

dayjs.extend(utc);

export type CalendarPost = Post & {
  integration: Integration;
  tags: {
    tag: Tags;
  }[];
  // first attachment, only sent to the calendar
  thumbnail?: string | null;
  isVideo?: boolean;
  // only on the projection of a pipeline item that is still queued
  pipelineItemId?: string;
  // the real date of a recurring post, publishDate is the repeat
  actualDate?: string;
};

export interface CalendarBox {
  key: string;
  channels: { post: CalendarPost; outcome: CalendarOutcome | null }[];
  // the channel whose text and media represent the box
  display: CalendarPost;
  outcome: CalendarOutcome | null;
}

const publishTime = (post: CalendarPost) =>
  dayjs.utc(post.publishDate).valueOf();

// One box per post: the channels created together (same batch or, without one,
// the same group) that go out at the same time.
export const groupCalendarPosts = (
  posts: CalendarPost[],
  now: Date = new Date()
): CalendarBox[] => {
  // a channel added to a pipeline later has no batch, the rest of its group can
  const groupBatches = new Map(
    posts
      .filter((post) => post.batchId)
      .map((post) => [post.group, post.batchId])
  );

  const boxes = new Map<string, CalendarPost[]>();
  for (const post of sortBy(posts, [
    publishTime,
    'integration.providerIdentifier',
    'integration.id',
    'id',
  ])) {
    const together =
      post.batchId || groupBatches.get(post.group) || post.group;
    // a channel that repeats goes to the next box
    let repeat = 0;
    let key: string;
    do {
      key = `${together}-${publishTime(post)}-${repeat++}`;
    } while (
      boxes.get(key)?.some((p) => p.integration.id === post.integration.id)
    );
    boxes.set(key, [...(boxes.get(key) || []), post]);
  }

  return [...boxes.entries()].map(([key, boxPosts]) => {
    const channels = boxPosts.map((post) => ({
      post,
      outcome: calendarOutcomeBadge(post.state, post.publishDate, now),
    }));
    return {
      key,
      channels,
      display: boxPosts.find((post) => post.thumbnail) || boxPosts[0],
      outcome: channels.some(({ outcome }) => outcome === 'ERROR')
        ? 'ERROR'
        : channels.every(({ outcome }) => outcome === 'PUBLISHED')
        ? 'PUBLISHED'
        : null,
    };
  });
};

// The channels to ask about before a move: scheduling them publishes again. A
// failed one can be live too, when the platform never confirmed it.
export const alreadyWentOut = (post: CalendarPost, now: Date = new Date()) =>
  !post.pipelineItemId &&
  (post.state === 'PUBLISHED' ||
    post.state === 'ERROR' ||
    (post.state === 'QUEUE' &&
      dayjs.utc(post.actualDate || post.publishDate).isBefore(now)));

// The requests that move the channels of a box. `answer` is only for the
// channels in `asked`. The others never send republish, so the server refuses
// them when they were published after the calendar loaded.
export const moveRequests = (
  posts: CalendarPost[],
  date: string,
  asked: CalendarPost[],
  answer: 'schedule' | 'update'
) => {
  const [queued, scheduled] = partition(posts, (post) => post.pipelineItemId);
  return [
    ...Object.entries(groupBy(queued, 'pipelineItemId')).map(
      ([itemId, itemPosts]) => ({
        posts: itemPosts,
        url: `/pipelines/items/${itemId}/schedule`,
        method: 'POST',
        body: { date },
      })
    ),
    ...scheduled.map((post) => {
      const action = asked.includes(post) ? answer : 'schedule';
      return {
        posts: [post],
        url: `/posts/${post.id}/date`,
        method: 'PUT',
        body: {
          date,
          action,
          ...(asked.includes(post) && action === 'schedule'
            ? { republish: true }
            : {}),
        },
      };
    }),
  ];
};
