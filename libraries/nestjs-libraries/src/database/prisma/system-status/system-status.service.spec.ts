import { msNumberToTs } from '@temporalio/common/lib/time';
import { SystemStatusService } from './system-status.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: jest.fn() },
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
      states: Object.fromEntries(rows.map((row) => [row.key, row.state])),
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
