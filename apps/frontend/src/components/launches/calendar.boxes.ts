import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { sortBy } from 'lodash';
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
