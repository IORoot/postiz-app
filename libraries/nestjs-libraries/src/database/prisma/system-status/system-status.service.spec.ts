import { msNumberToTs } from '@temporalio/common/lib/time';
import { SystemStatusRepository } from './system-status.repository';
import { SystemStatusService } from './system-status.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: jest.fn() },
}));

// The DTO module pulls in an ESM-only HTML sanitizer that the status never uses.
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (value: string) => value, addHook: () => undefined },
}));

const ORG = 'org-1';
const NOW = new Date('2026-12-29T12:00:00.000Z').getTime();
const SECRET = 'connect ECONNREFUSED postgres://user:pass@db.internal:5432';

const secondsAgo = (seconds: number) => NOW - seconds * 1000;
const pollersAt = (...times: number[]) => ({
  pollers: times.map((time) => ({ lastAccessTime: msNumberToTs(time) })),
});

const WORKFLOW_TASKS = 1;
const ACTIVITY_TASKS = 2;

// Everything is healthy unless a test overrides it
const setup = (
  options: {
    providers?: string[];
    queues?: Record<string, ReturnType<typeof pollersAt>>;
  } = {}
) => {
  const queues: Record<string, ReturnType<typeof pollersAt>> = {
    main: pollersAt(secondsAgo(200), secondsAgo(20)),
    x: pollersAt(secondsAgo(30)),
    instagram: pollersAt(secondsAgo(40)),
    ...options.queues,
  };
  const getConnectedProviders = jest
    .fn()
    .mockResolvedValue(options.providers || ['x', 'instagram-standalone']);
  const getSystemInfo = jest.fn().mockResolvedValue({});
  const describeTaskQueue = jest.fn(async ({ taskQueue, taskQueueType }) => {
    const expectedType =
      taskQueue.name === 'main' ? WORKFLOW_TASKS : ACTIVITY_TASKS;
    return taskQueueType === expectedType
      ? queues[taskQueue.name] || pollersAt()
      : pollersAt();
  });
  const temporal = {
    client: {
      getRawClient: () => ({
        connection: {
          withDeadline: (_deadline: number, fn: () => unknown) => fn(),
          workflowService: { getSystemInfo, describeTaskQueue },
        },
      }),
    },
  };
  const service = new SystemStatusService(
    { getConnectedProviders } as any,
    temporal as any
  );
  const status = async () => {
    const pending = service.getStatus(ORG);
    await jest.advanceTimersByTimeAsync(10_000);
    const rows = await pending;
    return {
      rows,
      // the post rows have their own tests below
      states: Object.fromEntries(
        rows
          .filter((row) => !row.key.startsWith('posts:'))
          .map((row) => [row.key, row.state])
      ),
      row: (key: string) => rows.find((row) => row.key === key)!,
    };
  };
  return { status, getConnectedProviders, getSystemInfo, describeTaskQueue };
};

describe('SystemStatusService', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (ioRedis.get as jest.Mock).mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('reports every part as ok when all is healthy', async () => {
    const { status, getConnectedProviders } = setup();
    const { states, row } = await status();

    expect(states).toEqual({
      database: 'ok',
      redis: 'ok',
      temporal: 'ok',
      orchestrator: 'ok',
      'worker:instagram': 'ok',
      'worker:x': 'ok',
    });
    expect(row('orchestrator').lastAt).toBe('2026-12-29T11:59:40.000Z');
    expect(getConnectedProviders).toHaveBeenCalledWith(ORG);
  });

  it('reports only the database when it is down', async () => {
    const { status, getConnectedProviders } = setup();
    getConnectedProviders.mockRejectedValue(new Error(SECRET));
    const { rows, states } = await status();

    expect(states).toEqual({
      database: 'problem',
      redis: 'ok',
      temporal: 'ok',
      orchestrator: 'ok',
      workers: 'unknown',
    });
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('reports only Redis when it is down', async () => {
    (ioRedis.get as jest.Mock).mockRejectedValue(new Error(SECRET));
    const { rows, states } = await setup().status();

    expect(states).toEqual({
      database: 'ok',
      redis: 'problem',
      temporal: 'ok',
      orchestrator: 'ok',
      'worker:instagram': 'ok',
      'worker:x': 'ok',
    });
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('gives up on a check that hangs and still answers the rest', async () => {
    (ioRedis.get as jest.Mock).mockReturnValue(new Promise(() => undefined));
    const { states } = await setup().status();

    expect(states.redis).toBe('problem');
    expect(states.database).toBe('ok');
    expect(states.orchestrator).toBe('ok');
  });

  it('leaves the workers unknown while Temporal is down', async () => {
    const { status, getSystemInfo, describeTaskQueue } = setup();
    getSystemInfo.mockRejectedValue(new Error(SECRET));
    const { rows, states, row } = await status();

    expect(states).toEqual({
      database: 'ok',
      redis: 'ok',
      temporal: 'problem',
      orchestrator: 'unknown',
      'worker:instagram': 'unknown',
      'worker:x': 'unknown',
    });
    expect(row('orchestrator').reason).toBe('Waiting for Temporal.');
    expect(row('worker:x').reason).toBe('Waiting for Temporal.');
    expect(describeTaskQueue).not.toHaveBeenCalled();
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('reports the orchestrator when no worker has polled for 2 minutes', async () => {
    const { status } = setup({ queues: { main: pollersAt(secondsAgo(121)) } });
    const { states, row } = await status();

    expect(states.orchestrator).toBe('problem');
    expect(row('orchestrator').lastAt).toBe('2026-12-29T11:57:59.000Z');
  });

  it('accepts a worker that polled exactly 2 minutes ago', async () => {
    const { status } = setup({ queues: { main: pollersAt(secondsAgo(120)) } });

    expect((await status()).states.orchestrator).toBe('ok');
  });

  it('has no last seen time when no worker was ever seen', async () => {
    const { row } = await setup({ queues: { main: pollersAt() } }).status();

    expect(row('orchestrator').state).toBe('problem');
    expect(row('orchestrator')).not.toHaveProperty('lastAt');
  });

  it('reports a worker missing for one connected platform', async () => {
    const { states } = await setup({ queues: { x: pollersAt() } }).status();

    expect(states['worker:x']).toBe('problem');
    expect(states['worker:instagram']).toBe('ok');
    expect(states.orchestrator).toBe('ok');
  });

  it('shows one row for channels that share a worker', async () => {
    const { rows } = await setup({
      providers: ['instagram', 'instagram-standalone'],
    }).status();

    expect(
      rows.map((row) => row.key).filter((key) => key.startsWith('worker'))
    ).toEqual(['worker:instagram']);
  });

  it('is unknown, not a problem, when Temporal cannot describe a queue', async () => {
    const { status, describeTaskQueue } = setup({ providers: [] });
    describeTaskQueue.mockRejectedValue(new Error(SECRET));
    const { rows, states } = await status();

    expect(states).toEqual({
      database: 'ok',
      redis: 'ok',
      temporal: 'ok',
      orchestrator: 'unknown',
    });
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });
});

type Row = Record<string, any>;

// Evaluates the Prisma `where` operators the post queries use, so the rules
// are tested against rows instead of against the query.
const matches = (value: any, condition: any): boolean => {
  if (condition === null || typeof condition !== 'object') {
    return (value ?? null) === condition;
  }
  const { gte, lt, lte, ...nested } = condition;
  return (
    (!gte || value >= gte) &&
    (!lt || value < lt) &&
    (!lte || value <= lte) &&
    Object.entries(nested).every(([key, part]) => matches(value?.[key], part))
  );
};

const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60 * 1000);

const channel = {
  name: 'Parkour',
  customName: null as string | null,
  providerIdentifier: 'x',
  disabled: false,
  refreshNeeded: false,
  deletedAt: null as Date | null,
  token: 'secret-token',
};

const post = (overrides: Row): Row => ({
  id: 'post',
  organizationId: ORG,
  parentPostId: null,
  deletedAt: null,
  intervalInDays: null,
  state: 'QUEUE',
  content: '<p>Hello</p>',
  publishDate: minutesAgo(16),
  error: null,
  integration: channel,
  ...overrides,
});

const setupPosts = (posts: Row[], pipelines: Row[] = []) => {
  const findMany = jest.fn(async ({ where, orderBy, take }: any) =>
    posts
      .filter((row) => matches(row, where))
      .sort(
        (first, second) =>
          (orderBy?.publishDate === 'desc' ? -1 : 1) *
          (first.publishDate - second.publishDate)
      )
      .slice(0, take)
  );
  const findFirst = async (query: any) => (await findMany(query))[0] || null;
  const repository = new SystemStatusRepository(
    { model: { integration: { findMany: async () => [] } } } as any,
    { model: { post: { findMany, findFirst } } } as any
  );
  const service = new SystemStatusService(
    repository,
    {} as any,
    { getActivePipelinesForCalendar: async () => pipelines } as any
  );
  const status = async () => {
    const pending = service.getStatus(ORG);
    await jest.advanceTimersByTimeAsync(10_000);
    const rows = await pending;
    return {
      rows,
      row: (key: string) => rows.find((row) => row.key === key)!,
      ids: (key: string) =>
        rows.find((row) => row.key === key)!.posts?.map(({ id }) => id),
    };
  };
  return { status, findMany, repository };
};

describe('SystemStatusService posts', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (ioRedis.get as jest.Mock).mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('lists a post that is still queued 15 minutes after its date', async () => {
    const { row } = await setupPosts([
      post({ id: 'late', publishDate: minutesAgo(16) }),
    ]).status();

    expect(row('posts:overdue').state).toBe('problem');
    expect(row('posts:overdue').posts).toEqual([
      {
        id: 'late',
        content: '<p>Hello</p>',
        publishDate: '2026-12-29T11:44:00.000Z',
        channel: 'Parkour',
        platform: 'x',
      },
    ]);
  });

  it.each([
    ['exactly 15 minutes late', { publishDate: minutesAgo(15) }],
    ['older than 2 days', { publishDate: minutesAgo(2 * 24 * 60 + 1) }],
    ['recurring', { intervalInDays: 7 }],
    ['published', { state: 'PUBLISHED' }],
    ['a draft', { state: 'DRAFT' }],
    ['a comment of another post', { parentPostId: 'parent' }],
    ['deleted', { deletedAt: minutesAgo(1) }],
    ['on a deleted channel', { integration: { ...channel, deletedAt: minutesAgo(1) } }],
    ['in another workspace', { organizationId: 'org-2' }],
  ])('does not call a post overdue when it is %s', async (_name, overrides) => {
    const { row } = await setupPosts([post(overrides)]).status();

    expect(row('posts:overdue').state).toBe('ok');
    expect(row('posts:overdue').posts).toEqual([]);
  });

  it('says when the channel of an overdue post is the cause', async () => {
    const { rows, row } = await setupPosts([
      post({ integration: { ...channel, disabled: true } }),
      post({ integration: { ...channel, refreshNeeded: true } }),
      post({}),
    ]).status();

    expect(row('posts:overdue').posts!.map((p) => p.reason)).toEqual([
      expect.stringContaining('disabled'),
      expect.stringContaining('reconnect'),
      undefined,
    ]);
    expect(JSON.stringify(rows)).not.toContain('secret-token');
  });

  it('shows the last published post and the next one due', async () => {
    const { row, ids } = await setupPosts([
      post({ id: 'old', state: 'PUBLISHED', publishDate: minutesAgo(90) }),
      post({ id: 'last', state: 'PUBLISHED', publishDate: minutesAgo(30) }),
      post({ id: 'other', state: 'PUBLISHED', organizationId: 'org-2' }),
      post({ id: 'later', publishDate: minutesAgo(-120) }),
      post({
        id: 'next',
        publishDate: minutesAgo(-60),
        integration: { ...channel, customName: 'Renamed' },
      }),
      post({ id: 'draft', state: 'DRAFT', publishDate: minutesAgo(-5) }),
      post({ id: 'comment', parentPostId: 'next', publishDate: minutesAgo(-1) }),
    ]).status();

    expect(ids('posts:last')).toEqual(['last']);
    expect(row('posts:next').posts).toEqual([
      expect.objectContaining({ id: 'next', channel: 'Renamed' }),
    ]);
  });

  // 2026-12-29 is a Tuesday and the slot is at 12:30 UTC, half an hour from now
  const pipelines = [
    {
      timezone: 'UTC',
      scheduleSlots: [{ dayOfWeek: 2, minuteOfDay: 12 * 60 + 30 }],
      queueItems: [
        { posts: [{ id: 'queued-1' }] },
        { posts: [{ id: 'queued-2' }] },
      ],
    },
  ];
  // Queued pipeline posts are drafts dated on their creation
  const queued = [
    post({ id: 'queued-1', state: 'DRAFT', publishDate: minutesAgo(5000) }),
    post({ id: 'queued-2', state: 'DRAFT', publishDate: minutesAgo(9000) }),
  ];

  it('puts a queued pipeline item on its projected slot', async () => {
    const { row } = await setupPosts(
      [...queued, post({ id: 'later', publishDate: minutesAgo(-60) })],
      pipelines
    ).status();

    expect(row('posts:next').posts).toEqual([
      expect.objectContaining({
        id: 'queued-1',
        publishDate: '2026-12-29T12:30:00.000Z',
      }),
    ]);
  });

  it('prefers a scheduled post that is due before the pipeline slot', async () => {
    const { ids } = await setupPosts(
      [...queued, post({ id: 'sooner', publishDate: minutesAgo(-10) })],
      pipelines
    ).status();

    expect(ids('posts:next')).toEqual(['sooner']);
  });

  it('shows the latest failed posts with the curated error only', async () => {
    const failure = (type: string, message: string) =>
      JSON.stringify({ cause: { type, failure: { message } } });
    const failed = (id: string, minutes: number, overrides: Row = {}) =>
      post({
        id,
        state: 'ERROR',
        publishDate: minutesAgo(minutes),
        ...overrides,
      });
    const { rows, row } = await setupPosts([
      failed('2', 20, { error: failure('other', SECRET) }),
      failed('1', 10, { error: failure('bad_body', 'The video is too long') }),
      failed('3', 30),
      failed('4', 40),
      failed('5', 50),
      failed('6', 60),
      failed('comment', 5, { parentPostId: '1' }),
      failed('other-workspace', 5, { organizationId: 'org-2' }),
    ]).status();

    expect(row('posts:failed').state).toBe('problem');
    expect(
      row('posts:failed').posts!.map(({ id, reason }) => [id, reason])
    ).toEqual([
      ['1', 'The video is too long'],
      ['2', 'No clear reason was given. See the error log.'],
      ['3', 'No clear reason was given. See the error log.'],
      ['4', 'No clear reason was given. See the error log.'],
      ['5', 'No clear reason was given. See the error log.'],
    ]);
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('forgets a failed post after 7 days', async () => {
    const { row } = await setupPosts([
      post({ state: 'ERROR', publishDate: minutesAgo(7 * 24 * 60 + 1) }),
    ]).status();

    expect(row('posts:failed').state).toBe('ok');
  });

  it('is ok, with no posts, in an empty workspace', async () => {
    const { rows } = await setupPosts([]).status();
    const posts = rows.filter((row) => row.key.startsWith('posts:'));

    expect(posts.map((row) => [row.key, row.state, row.posts])).toEqual([
      ['posts:last', 'ok', []],
      ['posts:next', 'ok', []],
      ['posts:overdue', 'ok', []],
      ['posts:failed', 'ok', []],
    ]);
  });

  it('keeps the other rows when one post query fails', async () => {
    const { status, repository } = setupPosts([post({})]);
    jest
      .spyOn(repository, 'getOverduePosts')
      .mockRejectedValue(new Error(SECRET));
    const { rows, row } = await status();

    expect(row('posts:overdue').state).toBe('unknown');
    expect(row('posts:failed').state).toBe('ok');
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('waits for the database instead of reporting every post row', async () => {
    const { status, repository, findMany } = setupPosts([post({})]);
    jest
      .spyOn(repository, 'getConnectedProviders')
      .mockRejectedValue(new Error(SECRET));
    const { row } = await status();

    expect(row('posts:overdue')).toEqual({
      key: 'posts:overdue',
      state: 'unknown',
      reason: 'Waiting for the database.',
    });
    expect(findMany).not.toHaveBeenCalled();
  });
});
