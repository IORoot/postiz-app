import {
  alreadyWentOut,
  groupCalendarPosts,
  moveRequests,
} from './calendar.boxes';

const now = new Date('2026-06-15T12:00:00.000Z');
const future = '2026-06-16T09:00:00.000Z';
const past = '2026-06-14T09:00:00.000Z';

const post = (id: string, channel: string, overrides: any = {}): any => ({
  id,
  group: `group-${id}`,
  batchId: null,
  publishDate: future,
  state: 'QUEUE',
  content: `text ${id}`,
  integration: { id: channel, providerIdentifier: channel, name: channel },
  tags: [],
  ...overrides,
});

const boxes = (posts: any[]) => groupCalendarPosts(posts, now);
// which posts ended up together
const ids = (posts: any[]) =>
  boxes(posts).map((box) => box.channels.map((channel) => channel.post.id));

describe('groupCalendarPosts', () => {
  it('combines the posts of one batch at the same time', () => {
    expect(
      ids([post('1', 'a', { batchId: 'b' }), post('2', 'c', { batchId: 'b' })])
    ).toEqual([['1', '2']]);
  });

  it('gives a moved channel its own box', () => {
    expect(
      ids([
        post('1', 'a', { batchId: 'b' }),
        post('2', 'c', { batchId: 'b' }),
        post('3', 'd', { batchId: 'b', publishDate: '2026-06-16T10:00:00.000Z' }),
      ])
    ).toEqual([['1', '2'], ['3']]);
  });

  it('reads a dragged date without a timezone as UTC', () => {
    expect(
      ids([
        post('1', 'a', { batchId: 'b' }),
        post('2', 'c', { batchId: 'b', publishDate: '2026-06-16T09:00:00' }),
      ])
    ).toEqual([['1', '2']]);
  });

  it('combines a pipeline group without a batch, queued and claimed', () => {
    const queued = { group: 'g', state: 'DRAFT', pipelineItemId: 'item' };
    const claimed = { group: 'h', state: 'PUBLISHED', publishDate: past };
    expect(
      ids([
        post('1', 'a', queued),
        post('2', 'c', queued),
        post('3', 'a', claimed),
        post('4', 'c', claimed),
      ])
    ).toEqual([
      ['3', '4'],
      ['1', '2'],
    ]);
  });

  it('keeps a channel without a batch with the rest of its group', () => {
    expect(
      ids([
        post('1', 'a', { group: 'g' }),
        post('2', 'c', { group: 'g', batchId: 'b' }),
      ])
    ).toEqual([['1', '2']]);
  });

  it('never combines unrelated posts with the same text and time', () => {
    expect(
      ids([
        post('1', 'a', { batchId: 'b', content: 'same' }),
        post('2', 'c', { batchId: 'd', content: 'same' }),
        post('3', 'a', { content: 'same' }),
        post('4', 'c', { content: 'same' }),
      ])
    ).toEqual([['1'], ['3'], ['2'], ['4']]);
  });

  it('gives a repeated channel its own box', () => {
    const grouped = boxes([
      post('1', 'a', { batchId: 'b' }),
      post('2', 'c', { batchId: 'b' }),
      post('3', 'a', { batchId: 'b' }),
    ]);
    expect(
      grouped.map((box) => box.channels.map((channel) => channel.post.id))
    ).toEqual([['1', '2'], ['3']]);
    expect(new Set(grouped.map((box) => box.key)).size).toBe(2);
  });

  it('shows a post split across two pages as a box on each page', () => {
    const posts = ['a', 'c', 'd'].map((channel, index) =>
      post(`${index + 1}`, channel, { batchId: 'b' })
    );
    expect(ids(posts.slice(0, 2))).toEqual([['1', '2']]);
    expect(ids(posts.slice(2))).toEqual([['3']]);
  });

  it('combines recurring posts on each date they repeat', () => {
    const next = '2026-06-23T09:00:00.000Z';
    const recurring = { batchId: 'b', intervalInDays: 7 };
    const grouped = boxes([
      post('1', 'a', recurring),
      post('1', 'a', { ...recurring, publishDate: next }),
      post('2', 'c', recurring),
      post('2', 'c', { ...recurring, publishDate: next }),
    ]);
    expect(
      grouped.map((box) => box.channels.map((channel) => channel.post.id))
    ).toEqual([
      ['1', '2'],
      ['1', '2'],
    ]);
    expect(new Set(grouped.map((box) => box.key)).size).toBe(2);
  });

  it('returns the same order however the posts were loaded', () => {
    const posts = [
      post('1', 'a', { batchId: 'b' }),
      post('2', 'c', { batchId: 'b' }),
      post('3', 'a', { batchId: 'b' }),
      post('4', 'a'),
      post('5', 'a', { publishDate: past }),
    ];
    expect(ids(posts)).toEqual([['5'], ['1', '2'], ['3'], ['4']]);
    expect(ids([...posts].reverse())).toEqual(ids(posts));
  });

  describe('outcome', () => {
    const outcome = (...states: string[]) => {
      const [box] = boxes(
        states.map((state, index) =>
          post(`${index}`, `${index}`, {
            batchId: 'b',
            publishDate: past,
            state,
          })
        )
      );
      return [box.outcome, box.channels.map((channel) => channel.outcome)];
    };

    it('is published only when every channel has published', () => {
      expect(outcome('PUBLISHED', 'PUBLISHED')).toEqual([
        'PUBLISHED',
        ['PUBLISHED', 'PUBLISHED'],
      ]);
      expect(outcome('PUBLISHED', 'QUEUE')).toEqual([
        null,
        ['PUBLISHED', null],
      ]);
    });

    it('is an error as soon as one channel failed', () => {
      expect(outcome('PUBLISHED', 'ERROR', 'QUEUE')).toEqual([
        'ERROR',
        ['PUBLISHED', 'ERROR', null],
      ]);
    });
  });

  it('shows the first channel that has media, else the first channel', () => {
    const [withMedia] = boxes([
      post('1', 'a', { batchId: 'b' }),
      post('2', 'c', { batchId: 'b', thumbnail: '/c.jpg' }),
      post('3', 'd', { batchId: 'b', thumbnail: '/d.jpg' }),
    ]);
    expect(withMedia.display.id).toBe('2');

    const [without] = boxes([
      post('1', 'a', { batchId: 'b' }),
      post('2', 'c', { batchId: 'b' }),
    ]);
    expect(without.display.id).toBe('1');
  });
});

describe('alreadyWentOut', () => {
  const out = (overrides: any) => alreadyWentOut(post('1', 'a', overrides), now);

  it('is true for a published post and a queued one that was due', () => {
    expect(out({ state: 'PUBLISHED', publishDate: past })).toBe(true);
    expect(out({ state: 'QUEUE', publishDate: '2026-06-14T09:00:00' })).toBe(
      true
    );
  });

  it('is false for a post that still waits, a draft and a failed post', () => {
    expect(out({ state: 'QUEUE' })).toBe(false);
    expect(out({ state: 'DRAFT', publishDate: past })).toBe(false);
    expect(out({ state: 'ERROR', publishDate: past })).toBe(false);
  });

  it('looks at the real date of a recurring post, not at the repeat', () => {
    expect(out({ state: 'QUEUE', actualDate: past, intervalInDays: 7 })).toBe(
      true
    );
  });

  it('is false for a pipeline item that is still queued', () => {
    expect(out({ publishDate: past, pipelineItemId: 'item' })).toBe(false);
  });
});

describe('moveRequests', () => {
  const date = '2026-06-20T10:00:00';
  const published = post('1', 'a', { state: 'PUBLISHED', publishDate: past });
  const waiting = post('2', 'c');

  it('only publishes again the channels that were asked about', () => {
    expect(
      moveRequests([published, waiting], date, [published], 'schedule')
    ).toEqual([
      {
        posts: [published],
        url: '/posts/1/date',
        method: 'PUT',
        body: { date, action: 'schedule', republish: true },
      },
      {
        posts: [waiting],
        url: '/posts/2/date',
        method: 'PUT',
        body: { date, action: 'schedule' },
      },
    ]);
  });

  it('still reschedules the waiting channels when a published one is only updated', () => {
    expect(
      moveRequests([published, waiting], date, [published], 'update').map(
        ({ body }) => body
      )
    ).toEqual([
      { date, action: 'update' },
      { date, action: 'schedule' },
    ]);
  });

  it('moves a queued pipeline item with one request', () => {
    const queued = ['1', '2'].map((id) =>
      post(id, id, { group: 'g', state: 'DRAFT', pipelineItemId: 'item' })
    );
    expect(moveRequests(queued, date, [], 'schedule')).toEqual([
      {
        posts: queued,
        url: '/pipelines/items/item/schedule',
        method: 'POST',
        body: { date },
      },
    ]);
  });
});
