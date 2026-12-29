import { msNumberToTs } from '@temporalio/common/lib/time';
import { WorkflowNotFoundError } from '@temporalio/common';
import { SystemStatusService } from './system-status.service';
import { SystemLoop } from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';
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
  return {
    service,
    status,
    start,
    describeLoop,
    getConnectedProviders,
    getSystemInfo,
    describeTaskQueue,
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
