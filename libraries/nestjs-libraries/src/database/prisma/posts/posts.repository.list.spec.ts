import { PostsRepository } from './posts.repository';

// The DTO module pulls in an ESM-only HTML sanitizer that the list query never uses.
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (value: string) => value, addHook: () => undefined },
}));

type Row = Record<string, any>;

// Evaluates the Prisma `where` operators used by the list query against in-memory rows.
const matchesCondition = (value: any, condition: any): boolean => {
  if (condition instanceof Date) {
    return value?.getTime?.() === condition.getTime();
  }
  if (condition === null || typeof condition !== 'object') {
    return (value ?? null) === condition;
  }
  if ('in' in condition) {
    return condition.in.includes(value);
  }
  if ('gte' in condition) {
    return value.getTime() >= condition.gte.getTime();
  }
  return matchesWhere(value ?? {}, condition);
};

const matchesWhere = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([key, condition]) => {
    if (key === 'AND') {
      return condition.every((part: Row) => matchesWhere(row, part));
    }
    if (key === 'OR') {
      return condition.some((part: Row) => matchesWhere(row, part));
    }
    return matchesCondition(row[key], condition);
  });

const createFakePostModel = (rows: Row[]) => ({
  findMany: async ({ where, orderBy, skip, take, select }: any) => {
    const order = Object.assign({}, ...[orderBy ?? {}].flat());
    const direction = order.publishDate === 'desc' ? -1 : 1;
    const from = skip ?? 0;
    // like Postgres, rows with the same date have no fixed order of their own
    const tie = order.id || !from ? 1 : -1;
    return rows
      .filter((row) => matchesWhere(row, where))
      .sort(
        (first, second) =>
          direction *
            (first.publishDate.getTime() - second.publishDate.getTime()) ||
          tie * first.id.localeCompare(second.id)
      )
      .slice(from, from + (take ?? rows.length))
      .map((row) =>
        Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]))
      );
  },
  count: async ({ where }: any) =>
    rows.filter((row) => matchesWhere(row, where)).length,
});

const NOW = new Date('2026-06-01T12:00:00.000Z');
const hoursFromNow = (hours: number) =>
  new Date(NOW.getTime() + hours * 60 * 60 * 1000);

const integration = {
  id: 'int-1',
  providerIdentifier: 'x',
  name: 'Channel',
  picture: '',
  deletedAt: null,
  organizationId: 'org-1',
  customerId: null,
};

const post = (overrides: Row): Row => ({
  id: 'post',
  content: '',
  publishDate: hoursFromNow(1),
  releaseURL: null,
  releaseId: null,
  state: 'DRAFT',
  intervalInDays: null,
  group: 'group',
  creationMethod: 'web',
  deletedAt: null,
  parentPostId: null,
  organizationId: 'org-1',
  integration,
  tags: [],
  ...overrides,
});

// Pipeline-queued posts are stored as DRAFT with their creation time as publishDate.
const rows: Row[] = [
  post({ id: 'future-queued', state: 'QUEUE', publishDate: hoursFromNow(48) }),
  post({
    id: 'pipeline-queued',
    state: 'DRAFT',
    publishDate: hoursFromNow(-1),
  }),
  post({ id: 'future-draft', state: 'DRAFT', publishDate: hoursFromNow(72) }),
  post({
    id: 'past-published',
    state: 'PUBLISHED',
    publishDate: hoursFromNow(-120),
  }),
  post({ id: 'past-error', state: 'ERROR', publishDate: hoursFromNow(-24) }),
  post({
    id: 'deleted-queued',
    state: 'QUEUE',
    publishDate: hoursFromNow(24),
    deletedAt: new Date('2026-05-30T00:00:00.000Z'),
  }),
];

const createRepository = (stored: Row[] = rows) =>
  new PostsRepository(
    { model: { post: createFakePostModel(stored) } } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );

const idsFor = async (
  state: string,
  queuedPostIds: string[] = ['pipeline-queued']
) => {
  const repository = createRepository();
  const query = { page: 0, limit: 100, state } as any;
  if (state === 'scheduled' || state === 'all') {
    const posts = await repository.getUpcomingPostsList(
      'org-1',
      query,
      queuedPostIds
    );
    return posts.map((item: Row) => item.id);
  }
  const result = await repository.getPostsList('org-1', query);
  return result.posts.map((item: Row) => item.id);
};

describe('PostsRepository.getUpcomingPostsList', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns every upcoming row unpaged, so the service can order by projected date', async () => {
    const posts = await createRepository().getUpcomingPostsList(
      'org-1',
      { page: 1, limit: 1, state: 'all' } as any,
      ['pipeline-queued']
    );

    expect(posts.map((item: Row) => item.id)).toEqual([
      'pipeline-queued',
      'future-queued',
      'future-draft',
    ]);
  });
});

describe('PostsRepository.getPostsList', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('Scheduled includes upcoming queued posts and pipeline-queued posts', async () => {
    expect(await idsFor('scheduled')).toEqual([
      'pipeline-queued',
      'future-queued',
    ]);
  });

  it('All includes upcoming and pipeline-queued posts, but not past ones', async () => {
    expect(await idsFor('all')).toEqual([
      'pipeline-queued',
      'future-queued',
      'future-draft',
    ]);
  });

  it('Scheduled does not include a pipeline-queued post that has no projected slot', async () => {
    expect(await idsFor('scheduled', [])).toEqual(['future-queued']);
  });

  it('Draft keeps its current definition: upcoming drafts only', async () => {
    expect(await idsFor('draft')).toEqual(['future-draft']);
  });

  it('Published returns only published posts, including past ones', async () => {
    expect(await idsFor('published')).toEqual(['past-published']);
  });

  it('Errors returns error posts, including past ones', async () => {
    expect(await idsFor('errors')).toEqual(['past-error']);
  });

  it('never returns deleted posts', async () => {
    expect(await idsFor('scheduled')).not.toContain('deleted-queued');
    expect(await idsFor('all')).not.toContain('deleted-queued');
  });

  it('gives every list the batch, one thumbnail and a readable error, not the attachments', async () => {
    const media = {
      batchId: 'batch-1',
      image: JSON.stringify([
        { id: 'm', path: '/clip.mp4', thumbnail: '/t.jpg' },
      ]),
    };
    const repository = createRepository([
      post({ id: 'upcoming', state: 'QUEUE', ...media }),
      post({ id: 'failed', state: 'ERROR', publishDate: hoursFromNow(-1), ...media }),
    ]);
    const query = { page: 0, limit: 100 };
    const [upcoming] = await repository.getUpcomingPostsList('org-1', {
      ...query,
      state: 'scheduled',
    } as any);
    const {
      posts: [failed],
    } = await repository.getPostsList('org-1', {
      ...query,
      state: 'errors',
    } as any);

    for (const row of [upcoming, failed]) {
      expect(row).toMatchObject({
        batchId: 'batch-1',
        thumbnail: '/t.jpg',
        isVideo: true,
      });
      expect(row).toHaveProperty('error');
      expect(row).not.toHaveProperty('image');
    }
  });

  it('loses no channel when a post is split across two pages', async () => {
    const repository = createRepository(
      ['1', '2', '3', '4'].map((id) =>
        post({ id, state: 'PUBLISHED', publishDate: hoursFromNow(-1) })
      )
    );
    const pages = await Promise.all(
      [0, 1].map((page) =>
        repository.getPostsList('org-1', {
          page,
          limit: 2,
          state: 'published',
        } as any)
      )
    );

    expect(
      pages
        .flatMap(({ posts }) => posts.map((item: Row) => item.id))
        .sort()
    ).toEqual(['1', '2', '3', '4']);
  });
});

describe('PostsRepository.getPosts', () => {
  const query = {
    startDate: '2020-01-01T00:00:00.000Z',
    endDate: '2030-01-01T00:00:00.000Z',
  } as any;
  // returns only what is selected, as Prisma does
  const getPosts = async (options?: any) => {
    const stored: Row = post({
      batchId: 'batch-1',
      image: JSON.stringify([{ id: 'm', path: '/clip.mp4', thumbnail: '/t.jpg' }]),
      error: null,
      settings: '{}',
    });
    const findMany = async ({ select }: any) => [
      Object.fromEntries(Object.keys(select).map((key) => [key, stored[key]])),
    ];
    const [row] = await new PostsRepository(
      { model: { post: { findMany } } } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    ).getPosts('org-1', query, options);
    return row;
  };

  it('keeps the public API and agent fields as they are', async () => {
    expect(Object.keys(await getPosts()).sort()).toEqual([
      'content',
      'creationMethod',
      'error',
      'group',
      'id',
      'integration',
      'intervalInDays',
      'publishDate',
      'releaseId',
      'releaseURL',
      'settings',
      'state',
      'tags',
    ]);
  });

  it('gives the calendar the batch and one thumbnail, not the attachments', async () => {
    const row = await getPosts({ calendar: true });
    expect(row).toMatchObject({
      batchId: 'batch-1',
      thumbnail: '/t.jpg',
      isVideo: true,
    });
    expect(row).not.toHaveProperty('image');
  });
});
