import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { uniq } from 'lodash';
import { TemporalService } from 'nestjs-temporal-core';
import {
  Connection,
  WorkflowExecutionDescription,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { optionalTsToMs } from '@temporalio/common/lib/time';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { SystemStatusRepository } from '@gitroom/nestjs-libraries/database/prisma/system-status/system-status.repository';
import {
  LOOPS,
  loopsEnabled,
  startLoop,
} from '@gitroom/nestjs-libraries/temporal/infinite.workflow.register';
import {
  SystemLoop,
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

type Failure =
  WorkflowExecutionDescription['raw']['pendingActivities'][number]['lastFailure'];

@Injectable()
export class SystemStatusService {
  constructor(
    private _systemStatusRepository: SystemStatusRepository,
    private _temporalService: TemporalService
  ) {}

  async getStatus(org: string): Promise<SystemStatusRow[]> {
    const [providers, redis, temporal] = await Promise.all([
      this.attempt('database', () =>
        this._systemStatusRepository.getConnectedProviders(org)
      ),
      this.attempt('redis', async () => {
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

    return [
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
        this.loopRow(SystemLoop.PIPELINE_SCHEDULER, !!temporal, orchestrator),
        this.loopRow(SystemLoop.MISSED_POSTS, !!temporal, orchestrator),
      ])),
    ];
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
    orchestrator: Promise<SystemStatusRow>
  ): Promise<SystemStatusRow> {
    if (!loopsEnabled()) {
      return { key, state: 'off', reason: LOOPS_OFF };
    }
    if (!temporalUp) {
      return { key, state: 'unknown', reason: 'Waiting for Temporal.' };
    }

    const run = await this.attempt(key, () =>
      this.temporalCall((connection) => this.readLoop(connection, key))
    );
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

  // The deadline stops the SDK from retrying a call nobody waits for anymore
  private temporalCall<T>(call: (connection: Connection) => Promise<T>) {
    const connection = this._temporalService.client.getRawClient()
      .connection as Connection;
    return connection.withDeadline(Date.now() + CHECK_TIMEOUT_MS, () =>
      call(connection)
    );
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
