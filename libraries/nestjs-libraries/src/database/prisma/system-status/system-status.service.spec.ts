import { msNumberToTs } from '@temporalio/common/lib/time';
import { WorkflowNotFoundError } from '@temporalio/common';
import { SystemStatusRepository } from './system-status.repository';
import { SystemStatusService } from './system-status.service';
import { SystemLoop } from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: jest.fn(), set: jest.fn() },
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

// History events, as Temporal returns them: one payload field is filled
const event = (time: number, attributes: object) => ({
  eventTime: msNumberToTs(time),
  ...attributes,
});
const started = (time: number) =>
  event(time, { workflowExecutionStartedEventAttributes: {} });
const checkScheduled = (time: number) =>
  event(time, { activityTaskScheduledEventAttributes: {} });
const checkDone = (time: number) =>
  event(time, { activityTaskCompletedEventAttributes: {} });
const checkFailed = (time: number, failure: object) =>
  event(time, { activityTaskFailedEventAttributes: { failure } });
const checkTimedOut = (time: number) =>
  event(time, {
    activityTaskTimedOutEventAttributes: {
      failure: { message: SECRET, timeoutFailureInfo: {} },
    },
  });
const timerStarted = (time: number, seconds: number) =>
  event(time, {
    timerStartedEventAttributes: {
      startToFireTimeout: msNumberToTs(seconds * 1000),
    },
  });
const timerFired = (time: number) =>
  event(time, { timerFiredEventAttributes: {} });
const errorOfType = (type: string) => ({
  message: SECRET,
  applicationFailureInfo: { type },
});

interface Run {
  status: string;
  startTime: number;
  // oldest first
  history: ReturnType<typeof event>[];
  pendingActivities?: object[];
}
const SCHEDULER = 'pipeline-scheduler-workflow-v2';
const MISSED_POSTS = 'missing-post-workflow';
const healthyRuns: Record<string, Run> = {
  [SCHEDULER]: {
    status: 'RUNNING',
    startTime: secondsAgo(600),
    history: [
      started(secondsAgo(600)),
      checkScheduled(secondsAgo(12)),
      checkDone(secondsAgo(10)),
      timerStarted(secondsAgo(10), 30),
    ],
  },
  [MISSED_POSTS]: {
    status: 'RUNNING',
    startTime: secondsAgo(7200),
    history: [
      started(secondsAgo(7200)),
      checkDone(secondsAgo(1800)),
      timerStarted(secondsAgo(1800), 3600),
    ],
  },
};
const LOOPS_OK = { 'pipeline-scheduler': 'ok', 'missed-posts': 'ok' };

const WORKFLOW_TASKS = 1;
const ACTIVITY_TASKS = 2;

// Everything is healthy unless a test overrides it
const setup = (
  options: {
    providers?: string[];
    queues?: Record<string, ReturnType<typeof pollersAt>>;
    // null is a loop Temporal does not know
    runs?: Record<string, Run | null>;
    // of every workspace
    posts?: Row[];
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
  const runs = { ...healthyRuns, ...options.runs };
  const describeLoop = jest.fn(async (workflowId: string) => {
    const run = runs[workflowId];
    if (!run) {
      throw new WorkflowNotFoundError('not found', workflowId, undefined);
    }
    return {
      runId: `run-of-${workflowId}`,
      status: { name: run.status },
      startTime: new Date(run.startTime),
      raw: { pendingActivities: run.pendingActivities || [] },
    };
  });
  // Two events a page, newest first
  const getWorkflowExecutionHistoryReverse = jest.fn(
    async ({ execution, nextPageToken }) => {
      const { history } = runs[execution.workflowId]!;
      const from = nextPageToken?.[0] || 0;
      const to = from + 2;
      return {
        history: { events: [...history].reverse().slice(from, to) },
        nextPageToken: Uint8Array.from(to < history.length ? [to] : []),
      };
    }
  );
  const start = jest.fn().mockResolvedValue({});
  const temporal = {
    client: {
      getRawClient: () => ({
        workflow: {
          start,
          getHandle: (workflowId: string) => ({
            describe: () => describeLoop(workflowId),
          }),
        },
        connection: {
          withDeadline: (_deadline: number, fn: () => unknown) => fn(),
          workflowService: {
            getSystemInfo,
            describeTaskQueue,
            getWorkflowExecutionHistoryReverse,
          },
        },
      }),
    },
  };
  const workspaces = [
    {
      id: ORG,
      name: 'Parkour',
      emails: ['ann@example.com', 'bob@example.com'],
    },
    { id: 'org-2', name: 'Second', emails: ['ann@example.com'] },
    { id: 'org-3', name: 'Channel off', emails: ['cat@example.com'] },
  ];
  // The last one has no active channel
  const getAlertWorkspaces = jest.fn(async (ids?: string[]) =>
    workspaces.filter(({ id }) => (ids ? ids.includes(id) : id !== 'org-3'))
  );
  const posts = new SystemStatusRepository(
    {} as any,
    {
      model: {
        post: {
          findMany: async ({ where }: any) =>
            (options.posts || []).filter((row) => matches(row, where)),
        },
      },
    } as any,
    {} as any
  );
  const getOverduePosts = jest.fn((org?: string) => posts.getOverduePosts(org));
  const notifications = {
    adminNotification: jest.fn().mockResolvedValue(undefined),
    hasEmailProvider: jest.fn().mockReturnValue(true),
    sendEmailSync: jest.fn().mockResolvedValue(undefined),
  };
  const service = new SystemStatusService(
    { getConnectedProviders, getAlertWorkspaces, getOverduePosts } as any,
    temporal as any,
    {} as any,
    notifications as any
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
  return {
    service,
    status,
    start,
    describeLoop,
    getConnectedProviders,
    getSystemInfo,
    describeTaskQueue,
    getAlertWorkspaces,
    getOverduePosts,
    notifications,
  };
};

describe('SystemStatusService', () => {
  const originalRunCron = process.env.RUN_CRON;

  beforeEach(() => {
    process.env.RUN_CRON = 'true';
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    (ioRedis.get as jest.Mock).mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    if (originalRunCron === undefined) {
      delete process.env.RUN_CRON;
    } else {
      process.env.RUN_CRON = originalRunCron;
    }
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
      ...LOOPS_OK,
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
      ...LOOPS_OK,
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
      ...LOOPS_OK,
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
      'pipeline-scheduler': 'unknown',
      'missed-posts': 'unknown',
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
      'pipeline-scheduler': 'unknown',
      'missed-posts': 'unknown',
    });
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('shows when each loop last checked and will check again', async () => {
    const { row } = await setup().status();

    expect(row('pipeline-scheduler')).toMatchObject({
      state: 'ok',
      lastAt: '2026-12-29T11:59:50.000Z',
      nextAt: '2026-12-29T12:00:20.000Z',
    });
    expect(row('missed-posts')).toMatchObject({
      state: 'ok',
      lastAt: '2026-12-29T11:30:00.000Z',
      nextAt: '2026-12-29T12:30:00.000Z',
    });
  });

  it('has no next check time while a check is in progress', async () => {
    const { row } = await setup({
      runs: {
        [SCHEDULER]: {
          status: 'RUNNING',
          startTime: secondsAgo(600),
          history: [
            started(secondsAgo(600)),
            checkDone(secondsAgo(40)),
            timerStarted(secondsAgo(40), 30),
            timerFired(secondsAgo(10)),
            checkScheduled(secondsAgo(10)),
          ],
          pendingActivities: [{ attempt: 1 }],
        },
      },
    }).status();

    expect(row('pipeline-scheduler').state).toBe('ok');
    expect(row('pipeline-scheduler').lastAt).toBe('2026-12-29T11:59:20.000Z');
    expect(row('pipeline-scheduler')).not.toHaveProperty('nextAt');
  });

  it('uses the start time when a fresh run has not checked yet', async () => {
    const { row } = await setup({
      runs: {
        [SCHEDULER]: {
          status: 'RUNNING',
          startTime: secondsAgo(5),
          history: [started(secondsAgo(5)), checkScheduled(secondsAgo(4))],
        },
      },
    }).status();

    expect(row('pipeline-scheduler')).toMatchObject({
      state: 'ok',
      lastAt: '2026-12-29T11:59:55.000Z',
    });
  });

  it.each([
    [
      'a database error',
      checkFailed(
        secondsAgo(10),
        errorOfType('PrismaClientInitializationError')
      ),
      'a database query failed',
    ],
    ['a timeout', checkTimedOut(secondsAgo(10)), 'did not finish in time'],
    [
      'any other error',
      checkFailed(secondsAgo(10), errorOfType('TypeError')),
      'unexpected error',
    ],
  ])(
    'reports a running loop whose last check failed with %s',
    async (_name, failed, reason) => {
      const { rows, row } = await setup({
        runs: {
          [SCHEDULER]: {
            ...healthyRuns[SCHEDULER],
            history: [
              started(secondsAgo(600)),
              checkDone(secondsAgo(60)),
              failed,
              timerStarted(secondsAgo(10), 30),
            ],
          },
        },
      }).status();

      expect(row('pipeline-scheduler')).toMatchObject({
        state: 'problem',
        reason: expect.stringContaining(reason),
        lastAt: '2026-12-29T11:59:50.000Z',
        nextAt: '2026-12-29T12:00:20.000Z',
      });
      expect(row('missed-posts').state).toBe('ok');
      expect(JSON.stringify(rows)).not.toContain('db.internal');
    }
  );

  it('is ok again once a check succeeds after a failure', async () => {
    const { row } = await setup({
      runs: {
        [SCHEDULER]: {
          ...healthyRuns[SCHEDULER],
          history: [
            checkFailed(secondsAgo(60), errorOfType('TypeError')),
            timerStarted(secondsAgo(60), 30),
            timerFired(secondsAgo(30)),
            checkDone(secondsAgo(10)),
            timerStarted(secondsAgo(10), 30),
          ],
        },
      },
    }).status();

    expect(row('pipeline-scheduler').state).toBe('ok');
  });

  it('reports a check that failed and is waiting for its retry', async () => {
    const { row } = await setup({
      runs: {
        [MISSED_POSTS]: {
          ...healthyRuns[MISSED_POSTS],
          history: [
            started(secondsAgo(7200)),
            checkDone(secondsAgo(3700)),
            timerStarted(secondsAgo(3700), 3600),
            timerFired(secondsAgo(100)),
            checkScheduled(secondsAgo(100)),
          ],
          pendingActivities: [
            {
              attempt: 2,
              lastFailure: errorOfType('PrismaClientKnownRequestError'),
              lastAttemptCompleteTime: msNumberToTs(secondsAgo(90)),
              nextAttemptScheduleTime: msNumberToTs(NOW + 30_000),
            },
          ],
        },
      },
    }).status();

    expect(row('missed-posts')).toMatchObject({
      state: 'problem',
      lastAt: '2026-12-29T11:58:30.000Z',
      nextAt: '2026-12-29T12:00:30.000Z',
    });
  });

  it('reports a loop that stopped, with the failure that ended it', async () => {
    const { rows, row } = await setup({
      runs: {
        [MISSED_POSTS]: {
          status: 'FAILED',
          startTime: secondsAgo(7200),
          history: [
            started(secondsAgo(7200)),
            checkFailed(
              secondsAgo(600),
              errorOfType('PrismaClientKnownRequestError')
            ),
          ],
        },
      },
    }).status();

    expect(row('missed-posts')).toMatchObject({
      state: 'problem',
      reason: expect.stringMatching(/not running.*a database query failed/),
      lastAt: '2026-12-29T11:50:00.000Z',
    });
    expect(row('pipeline-scheduler').state).toBe('ok');
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('has no next check for a loop that was ended early', async () => {
    const { row } = await setup({
      runs: {
        [SCHEDULER]: { ...healthyRuns[SCHEDULER], status: 'TERMINATED' },
        // Temporal keeps listing the retry of a terminated run
        [MISSED_POSTS]: {
          ...healthyRuns[MISSED_POSTS],
          status: 'TERMINATED',
          pendingActivities: [
            {
              lastFailure: errorOfType('TypeError'),
              nextAttemptScheduleTime: msNumberToTs(NOW + 30_000),
            },
          ],
        },
      },
    }).status();

    for (const key of ['pipeline-scheduler', 'missed-posts']) {
      expect(row(key).state).toBe('problem');
      expect(row(key)).not.toHaveProperty('nextAt');
    }
  });

  it('reports a loop that was never started', async () => {
    const { row } = await setup({ runs: { [SCHEDULER]: null } }).status();

    expect(row('pipeline-scheduler').state).toBe('problem');
    expect(row('pipeline-scheduler').reason).toContain('not running');
    expect(row('pipeline-scheduler')).not.toHaveProperty('lastAt');
  });

  it('reports a running loop that stopped checking', async () => {
    const { row } = await setup({
      runs: {
        [SCHEDULER]: {
          ...healthyRuns[SCHEDULER],
          history: [
            checkDone(secondsAgo(660)),
            timerStarted(secondsAgo(660), 30),
            timerFired(secondsAgo(630)),
          ],
        },
      },
    }).status();

    expect(row('pipeline-scheduler').state).toBe('problem');
    expect(row('pipeline-scheduler').reason).toContain('stopped checking');
  });

  it('leaves a running loop unknown while the orchestrator is gone', async () => {
    const { states, row } = await setup({
      queues: { main: pollersAt(secondsAgo(700)) },
      runs: { [MISSED_POSTS]: null },
    }).status();

    expect(states.orchestrator).toBe('problem');
    expect(row('pipeline-scheduler').state).toBe('unknown');
    expect(row('pipeline-scheduler').reason).toBe(
      'Waiting for the orchestrator.'
    );
    expect(states['missed-posts']).toBe('problem');
  });

  it('is unknown when Temporal cannot describe a loop', async () => {
    const { status, describeLoop } = setup();
    describeLoop.mockRejectedValue(new Error(SECRET));
    const { rows, states } = await status();

    expect(states['pipeline-scheduler']).toBe('unknown');
    expect(states['missed-posts']).toBe('unknown');
    expect(JSON.stringify(rows)).not.toContain('db.internal');
  });

  it('names the setting when loops are turned off', async () => {
    delete process.env.RUN_CRON;
    const { status, describeLoop } = setup();
    const { row } = await status();

    for (const key of ['pipeline-scheduler', 'missed-posts']) {
      expect(row(key).state).toBe('off');
      expect(row(key).reason).toContain('RUN_CRON');
    }
    expect(describeLoop).not.toHaveBeenCalled();
  });

  it('restarts a loop by replacing its current run', async () => {
    const { service, start } = setup();

    await service.restartLoop(SystemLoop.PIPELINE_SCHEDULER);

    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith('pipelineSchedulerWorkflowV2', {
      workflowId: SCHEDULER,
      taskQueue: 'main',
      workflowIdConflictPolicy: 'TERMINATE_EXISTING',
    });
  });

  it('refuses to restart a loop that is turned off', async () => {
    delete process.env.RUN_CRON;
    const { service, start } = setup();

    await expect(
      service.restartLoop(SystemLoop.MISSED_POSTS)
    ).rejects.toThrow('RUN_CRON');
    expect(start).not.toHaveBeenCalled();
  });

  it('says a restart failed without leaking the error', async () => {
    const { service, start } = setup();
    start.mockRejectedValue(new Error(SECRET));

    await expect(service.restartLoop(SystemLoop.MISSED_POSTS)).rejects.toThrow(
      'The restart could not be confirmed'
    );
  });
});

describe('SystemStatusService monitor', () => {
  const originalRunCron = process.env.RUN_CRON;
  const redis = ioRedis as unknown as {
    get: jest.Mock;
    set: jest.Mock;
    status?: string;
  };
  let store: Map<string, string>;

  beforeEach(() => {
    process.env.RUN_CRON = 'true';
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    store = new Map();
    redisUp();
  });

  afterEach(() => {
    if (originalRunCron === undefined) {
      delete process.env.RUN_CRON;
    } else {
      process.env.RUN_CRON = originalRunCron;
    }
    delete redis.status;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const redisUp = () => {
    redis.get.mockReset().mockImplementation(async (key) => store.get(key) ?? null);
    redis.set.mockReset().mockImplementation(async (key, value, ...options) => {
      if (options.includes('NX') && store.has(key)) {
        return null;
      }
      store.set(key, value);
      return 'OK';
    });
  };
  const redisDown = () => {
    redis.get.mockReset().mockRejectedValue(new Error(SECRET));
    redis.set.mockReset().mockRejectedValue(new Error(SECRET));
  };

  // One run a minute. The lock of the previous run has expired by then.
  const minute = async (service: SystemStatusService) => {
    store.delete('system-status:lock');
    const startedAt = Date.now();
    const pending = service.monitor();
    await jest.advanceTimersByTimeAsync(30_000);
    const problems = await pending;
    jest.setSystemTime(startedAt + 60_000);
    return problems;
  };
  const minutes = async (service: SystemStatusService, count: number) => {
    for (let i = 0; i < count; i++) {
      await minute(service);
    }
  };
  // Workers that poll at every check, but for the ones that are gone
  const setWorkers = (
    { describeTaskQueue }: ReturnType<typeof setup>,
    ...gone: string[]
  ) =>
    describeTaskQueue.mockImplementation(async ({ taskQueue }) =>
      gone.includes(taskQueue.name) ? pollersAt() : pollersAt(Date.now())
    );
  const orchestratorGone = { main: pollersAt() };
  const noRuns = { [SCHEDULER]: null, [MISSED_POSTS]: null };

  it.each([
    ['was never started', null],
    ['was terminated', { ...healthyRuns[SCHEDULER], status: 'TERMINATED' }],
  ])('starts a loop that %s, and only that one', async (_name, run) => {
    const { service, start } = setup({ runs: { [SCHEDULER]: run } });
    await minute(service);

    expect(start.mock.calls).toEqual([
      [
        'pipelineSchedulerWorkflowV2',
        { workflowId: SCHEDULER, taskQueue: 'main' },
      ],
    ]);
  });

  it('leaves a loop alone that runs but fails or is stuck', async () => {
    const { service, start } = setup({
      runs: {
        [SCHEDULER]: {
          ...healthyRuns[SCHEDULER],
          history: [checkFailed(secondsAgo(10), errorOfType('TypeError'))],
        },
        [MISSED_POSTS]: {
          ...healthyRuns[MISSED_POSTS],
          history: [checkDone(secondsAgo(3 * 60 * 60))],
        },
      },
    });
    const problems = await minute(service);

    expect(Object.keys(problems!).sort()).toEqual([
      'missed-posts',
      'pipeline-scheduler',
    ]);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not start loops that are turned off', async () => {
    delete process.env.RUN_CRON;
    const { service, start } = setup({ runs: noRuns });

    expect(await minute(service)).toEqual({});
    expect(start).not.toHaveBeenCalled();
  });

  it('does not start a loop while the orchestrator is gone', async () => {
    const { service, start } = setup({ queues: orchestratorGone, runs: noRuns });
    await minute(service);

    expect(start).not.toHaveBeenCalled();
  });

  it('does not start a loop while Temporal is down', async () => {
    const { service, start, getSystemInfo } = setup({ runs: noRuns });
    getSystemInfo.mockRejectedValue(new Error(SECRET));

    // one cause, one problem
    expect(Object.keys((await minute(service))!)).toEqual(['temporal']);
    expect(start).not.toHaveBeenCalled();
  });

  it('takes a loop that is already running as started', async () => {
    const { service, start } = setup({ runs: { [SCHEDULER]: null } });
    start.mockRejectedValue(new Error('Workflow execution already started'));
    await minute(service);

    expect(console.error).not.toHaveBeenCalled();
  });

  it('still starts the other loop, and does not throw, when a start fails', async () => {
    const { service, start } = setup({ runs: noRuns });
    start.mockRejectedValueOnce(new Error(SECRET));

    await expect(minute(service)).resolves.toBeDefined();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('checks the platforms of every workspace', async () => {
    const { service, getConnectedProviders } = setup();
    await minute(service);

    expect(getConnectedProviders).toHaveBeenCalledWith(undefined);
  });

  it('lets only one of several backends run', async () => {
    const [first, second] = [
      setup({ runs: { [SCHEDULER]: null } }),
      setup({ runs: { [SCHEDULER]: null } }),
    ];
    const runs = [first.service.monitor(), second.service.monitor()];
    await jest.advanceTimersByTimeAsync(30_000);

    expect((await Promise.all(runs))[1]).toBeUndefined();
    expect(first.start).toHaveBeenCalledTimes(1);
    expect(second.describeTaskQueue).not.toHaveBeenCalled();
    expect(second.start).not.toHaveBeenCalled();
  });

  it('keeps when a problem was first seen, across a backend restart', async () => {
    const options = { queues: orchestratorGone };
    await minute(setup(options).service);
    const problems = await minute(setup(options).service);

    expect(problems).toEqual({
      orchestrator: {
        firstSeen: '2026-12-29T12:00:00.000Z',
        lastSeen: '2026-12-29T12:01:00.000Z',
        okReadings: 0,
      },
    });
  });

  it('counts a problem from the start again after a gap without readings', async () => {
    const options = { queues: orchestratorGone };
    await minute(setup(options).service);
    await jest.advanceTimersByTimeAsync(6 * 60 * 1000);
    const { service, notifications } = setup(options);
    const problems = await minute(service);

    expect(problems!.orchestrator.firstSeen).toBe('2026-12-29T12:07:00.000Z');
    expect(notifications.adminNotification).not.toHaveBeenCalled();
  });

  it('does not call a missed-post check recovered while a new run can still hang', async () => {
    const problem = {
      firstSeen: '2026-12-29T11:00:00.000Z',
      lastSeen: '2026-12-29T11:59:00.000Z',
      okReadings: 0,
      alerted: true,
    };
    store.set(
      'system-status:problems',
      JSON.stringify({ 'missed-posts': problem })
    );
    const system = setup();
    setWorkers(system);
    const { service } = system;
    await minutes(service, 11);
    expect(
      JSON.parse(store.get('system-status:problems')!)['missed-posts']
    ).toBeDefined();
    await minute(service);
    expect(
      JSON.parse(store.get('system-status:problems')!)['missed-posts']
    ).toBeUndefined();
  });

  it('clears an alerted problem after 5 ok readings in a row, not before', async () => {
    const { service, describeTaskQueue } = setup();
    const read = async (state: 'ok' | 'problem' | 'unknown') => {
      describeTaskQueue.mockImplementation(async ({ taskQueue }) => {
        if (taskQueue.name !== 'x' || state === 'ok') {
          return pollersAt(Date.now());
        }
        if (state === 'unknown') {
          throw new Error(SECRET);
        }
        return pollersAt();
      });
      return (await minute(service))!['worker:x']?.firstSeen;
    };
    const firstSeen = '2026-12-29T12:00:00.000Z';

    for (let i = 0; i < 6; i++) {
      expect(await read('problem')).toBe(firstSeen);
    }
    for (let i = 0; i < 4; i++) {
      expect(await read('ok')).toBe(firstSeen);
    }
    // the problem is back, so the count starts over
    expect(await read('problem')).toBe(firstSeen);
    for (let i = 0; i < 4; i++) {
      expect(await read('ok')).toBe(firstSeen);
    }
    // unknown is no recovery
    expect(await read('unknown')).toBe(firstSeen);
    expect(await read('ok')).toBeUndefined();
  });

  it('keeps a platform problem while the database is down', async () => {
    const { service, getConnectedProviders } = setup({
      queues: { x: pollersAt() },
    });
    await minute(service);
    getConnectedProviders.mockRejectedValue(new Error(SECRET));

    expect(Object.keys((await minute(service))!)).toEqual([
      'worker:x',
      'database',
    ]);
  });

  it('forgets a platform nobody has connected anymore', async () => {
    const { service, getConnectedProviders } = setup({
      queues: { x: pollersAt() },
    });
    await minute(service);
    getConnectedProviders.mockResolvedValue(['instagram']);

    expect(await minute(service)).toEqual({});
  });

  it('keeps the problems in memory while Redis is down, and saves them after', async () => {
    const { service, start } = setup({ runs: { [SCHEDULER]: null } });
    store.set('system-status:problems', '{}');
    redisDown();
    await minute(service);
    const during = await minute(service);
    expect(during!.redis.firstSeen).toBe('2026-12-29T12:00:00.000Z');
    expect(start).toHaveBeenCalledTimes(2);
    // long enough to be alerted, so one ok reading does not end it
    for (let i = 0; i < 4; i++) {
      await minute(service);
    }

    redisUp();
    await minute(service);
    const saved = JSON.parse(store.get('system-status:problems')!);
    expect(saved.redis.firstSeen).toBe('2026-12-29T12:00:00.000Z');
  });

  it('finishes when Redis hangs', async () => {
    redis.get.mockReset().mockReturnValue(new Promise(() => undefined));
    redis.set.mockReset().mockReturnValue(new Promise(() => undefined));

    expect(Object.keys((await minute(setup().service))!)).toEqual(['redis']);
  });

  it('sends nothing to a disconnected Redis, which would replay it later', async () => {
    redis.status = 'reconnecting';

    expect(Object.keys((await minute(setup().service))!)).toEqual(['redis']);
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  describe('alerts', () => {
    // What the first workspace sees in the app
    const inApp = ({ notifications }: ReturnType<typeof setup>) =>
      notifications.adminNotification.mock.calls
        .filter(([org]) => org === ORG)
        .map(([, message]) => message);
    const emails = ({ notifications }: ReturnType<typeof setup>) =>
      notifications.sendEmailSync.mock.calls.map(([to, subject]) => [
        to,
        subject,
      ]);
    // Loops are off here: their fixed histories get old as the minutes pass
    beforeEach(() => {
      delete process.env.RUN_CRON;
    });

    it('alerts once after 5 minutes, and once on recovery', async () => {
      const system = setup();
      setWorkers(system, 'main');
      await minutes(system.service, 5);
      expect(inApp(system)).toEqual([]);

      await minutes(system.service, 20);
      expect(inApp(system)).toEqual([
        expect.stringContaining('The orchestrator is not connected'),
      ]);
      expect(emails(system)).toEqual([
        // an admin of two workspaces gets one email
        ['ann@example.com', 'Postiz problem: Orchestrator'],
        ['bob@example.com', 'Postiz problem: Orchestrator'],
      ]);
      expect(
        system.notifications.adminNotification.mock.calls.map(([org]) => org)
      ).toEqual([ORG, 'org-2']);

      setWorkers(system);
      await minutes(system.service, 20);
      expect(inApp(system)).toEqual([
        expect.anything(),
        expect.stringContaining('Working again: Orchestrator'),
      ]);
      expect(emails(system).slice(2)).toEqual([
        ['ann@example.com', 'Postiz is working again: Orchestrator'],
        ['bob@example.com', 'Postiz is working again: Orchestrator'],
      ]);
    });

    it('stays silent about a blip, also when it comes back', async () => {
      const system = setup();
      for (let i = 0; i < 4; i++) {
        setWorkers(system, 'x');
        await minutes(system.service, 3);
        setWorkers(system);
        await minutes(system.service, 1);
      }

      expect(inApp(system)).toEqual([]);
    });

    it('does not repeat an alert after a backend restart, and still tells the recovery', async () => {
      const before = setup();
      setWorkers(before, 'main');
      await minutes(before.service, 7);
      expect(inApp(before)).toHaveLength(1);

      const after = setup();
      setWorkers(after, 'main');
      await minutes(after.service, 7);
      expect(inApp(after)).toEqual([]);

      setWorkers(after);
      await minutes(after.service, 5);
      expect(inApp(after)).toEqual([expect.stringContaining('Working again')]);
    });

    it('sends one alert when Temporal is down, without needing Temporal', async () => {
      process.env.RUN_CRON = 'true';
      const system = setup();
      system.getSystemInfo.mockRejectedValue(new Error(SECRET));
      await minutes(system.service, 10);

      expect(inApp(system)).toEqual([
        expect.stringContaining('Temporal is not responding'),
      ]);
      expect(emails(system)).toHaveLength(2);
      expect(system.start).not.toHaveBeenCalled();
      expect(JSON.stringify(system.notifications.sendEmailSync.mock.calls)).not
        .toContain('db.internal');
    });

    it('sends one alert when the orchestrator takes the platform workers down with it', async () => {
      const system = setup();
      // seen a minute before the orchestrator
      setWorkers(system, 'x');
      await minutes(system.service, 1);
      setWorkers(system, 'main', 'x', 'instagram');
      await minutes(system.service, 10);

      expect(inApp(system)).toEqual([
        expect.stringContaining('The orchestrator is not connected'),
      ]);
    });

    it('combines problems that start together, and names the platform', async () => {
      const system = setup();
      setWorkers(system, 'x', 'instagram');
      await minutes(system.service, 6);

      expect(inApp(system)).toHaveLength(1);
      expect(emails(system)[0][1]).toBe(
        'Postiz problem: Platform worker: Instagram, Platform worker: X'
      );
    });

    it('does not call a disconnected platform a recovery', async () => {
      const system = setup();
      setWorkers(system, 'x');
      await minutes(system.service, 6);
      system.getConnectedProviders.mockResolvedValue(['instagram']);
      await minutes(system.service, 10);

      expect(inApp(system)).toHaveLength(1);
    });

    it('emails the last known admins while the database is down', async () => {
      const system = setup();
      setWorkers(system);
      await minutes(system.service, 1);
      system.getConnectedProviders.mockRejectedValue(new Error(SECRET));
      system.getAlertWorkspaces.mockRejectedValue(new Error(SECRET));
      await minutes(system.service, 10);

      expect(emails(system)).toEqual([
        ['ann@example.com', 'Postiz problem: Database'],
        ['bob@example.com', 'Postiz problem: Database'],
      ]);
      expect(inApp(system)).toEqual([]);
    });

    it('waits with the alert until it knows who to tell', async () => {
      const system = setup();
      setWorkers(system, 'main');
      system.getAlertWorkspaces.mockRejectedValueOnce(new Error(SECRET));
      for (let i = 0; i < 6; i++) {
        system.getAlertWorkspaces.mockRejectedValueOnce(new Error(SECRET));
      }
      await minutes(system.service, 7);
      expect(inApp(system)).toEqual([]);

      await minutes(system.service, 3);
      expect(inApp(system)).toHaveLength(1);
    });

    it('alerts in the app only without an email provider', async () => {
      const system = setup();
      system.notifications.hasEmailProvider.mockReturnValue(false);
      setWorkers(system, 'main');
      await minutes(system.service, 6);

      expect(inApp(system)).toHaveLength(1);
      expect(emails(system)).toEqual([]);
    });

    it('still tells the others when one workspace and one email fail', async () => {
      const system = setup();
      const { adminNotification, sendEmailSync } = system.notifications;
      adminNotification.mockRejectedValueOnce(new Error(SECRET));
      sendEmailSync.mockRejectedValueOnce(new Error(SECRET));
      setWorkers(system, 'main');
      await minutes(system.service, 10);

      expect(adminNotification.mock.calls.map(([org]) => org)).toEqual([
        ORG,
        'org-2',
      ]);
      expect(emails(system).map(([to]) => to)).toEqual([
        'ann@example.com',
        'bob@example.com',
      ]);
    });

    it('keeps monitoring while an email hangs', async () => {
      const system = setup();
      system.notifications.sendEmailSync.mockReturnValue(
        new Promise(() => undefined)
      );
      setWorkers(system, 'main');
      await minutes(system.service, 6);
      setWorkers(system);
      await minutes(system.service, 5);

      expect(inApp(system)).toHaveLength(2);
    });

    it('alerts once while Redis is down, and not again when it returns', async () => {
      const system = setup();
      setWorkers(system);
      redisDown();
      await minutes(system.service, 10);
      expect(inApp(system)).toEqual([
        expect.stringContaining('Redis is not responding'),
      ]);

      redisUp();
      await minutes(system.service, 10);
      expect(inApp(system)).toEqual([
        expect.anything(),
        expect.stringContaining('Working again: Redis'),
      ]);
    });
  });

  describe('overdue post alerts', () => {
    const setupOverdue = (posts: Row[]) => {
      const system = setup({ posts });
      setWorkers(system);
      return system;
    };
    // [workspace, message]
    const inApp = ({ notifications }: ReturnType<typeof setup>) =>
      notifications.adminNotification.mock.calls;
    const emails = ({ notifications }: ReturnType<typeof setup>) =>
      notifications.sendEmailSync.mock.calls;

    // Loops are off here: their fixed histories get old as the minutes pass
    beforeEach(() => {
      delete process.env.RUN_CRON;
    });

    it('combines the overdue posts of a run into one alert', async () => {
      const system = setupOverdue([
          post({ id: 'a' }),
          post({ id: 'b', integration: { ...channel, name: 'Vaults' } }),]);
      await minute(system.service);

      expect(inApp(system)).toEqual([[ORG, expect.any(String)]]);
      const [[, message]] = inApp(system);
      expect(message).toContain('2 posts in Parkour are');
      expect(message).toContain('Parkour (x), due 2026-12-29 11:44 UTC');
      expect(message).toContain('Vaults (x), due 2026-12-29 11:44 UTC');
      expect(emails(system)).toEqual([
        ['ann@example.com', 'Postiz problem: 2 posts are overdue', message],
        ['bob@example.com', 'Postiz problem: 2 posts are overdue', message],
      ]);
    });

    it('alerts each post once, and once when none is overdue anymore', async () => {
      const posts = [post({ id: 'a' })];
      const system = setupOverdue(posts);
      await minutes(system.service, 10);
      expect(inApp(system)).toHaveLength(1);

      posts.push(post({ id: 'b', integration: { ...channel, name: 'New' } }));
      await minutes(system.service, 10);
      expect(inApp(system)).toHaveLength(2);
      expect(inApp(system)[1][1]).toContain('1 post in Parkour is');
      expect(inApp(system)[1][1]).toContain('New (x)');

      posts[0].state = 'PUBLISHED';
      await minutes(system.service, 10);
      expect(inApp(system)).toHaveLength(2);

      posts[1].deletedAt = new Date();
      await minutes(system.service, 10);
      expect(inApp(system)).toHaveLength(3);
      expect(inApp(system)[2]).toEqual([
        ORG,
        expect.stringContaining('No post in Parkour is overdue anymore'),
      ]);
      expect(emails(system).slice(-2).map(([to, subject]) => [to, subject])).toEqual([
        ['ann@example.com', 'Postiz: no post is overdue anymore'],
        ['bob@example.com', 'Postiz: no post is overdue anymore'],
      ]);
    });

    it('alerts as soon as a post passes 15 minutes', async () => {
      const system = setupOverdue([post({ publishDate: minutesAgo(14) })]);
      await minutes(system.service, 2);
      expect(inApp(system)).toEqual([]);

      await minutes(system.service, 1);
      expect(inApp(system)).toHaveLength(1);
    });

    it('tells only the admins of the workspace of the post', async () => {
      const posts = [
        post({ id: 'a' }),
        post({
          id: 'b',
          organizationId: 'org-3',
          integration: { ...channel, name: 'Secret', disabled: true },
        }),
      ];
      const system = setupOverdue(posts);
      await minute(system.service);

      // org-3 has no channel left that works, and still hears about it
      expect(inApp(system).map(([org]) => org)).toEqual([ORG, 'org-3']);
      expect(inApp(system)[0][1]).not.toContain('Secret');
      expect(inApp(system)[1][1]).toContain('Secret');
      expect(inApp(system)[1][1]).not.toContain('Parkour');
      for (const [to, , message] of emails(system)) {
        expect(message.includes('Secret')).toBe(to === 'cat@example.com');
      }

      posts[1].state = 'PUBLISHED';
      await minute(system.service);
      expect(inApp(system).slice(2).map(([org]) => org)).toEqual(['org-3']);
      expect(emails(system).slice(3).map(([to]) => to)).toEqual([
        'cat@example.com',
      ]);
    });

    it('says when the channel is the cause, and escapes its name', async () => {
      const system = setupOverdue([
          post({ id: 'a', integration: { ...channel, disabled: true } }),
          post({
            id: 'b',
            integration: { ...channel, name: '<img src=x>', refreshNeeded: true },
          }),]);
      await minute(system.service);

      const [[, message]] = inApp(system);
      expect(message).toContain('This channel is disabled.');
      expect(message).toContain('This channel needs reconnecting.');
      expect(message).toContain('&lt;img src=x&gt;');
      expect(message).not.toContain('<img');
    });

    it('never alerts on recurring posts or posts older than 2 days', async () => {
      const system = setupOverdue([
          post({ intervalInDays: 7 }),
          post({ publishDate: minutesAgo(2 * 24 * 60 + 1) }),]);
      await minutes(system.service, 3);

      expect(inApp(system)).toEqual([]);
      expect(emails(system)).toEqual([]);
    });

    it('does not call it cleared when a post gets older than 2 days', async () => {
      const system = setupOverdue([post({ publishDate: minutesAgo(2 * 24 * 60 - 2) })]);
      await minutes(system.service, 10);

      expect(inApp(system)).toHaveLength(1);
      expect(store.get('system-status:overdue')).toBe('{}');
    });

    it('does not repeat an alert after a backend restart', async () => {
      const posts = [post({})];
      await minute(setupOverdue(posts).service);
      const system = setupOverdue(posts);
      await minute(system.service);

      expect(inApp(system)).toEqual([]);
    });

    it('keeps what it knows when the posts cannot be read', async () => {
      const system = setupOverdue([post({})]);
      await minute(system.service);
      system.getOverduePosts.mockRejectedValueOnce(new Error(SECRET));
      await minute(system.service);
      system.getConnectedProviders.mockRejectedValueOnce(new Error(SECRET));
      await minutes(system.service, 5);

      expect(inApp(system)).toHaveLength(1);
    });

    it('also alerts while the orchestrator is down', async () => {
      const system = setupOverdue([post({})]);
      setWorkers(system, 'main');
      await minute(system.service);

      expect(inApp(system)).toEqual([
        [ORG, expect.stringContaining('1 post in Parkour is')],
      ]);
    });

    it('waits with the alert until it knows who to tell', async () => {
      const system = setupOverdue([post({})]);
      system.getAlertWorkspaces.mockRejectedValue(new Error(SECRET));
      await minutes(system.service, 2);
      expect(inApp(system)).toEqual([]);

      system.getAlertWorkspaces.mockResolvedValue([
        { id: ORG, name: 'Parkour', emails: [] },
      ]);
      await minutes(system.service, 2);
      expect(inApp(system)).toHaveLength(1);
    });

    it('alerts once while Redis is down, and not again when it returns', async () => {
      const system = setupOverdue([post({})]);
      redisDown();
      await minutes(system.service, 3);
      redisUp();
      await minutes(system.service, 3);

      expect(inApp(system)).toHaveLength(1);
    });
  });
});

type Row = Record<string, any>;

// Evaluates the Prisma `where` operators the post queries use, so the rules
// are tested against rows instead of against the query.
const matches = (value: any, condition: any): boolean => {
  if (condition?.some) {
    return value.some((row: any) => matches(row, condition.some));
  }
  if (condition?.in) {
    return condition.in.includes(value);
  }
  if (condition === null || typeof condition !== 'object') {
    return (value ?? null) === condition;
  }
  const { gt, gte, lt, lte, ...nested } = condition;
  return (
    (gt === undefined || value > gt) &&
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

  it('shows recurring posts at their latest and next time', async () => {
    const DAY = 24 * 60;
    const { ids, row } = await setupPosts([
      post({
        id: 'daily',
        state: 'PUBLISHED',
        intervalInDays: 1,
        publishDate: minutesAgo(20 * DAY + 60),
      }),
      post({
        id: 'once',
        state: 'PUBLISHED',
        publishDate: minutesAgo(2 * DAY),
      }),
      post({ id: 'later', publishDate: minutesAgo(-3 * DAY) }),
    ]).status();

    expect(row('posts:last').posts).toEqual([
      expect.objectContaining({
        id: 'daily',
        publishDate: '2026-12-29T11:00:00.000Z',
      }),
    ]);
    expect(row('posts:next').posts).toEqual([
      expect.objectContaining({
        id: 'daily',
        publishDate: '2026-12-30T11:00:00.000Z',
      }),
    ]);
    expect(ids('posts:overdue')).toEqual([]);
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

describe('SystemStatusRepository getAlertWorkspaces', () => {
  const connected = {
    deletedAt: null as Date | null,
    disabled: false,
    inBetweenSteps: false,
  };
  const member = (email: string, role: string, overrides: Row = {}) => ({
    role,
    disabled: false,
    user: { email, deletedAt: null, sendFailureEmails: true },
    ...overrides,
  });
  const organizations: Row[] = [
    {
      id: ORG,
      name: 'Parkour',
      deletedAt: null,
      Integration: [{ ...connected, disabled: true }, connected],
      users: [
        member('owner', 'SUPERADMIN'),
        member('admin', 'ADMIN'),
        member('member', 'USER'),
        member('removed', 'ADMIN', { disabled: true }),
        member('opted-out', 'ADMIN', {
          user: { email: 'opted-out', deletedAt: null, sendFailureEmails: false },
        }),
        member('deleted', 'ADMIN', {
          user: {
            email: 'deleted',
            deletedAt: minutesAgo(1),
            sendFailureEmails: true,
          },
        }),
      ],
    },
    { id: 'no-channel', deletedAt: null, Integration: [], users: [] },
    {
      id: 'channel-off',
      deletedAt: null,
      Integration: [{ ...connected, disabled: true }],
      users: [],
    },
    {
      id: 'deleted',
      deletedAt: minutesAgo(1),
      Integration: [connected],
      users: [],
    },
  ];

  it('lists workspaces with an active channel and the admins that want failure emails', async () => {
    const findMany = async ({ where, select }: any) =>
      organizations
        .filter((row) => matches(row, where))
        .map((row) => ({
          id: row.id,
          name: row.name,
          users: row.users.filter((user: Row) =>
            matches(user, select.users.where)
          ),
        }));
    const repository = new SystemStatusRepository(
      {} as any,
      {} as any,
      { model: { organization: { findMany } } } as any
    );

    expect(await repository.getAlertWorkspaces()).toEqual([
      { id: ORG, name: 'Parkour', emails: ['owner', 'admin'] },
    ]);
    // By id it does not matter whether a channel still works
    expect(
      (await repository.getAlertWorkspaces(['channel-off', 'deleted'])).map(
        ({ id }) => id
      )
    ).toEqual(['channel-off']);
  });
});
