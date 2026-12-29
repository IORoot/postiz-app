import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { minBy, uniq } from 'lodash';
import { TemporalService } from 'nestjs-temporal-core';
import {
  Connection,
  WorkflowExecutionDescription,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { optionalTsToMs } from '@temporalio/common/lib/time';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { SystemStatusRepository } from '@gitroom/nestjs-libraries/database/prisma/system-status/system-status.repository';
import { PipelineRepository } from '@gitroom/nestjs-libraries/database/prisma/pipelines/pipeline.repository';
import { getQueuedPipelinePostDates } from '@gitroom/nestjs-libraries/database/prisma/pipelines/pipeline.schedule';
import {
  isAlreadyStarted,
  LOOPS,
  loopsEnabled,
  startLoop,
} from '@gitroom/nestjs-libraries/temporal/infinite.workflow.register';
import {
  SystemLoop,
  SystemStatusPost,
  SystemStatusRow,
} from '@gitroom/nestjs-libraries/dtos/system-status/system-status.dto';

const CHECK_TIMEOUT_MS = 3000;
// An idle worker polls about once a minute
const WORKER_GONE_MS = 2 * 60 * 1000;

// Temporal's TaskQueueType. Only the main worker takes workflow tasks, the
// platform workers are activity-only
const WORKFLOW_TASKS = 1;
const ACTIVITY_TASKS = 2;

// A loop is stuck when its last check is older than its pause between checks
// plus all the attempts of one check
const LOOP_CHECKS = {
  [SystemLoop.PIPELINE_SCHEDULER]: {
    stuckMs: 10 * 60 * 1000,
    impact: 'queued pipeline posts may not go out',
  },
  [SystemLoop.MISSED_POSTS]: {
    stuckMs: 2 * 60 * 60 * 1000,
    impact: 'late posts are not retried',
  },
};
const LOOPS_OFF =
  'Turned off, because the RUN_CRON setting is not set. To turn it on, set RUN_CRON to true and restart the Postiz container.';

const MONITOR_LOCK_KEY = 'system-status:lock';
// Not released, so several backends together also run once a minute. Longer
// than a run can take, shorter than the minute between runs.
const MONITOR_LOCK_MS = 50 * 1000;
const PROBLEMS_KEY = 'system-status:problems';
// A problem is over after 5 ok readings in a row, a minute apart. One is not
// enough: a loop that starts a fresh history looks ok until its first check
// fails, which takes the scheduler up to 2 minutes.
// shortcut: a missed-post check that hangs can look ok for 10 minutes after its
// daily reset, raise this if that gives false recoveries.
const RECOVERED_AFTER = 5;

export interface SystemProblem {
  firstSeen: string;
  // since the last problem reading
  okReadings: number;
}

// By row key
export type SystemProblems = Record<string, SystemProblem>;

type Failure =
  WorkflowExecutionDescription['raw']['pendingActivities'][number]['lastFailure'];

type StatusPost = Awaited<
  ReturnType<SystemStatusRepository['getOverduePosts']>
>[number];

@Injectable()
export class SystemStatusService {
  // Used while Redis is down
  private _problems: SystemProblems = {};
  // Redis missed the last save, so the memory is newer
  private _unsaved = false;

  constructor(
    private _systemStatusRepository: SystemStatusRepository,
    private _temporalService: TemporalService,
    private _pipelineRepository: PipelineRepository
  ) {}

  async getStatus(org: string): Promise<SystemStatusRow[]> {
    const { rows, databaseUp } = await this.checkSystem(org);
    return [...rows, ...(await Promise.all(this.postRows(org, databaseUp)))];
  }

  // Runs every minute in the backend, for the whole install. Never throws.
  // Returns the current problems, or nothing when another backend has this run.
  async monitor(): Promise<SystemProblems | undefined> {
    try {
      const lock = await this.redisCall('monitor lock', () =>
        ioRedis.set(MONITOR_LOCK_KEY, '1', 'PX', MONITOR_LOCK_MS, 'NX')
      );
      // Undefined is Redis being down: then every backend runs
      if (lock === null) {
        this._unsaved = false;
        return undefined;
      }

      const { rows, stoppedLoops } = await this.checkSystem();
      const problems = await this.trackProblems(rows);

      // A loop is only known to be stopped when loops are on and Temporal is up
      if (rows.find((row) => row.key === 'orchestrator')?.state === 'ok') {
        await Promise.all(stoppedLoops.map((loop) => this.startStopped(loop)));
      }
      return problems;
    } catch (err) {
      console.error('The system status monitor failed:', err);
      return undefined;
    }
  }

  private startStopped(loop: SystemLoop) {
    return this.attempt(`start ${loop}`, () =>
      this.temporalCall(async () => {
        try {
          await startLoop(this._temporalService, loop);
          console.info(`Started ${loop} again, it was not running`);
        } catch (err) {
          if (!isAlreadyStarted(err)) {
            throw err;
          }
        }
      })
    );
  }

  private async trackProblems(rows: SystemStatusRow[]) {
    const stored = this._unsaved
      ? undefined
      : await this.redisCall('read problems', async () =>
          JSON.parse((await ioRedis.get(PROBLEMS_KEY)) || 'null')
        );
    const problems: SystemProblems = { ...(stored || this._problems) };
    const states = new Map(rows.map((row) => [row.key, row.state]));

    for (const [key, problem] of Object.entries(problems)) {
      // Without the database it is not known which platforms are connected
      const state =
        states.get(key) ||
        (key.startsWith('worker:') ? states.get('workers') : undefined);
      if (state === 'unknown') {
        continue;
      }
      const okReadings = state === 'ok' ? problem.okReadings + 1 : 0;
      // No row, or turned off: there is nothing left to be wrong
      if (!state || state === 'off' || okReadings >= RECOVERED_AFTER) {
        delete problems[key];
      } else {
        problems[key] = { ...problem, okReadings };
      }
    }
    for (const { key, state } of rows) {
      if (state === 'problem' && !problems[key]) {
        problems[key] = { firstSeen: new Date().toISOString(), okReadings: 0 };
      }
    }

    this._problems = problems;
    this._unsaved = !(await this.redisCall('save problems', () =>
      ioRedis.set(PROBLEMS_KEY, JSON.stringify(problems))
    ));
    return problems;
  }

  // Every row that is not about posts. Without an org, for all workspaces.
  private async checkSystem(org?: string) {
    const [providers, redis, temporal] = await Promise.all([
      this.attempt('database', () =>
        this._systemStatusRepository.getConnectedProviders(org)
      ),
      this.redisCall('redis', async () => {
        await ioRedis.get('system-status');
        return true;
      }),
      this.attempt('temporal', () =>
        this.temporalCall((connection) =>
          connection.workflowService.getSystemInfo({})
        )
      ),
    ]);

    const orchestrator = this.orchestratorRow(!!temporal);
    const loops = [SystemLoop.PIPELINE_SCHEDULER, SystemLoop.MISSED_POSTS].map(
      (loop) => ({
        loop,
        run:
          loopsEnabled() && temporal
            ? this.attempt(loop, () =>
                this.temporalCall((connection) =>
                  this.readLoop(connection, loop)
                )
              )
            : undefined,
      })
    );

    const rows: SystemStatusRow[] = [
      providers
        ? { key: 'database', state: 'ok', reason: 'The database is responding.' }
        : {
            key: 'database',
            state: 'problem',
            reason:
              'The database is not responding, so nothing can be saved or published. Check that the database container is running.',
          },
      redis
        ? { key: 'redis', state: 'ok', reason: 'Redis is responding.' }
        : {
            key: 'redis',
            state: 'problem',
            reason:
              'Redis is not responding, so parts of Postiz may hang or fail. Check that the Redis container is running.',
          },
      temporal
        ? { key: 'temporal', state: 'ok', reason: 'Temporal is responding.' }
        : {
            key: 'temporal',
            state: 'problem',
            reason:
              'Temporal is not responding, so no post can be published. Check that the Temporal container is running.',
          },
      ...(await Promise.all([
        orchestrator,
        ...this.platformRows(providers, !!temporal),
        ...loops.map(({ loop, run }) =>
          this.loopRow(loop, !!temporal, run, orchestrator)
        ),
      ])),
    ];
    const stoppedLoops: SystemLoop[] = [];
    for (const { loop, run } of loops) {
      if ((await run)?.running === false) {
        stoppedLoops.push(loop);
      }
    }
    return { rows, stoppedLoops, databaseUp: !!providers };
  }

  // Ends the current run, if any, and starts a new one
  async restartLoop(loop: SystemLoop) {
    if (!loopsEnabled()) {
      throw new BadRequestException(LOOPS_OFF);
    }

    const restarted = await this.attempt(`restart ${loop}`, () =>
      this.temporalCall(async () => {
        await startLoop(this._temporalService, loop, {
          workflowIdConflictPolicy: 'TERMINATE_EXISTING',
        });
        return true;
      })
    );
    if (!restarted) {
      throw new ServiceUnavailableException(
        'The restart could not be confirmed'
      );
    }
  }

  private orchestratorRow(temporalUp: boolean) {
    return this.workerRow('orchestrator', 'main', WORKFLOW_TASKS, temporalUp, {
      ok: 'The orchestrator is connected and ready to publish.',
      problem:
        'The orchestrator is not connected, so no post can be published. Restart the Postiz container.',
    });
  }

  private platformRows(
    providers: string[] | undefined,
    temporalUp: boolean
  ): (SystemStatusRow | Promise<SystemStatusRow>)[] {
    if (!providers) {
      return [
        {
          key: 'workers',
          state: 'unknown',
          reason: 'Waiting for the database.',
        },
      ];
    }

    return uniq(providers.map((p) => p.split('-')[0].toLowerCase()))
      .sort()
      .map((queue) =>
        this.workerRow(`worker:${queue}`, queue, ACTIVITY_TASKS, temporalUp, {
          ok: 'The worker for this platform is connected.',
          // a worker stops polling while all its slots are taken
          problem:
            'The worker for this platform is not taking new posts. If a large upload is in progress, wait for it to finish. Otherwise restart the Postiz container.',
        })
      );
  }

  private async workerRow(
    key: string,
    queue: string,
    taskQueueType: number,
    temporalUp: boolean,
    reasons: { ok: string; problem: string }
  ): Promise<SystemStatusRow> {
    if (!temporalUp) {
      return { key, state: 'unknown', reason: 'Waiting for Temporal.' };
    }

    const response = await this.attempt(key, () =>
      this.temporalCall((connection) =>
        connection.workflowService.describeTaskQueue({
          namespace: process.env.TEMPORAL_NAMESPACE || 'default',
          taskQueue: { name: queue },
          taskQueueType,
        })
      )
    );
    if (!response) {
      return {
        key,
        state: 'unknown',
        reason:
          'Temporal did not say whether this worker is connected. If this does not clear, check the backend log.',
      };
    }

    const lastSeen = Math.max(
      0,
      ...response.pollers.map((p) => optionalTsToMs(p.lastAccessTime) || 0)
    );
    const connected = Date.now() - lastSeen <= WORKER_GONE_MS;
    return {
      key,
      state: connected ? 'ok' : 'problem',
      reason: connected ? reasons.ok : reasons.problem,
      ...(lastSeen ? { lastAt: new Date(lastSeen).toISOString() } : {}),
    };
  }

  private async loopRow(
    key: SystemLoop,
    temporalUp: boolean,
    pendingRun: ReturnType<SystemStatusService['readLoop']> | undefined,
    orchestrator: Promise<SystemStatusRow>
  ): Promise<SystemStatusRow> {
    if (!loopsEnabled()) {
      return { key, state: 'off', reason: LOOPS_OFF };
    }
    if (!temporalUp) {
      return { key, state: 'unknown', reason: 'Waiting for Temporal.' };
    }

    const run = await pendingRun;
    if (!run) {
      return {
        key,
        state: 'unknown',
        reason:
          'Temporal did not say whether this is running. If this does not clear, check the backend log.',
      };
    }

    const { stuckMs, impact } = LOOP_CHECKS[key];
    const { running, lastMs, nextMs, failure } = run;
    const times = {
      ...(lastMs ? { lastAt: new Date(lastMs).toISOString() } : {}),
      ...(running && nextMs ? { nextAt: new Date(nextMs).toISOString() } : {}),
    };
    if (failure) {
      console.error(`Last check of ${key} failed:`, failure.message);
    }
    const failed = failure
      ? ` Its last check failed because ${this.failureReason(failure)}.`
      : '';

    if (!running) {
      return {
        key,
        state: 'problem',
        reason: `It is not running, so ${impact}. A superadmin can restart it here.${failed}`,
        ...times,
      };
    }
    if (failure) {
      return {
        key,
        state: 'problem',
        reason: `It is running, but ${impact}.${failed}`,
        ...times,
      };
    }
    if ((await orchestrator).state !== 'ok') {
      return {
        key,
        state: 'unknown',
        reason: 'Waiting for the orchestrator.',
        ...times,
      };
    }
    if (Date.now() - lastMs > stuckMs) {
      return {
        key,
        state: 'problem',
        reason: `It is running but has stopped checking, so ${impact}. A superadmin can restart it here.`,
        ...times,
      };
    }
    return { key, state: 'ok', reason: 'It is running.', ...times };
  }

  // The scheduler workflow swallows a failed check, so the last check is read
  // from the recent end of the history: the last finished activity, and the
  // timer started after it
  private async readLoop(connection: Connection, loop: SystemLoop) {
    const { workflowId } = LOOPS[loop];
    const description = await this._temporalService.client
      .getRawClient()
      .workflow.getHandle(workflowId)
      .describe()
      .catch((err): undefined => {
        if (err instanceof WorkflowNotFoundError) {
          return undefined;
        }
        throw err;
      });
    if (!description) {
      return { running: false };
    }

    const running = description.status.name === 'RUNNING';
    let lastMs: number | undefined;
    let nextMs: number | undefined;
    let failure: Failure | undefined;
    let timerFired = false;
    let nextPageToken: Uint8Array | undefined;

    do {
      const page =
        await connection.workflowService.getWorkflowExecutionHistoryReverse({
          namespace: process.env.TEMPORAL_NAMESPACE || 'default',
          execution: { workflowId, runId: description.runId },
          maximumPageSize: 50,
          nextPageToken,
        });
      for (const event of page.history?.events || []) {
        const failed =
          event.activityTaskFailedEventAttributes ||
          event.activityTaskTimedOutEventAttributes;
        if (failed || event.activityTaskCompletedEventAttributes) {
          lastMs = optionalTsToMs(event.eventTime);
          failure = failed?.failure || undefined;
          break;
        }
        const timer = event.timerStartedEventAttributes;
        if (event.timerFiredEventAttributes) {
          timerFired = true;
        } else if (timer && !timerFired) {
          nextMs =
            optionalTsToMs(event.eventTime) +
            optionalTsToMs(timer.startToFireTimeout);
        }
      }
      nextPageToken = page.nextPageToken;
    } while (!lastMs && nextPageToken?.length);

    // Failed attempts are not in the history until the last one
    const retry = description.raw.pendingActivities?.find((p) => p.lastFailure);
    if (retry) {
      return {
        running,
        lastMs: optionalTsToMs(retry.lastAttemptCompleteTime) || lastMs,
        nextMs: optionalTsToMs(retry.nextAttemptScheduleTime),
        failure: retry.lastFailure,
      };
    }
    return {
      running,
      lastMs: lastMs || (running ? description.startTime.getTime() : undefined),
      nextMs,
      failure,
    };
  }

  // The message itself can hold addresses and credentials
  private failureReason(failure: Failure) {
    if (failure.timeoutFailureInfo) {
      return 'it did not finish in time';
    }
    return failure.applicationFailureInfo?.type?.startsWith('PrismaClient')
      ? 'a database query failed'
      : 'of an unexpected error. The details are in the backend log';
  }

  private postRows(org: string, databaseUp: boolean) {
    return [
      this.postRow('posts:last', databaseUp, () => this.lastPublished(org)),
      this.postRow('posts:next', databaseUp, () => this.nextDue(org)),
      this.postRow('posts:overdue', databaseUp, () => this.overduePosts(org)),
      this.postRow('posts:failed', databaseUp, () => this.failedPosts(org)),
    ];
  }

  private async postRow(
    key: string,
    databaseUp: boolean,
    load: () => Promise<Omit<SystemStatusRow, 'key'>>
  ): Promise<SystemStatusRow> {
    if (!databaseUp) {
      return { key, state: 'unknown', reason: 'Waiting for the database.' };
    }

    const row = await this.attempt(key, load);
    return row
      ? { key, ...row }
      : {
          key,
          state: 'unknown',
          reason:
            'These posts could not be read. If this does not clear, check the backend log.',
        };
  }

  private async lastPublished(
    org: string
  ): Promise<Omit<SystemStatusRow, 'key'>> {
    const post = await this._systemStatusRepository.getLastPublishedPost(org);
    return {
      state: 'ok',
      reason: post
        ? 'The most recent post that went out.'
        : 'Nothing has been published yet.',
      posts: post ? [this.toStatusPost(post)] : [],
    };
  }

  private async nextDue(org: string): Promise<Omit<SystemStatusRow, 'key'>> {
    const [scheduled, pipelines] = await Promise.all([
      this._systemStatusRepository.getNextScheduledPost(org),
      this._pipelineRepository.getActivePipelinesForCalendar(org),
    ]);
    const projected = minBy(
      [...getQueuedPipelinePostDates(pipelines, new Date())],
      ([, date]) => date.getTime()
    );
    const queued =
      projected && (!scheduled || projected[1] < scheduled.publishDate)
        ? await this._systemStatusRepository.getPost(org, projected[0])
        : null;
    const post = queued
      ? { ...queued, publishDate: projected![1] }
      : scheduled;
    return {
      state: 'ok',
      reason: post
        ? 'The next post that will go out.'
        : 'No post is waiting to go out.',
      posts: post ? [this.toStatusPost(post)] : [],
    };
  }

  private async failedPosts(
    org: string
  ): Promise<Omit<SystemStatusRow, 'key'>> {
    const posts = await this._systemStatusRepository.getFailedPosts(org);
    return {
      state: posts.length ? 'problem' : 'ok',
      reason: posts.length
        ? 'The latest posts that failed in the last 7 days. Fix the cause, then reschedule or delete them.'
        : 'No post failed in the last 7 days.',
      posts: posts.map((post) =>
        this.toStatusPost(
          post,
          post.error || 'No clear reason was given. See the error log.'
        )
      ),
    };
  }

  private async overduePosts(
    org: string
  ): Promise<Omit<SystemStatusRow, 'key'>> {
    const posts = await this._systemStatusRepository.getOverduePosts(org);
    return {
      state: posts.length ? 'problem' : 'ok',
      reason: posts.length
        ? 'These posts are more than 15 minutes late. Fix any problem shown above or next to the post. Postiz tries late posts again every hour, for up to 2 days.'
        : 'No post is overdue.',
      posts: posts.map((post) =>
        this.toStatusPost(post, this.channelProblem(post.integration))
      ),
    };
  }

  private channelProblem(channel: StatusPost['integration']) {
    if (channel.disabled) {
      return 'This channel is disabled. Enable it so the post can go out.';
    }
    return channel.refreshNeeded
      ? 'This channel needs reconnecting. Reconnect it so the post can go out.'
      : undefined;
  }

  // Picks the fields by hand so nothing else of the post or channel gets out
  private toStatusPost(post: StatusPost, reason?: string): SystemStatusPost {
    return {
      id: post.id,
      content: post.content,
      publishDate: post.publishDate.toISOString(),
      channel: post.integration.customName || post.integration.name,
      platform: post.integration.providerIdentifier,
      ...(reason ? { reason } : {}),
    };
  }

  // The deadline stops the SDK from retrying a call nobody waits for anymore
  private temporalCall<T>(call: (connection: Connection) => Promise<T>) {
    const connection = this._temporalService.client.getRawClient()
      .connection as Connection;
    return connection.withDeadline(Date.now() + CHECK_TIMEOUT_MS, () =>
      call(connection)
    );
  }

  // While disconnected, the client keeps commands and sends them after the
  // reconnect. The status is only missing on the in-memory stand-in.
  private redisCall<T>(name: string, run: () => Promise<T>) {
    return this.attempt(name, async () => {
      if (ioRedis.status && ioRedis.status !== 'ready') {
        throw new Error(`Redis is ${ioRedis.status}`);
      }
      return run();
    });
  }

  // Undefined when the check fails or hangs. The error is only logged, it can
  // hold addresses and credentials.
  private async attempt<T>(
    name: string,
    run: () => Promise<T>
  ): Promise<T | undefined> {
    let timer: NodeJS.Timeout;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Timed out')),
            CHECK_TIMEOUT_MS
          );
        }),
      ]);
    } catch (err) {
      console.error(`Status check ${name} failed:`, err);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
