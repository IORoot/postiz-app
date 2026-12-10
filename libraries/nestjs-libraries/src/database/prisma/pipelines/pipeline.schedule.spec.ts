import {
  getQueuedPipelinePostDates,
  pageProjectedPosts,
} from './pipeline.schedule';

const everyDayAtMidnight = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
  dayOfWeek,
  minuteOfDay: 0,
}));

const from = new Date('2026-06-01T12:00:00.000Z');

describe('getQueuedPipelinePostDates', () => {
  it('projects each queued item onto its upcoming slot, in queue order', () => {
    const dates = getQueuedPipelinePostDates(
      [
        {
          timezone: 'UTC',
          scheduleSlots: everyDayAtMidnight,
          queueItems: [
            { id: 'item-1', posts: [{ id: 'post-1' }] },
            { id: 'item-2', posts: [{ id: 'post-2' }, { id: 'post-3' }] },
          ],
        },
      ],
      from
    );

    expect(dates.get('post-1')?.toISOString()).toBe('2026-06-02T00:00:00.000Z');
    expect(dates.get('post-2')?.toISOString()).toBe('2026-06-03T00:00:00.000Z');
    expect(dates.get('post-3')?.toISOString()).toBe('2026-06-03T00:00:00.000Z');
  });

  it('projects nothing for a pipeline without schedule slots', () => {
    const dates = getQueuedPipelinePostDates(
      [
        {
          timezone: 'UTC',
          scheduleSlots: [],
          queueItems: [{ id: 'item-1', posts: [{ id: 'post-1' }] }],
        },
      ],
      from
    );

    expect(dates.size).toBe(0);
  });
});

describe('pageProjectedPosts', () => {
  const at = (iso: string) => new Date(iso);
  const post = (id: string, publishDate: Date) => ({ id, publishDate });

  // Stored dates are the calendar's order before projection; queued-old is
  // stored in the past but projected onto the earliest upcoming slot.
  const posts = [
    post('scheduled-jun-5', at('2026-06-05T00:00:00.000Z')),
    post('queued-old', at('2026-01-01T00:00:00.000Z')),
    post('scheduled-jun-3', at('2026-06-03T00:00:00.000Z')),
    post('scheduled-jun-10', at('2026-06-10T00:00:00.000Z')),
  ];
  const projected = new Map([
    ['queued-old', at('2026-06-02T00:00:00.000Z')],
  ]);

  it('replaces a queued post date with its projected slot before sorting', () => {
    const result = pageProjectedPosts(posts, projected, 0, 10);

    expect(result.posts.map((item) => item.id)).toEqual([
      'queued-old',
      'scheduled-jun-3',
      'scheduled-jun-5',
      'scheduled-jun-10',
    ]);
    expect(result.posts[0].publishDate.toISOString()).toBe(
      '2026-06-02T00:00:00.000Z'
    );
  });

  it('pages the globally sorted list, so a projected post leads page 0', () => {
    const first = pageProjectedPosts(posts, projected, 0, 2);
    const second = pageProjectedPosts(posts, projected, 1, 2);

    expect(first.posts.map((item) => item.id)).toEqual([
      'queued-old',
      'scheduled-jun-3',
    ]);
    expect(second.posts.map((item) => item.id)).toEqual([
      'scheduled-jun-5',
      'scheduled-jun-10',
    ]);
    expect(first).toEqual(
      expect.objectContaining({ total: 4, page: 0, limit: 2, hasMore: true })
    );
    expect(second).toEqual(
      expect.objectContaining({ total: 4, page: 1, limit: 2, hasMore: false })
    );
  });

  it('keeps every page disjoint and complete when projected dates tie', () => {
    const tied = [
      post('b', at('2026-06-04T00:00:00.000Z')),
      post('a', at('2026-06-04T00:00:00.000Z')),
      post('c', at('2026-06-04T00:00:00.000Z')),
    ];

    const ids = [0, 1, 2].flatMap(
      (page) =>
        pageProjectedPosts(tied, new Map(), page, 1).posts.map(
          (item) => item.id
        )
    );

    expect(ids).toEqual(['a', 'b', 'c']);
  });

  it('leaves posts without a projection on their stored date', () => {
    const result = pageProjectedPosts(posts, new Map(), 0, 10);

    expect(result.posts.map((item) => item.id)).toEqual([
      'queued-old',
      'scheduled-jun-3',
      'scheduled-jun-5',
      'scheduled-jun-10',
    ]);
    expect(result.posts[0].publishDate.toISOString()).toBe(
      '2026-01-01T00:00:00.000Z'
    );
  });
});
